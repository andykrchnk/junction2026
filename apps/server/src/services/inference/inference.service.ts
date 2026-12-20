import { setTimeout as delay } from 'node:timers/promises';

import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { config } from '../../shared/config';
import { Env } from '../../shared/env';
import type { Raster } from '../processing/raster';
import { InferenceError } from './inference-error';
import { GeometryOutputZod, OcrOutputZod } from './inference-layout';

const ProviderErrorZod = z.object({ code: z.string().optional() });

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_BUSY_RETRIES = 2;
type PredictRasterParams = { raster: Raster; signal: AbortSignal };

async function readPrediction<T>({ response, schema }: { response: Response; schema: z.ZodType<T> }): Promise<T> {
    if (!response.body) throw new Error('The inference service returned an empty response.');
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > MAX_RESPONSE_BYTES) throw new Error('The inference response exceeds the supported size.');
        chunks.push(chunk);
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error('The inference service returned an invalid prediction.');
    return parsed.data;
}

async function requestPrediction<T extends { prediction: { image: { width: number; height: number } } }>({
    raster,
    signal: callerSignal,
    path,
    schema,
}: PredictRasterParams & { path: '/v1/geometry' | '/v1/ocr'; schema: z.ZodType<T> }) {
    if (!Env.INFERENCE_API_KEY) throw new Error('The inference service is not configured.');
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(Env.INFERENCE_TIMEOUT_MS)]);
    const url = new URL(path, config.INFERENCE_URL);
    try {
        for (let attempt = 0; attempt <= MAX_BUSY_RETRIES; attempt += 1) {
            signal.throwIfAborted();
            const body = new FormData();
            body.set('image', new Blob([new Uint8Array(raster.bytes)], { type: 'image/png' }), 'page.png');
            const response = await fetch(url, { method: 'POST', headers: { 'X-API-Key': Env.INFERENCE_API_KEY }, body, signal, redirect: 'error' });
            if (response.status === 503 && attempt < MAX_BUSY_RETRIES) {
                const retryAfter = Number(response.headers.get('Retry-After'));
                const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 5) : 1;
                await response.body?.cancel();
                await delay(seconds * 1000, undefined, { signal });
                continue;
            }
            if (!response.ok) {
                await response.body?.cancel();
                const rejection = response.headers.get('X-Processing-Error');
                if (response.status === 422 && rejection === 'unusable_drawing') throw new InferenceError('This page is not a readable technical drawing.', undefined, rejection);
                if (response.status === 422 && rejection === 'unsupported_piping_electrical')
                    throw new InferenceError('Piping and electrical pages are not supported yet.', undefined, rejection);
                if (response.status === 401) throw new Error('Inference authentication failed. Check the server configuration.');
                if (response.status === 503) throw new InferenceError('The inference service is busy. Retry detection shortly.', undefined, null, true);
                if ([413, 415, 422].includes(response.status)) throw new Error('The inference service cannot process this image or its size.');
                throw new Error('The inference service request failed.');
            }
            const output = await readPrediction({ response, schema });
            const { image } = output.prediction;
            if (image.width !== raster.width || image.height !== raster.height) {
                throw new Error('The inference response dimensions do not match the uploaded page.');
            }
            return output;
        }
        throw new InferenceError('The inference service is busy. Retry detection shortly.', undefined, null, true);
    } catch (cause) {
        if (cause instanceof InferenceError) throw cause;
        if (signal.aborted) throw new InferenceError('Inference was interrupted or timed out. Retry detection.');
        const providerError = ProviderErrorZod.safeParse(cause);
        if (providerError.success && providerError.data.code && /CERTIFICATE|CERT_|UNABLE_TO_VERIFY|SELF_SIGNED/.test(providerError.data.code)) {
            throw new InferenceError('The inference service TLS certificate could not be verified. Check the server certificate trust configuration.');
        }
        // Preserve only our controlled failures. Never surface upstream bodies, connection URLs or request headers.
        if (cause instanceof Error && /^(The inference |Inference authentication |Invalid inference )/.test(cause.message)) {
            throw new InferenceError(cause.message, { cause });
        }
        throw new InferenceError('The inference service could not be reached or returned an invalid response.', { cause });
    }
}

function predictGeometry({ raster, signal }: PredictRasterParams) {
    return requestPrediction({ raster, signal, path: '/v1/geometry', schema: GeometryOutputZod });
}

function predictOcr({ raster, signal }: PredictRasterParams) {
    return requestPrediction({ raster, signal, path: '/v1/ocr', schema: OcrOutputZod });
}

function localDecisionKey() {
    const url = new URL(config.INFERENCE_URL);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ? Env.INFERENCE_API_KEY : null;
}

async function localReady() {
    const key = localDecisionKey();
    if (!key) return false;
    try {
        const response = await fetch(new URL('/v1/decisions', config.INFERENCE_URL), {
            headers: { 'X-API-Key': key },
            signal: AbortSignal.timeout(2000),
            redirect: 'error',
        });
        if (!response.ok) {
            await response.body?.cancel();
            return false;
        }
        return (await readPrediction({ response, schema: z.object({ ready: z.boolean() }) })).ready;
    } catch {
        // An offline or older gateway cannot advertise local decisions.
        return false;
    }
}

async function decide<T>({
    state,
    images,
    questions,
    signal,
    schema,
}: {
    state: string;
    images: Buffer[];
    questions: Record<string, unknown>;
    signal: AbortSignal;
    schema: z.ZodType<T>;
}) {
    const url = new URL('/v1/decisions', config.INFERENCE_URL);
    const key = localDecisionKey();
    if (!key) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Local verification requires a loopback inference server.' });
    }
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        signal,
        redirect: 'error',
        body: JSON.stringify({
            state,
            images: images.map((bytes) => 'data:image/png;base64,' + bytes.toString('base64')),
            questions,
        }),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Local verification did not complete.');
    }
    return readPrediction({ response, schema });
}

export const $$inferenceService = { predictGeometry, predictOcr, localReady, decide } as const;
