import { createHash } from 'node:crypto';

import { ObjectId } from 'mongodb';
import { z } from 'zod';

import type { Blueprint, ProcessingPrediction } from '@repo/types';

import { db } from '../../db';
import { blueprintFiles } from '../../db/blueprint-files';
import { $$inferenceService } from '../inference/inference.service';
import { InferenceError } from '../inference/inference-error';
import { associateTokens, GeometryOutputZod, OcrOutputZod, resolveGeometry } from '../inference/inference-layout';
import type { Raster } from './raster';

type Checkpoint = NonNullable<Blueprint['inference']>;
type StageContext = {
    ownerId: string;
    drawingId: string;
    blueprint: Blueprint;
    runId: string;
    signal: AbortSignal;
    raster: Raster;
    save: (checkpoint: Checkpoint) => Promise<void>;
};

function rasterHash(raster: Raster) {
    return createHash('sha256').update(raster.bytes).digest('hex');
}

async function persist(
    ctx: StageContext,
    stage: 'geometry' | 'ocr',
    artifact: unknown,
    modelVersion: string,
    durationMs: number,
    checkpoint: (file: Checkpoint['geometry']) => Checkpoint,
) {
    const { blueprint, ownerId, drawingId, runId, signal } = ctx;
    signal.throwIfAborted();
    const upload = blueprintFiles.openUploadStream(stage + '.json', {
        metadata: { ownerId, drawingId, page: blueprint.pageNumber, blueprintId: blueprint.id, runId, purpose: 'inference-' + stage },
    });
    const fileId = upload.id.toHexString();
    const next = checkpoint({ fileId, modelVersion, durationMs, runId });
    try {
        await new Promise<void>((resolve, reject) => {
            upload.once('finish', resolve);
            upload.once('error', reject);
            upload.end(JSON.stringify(artifact));
        });
        signal.throwIfAborted();
        await ctx.save(next);
        return next;
    } catch (cause) {
        // A failed acknowledgement may still have committed the reference.
        const referenced = await db.drawing.DrawingModel.exists({ _id: drawingId, ownerId, ['blueprints.inference.' + stage + '.fileId']: fileId }).catch(() => true);
        if (!referenced) await blueprintFiles.delete(upload.id).catch(() => console.warn('Could not remove unreferenced inference artifact.'));
        throw cause;
    }
}

async function readFile(fileId: string, signal: AbortSignal) {
    const chunks: Buffer[] = [];
    for await (const chunk of blueprintFiles.openDownloadStream(new ObjectId(fileId))) {
        signal.throwIfAborted();
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

async function geometry(ctx: StageContext) {
    const hash = rasterHash(ctx.raster);
    const saved = ctx.blueprint.inference;
    if (saved?.rasterHash === hash) {
        const bytes = await readFile(saved.geometry.fileId, ctx.signal);
        const artifact: unknown = JSON.parse(bytes.toString('utf8'));
        const output = GeometryOutputZod.parse(artifact);
        return { checkpoint: saved, raw: resolveGeometry(output).raw };
    }
    const start = performance.now();
    const output = await $$inferenceService.predictGeometry(ctx);
    const duration = Math.round(performance.now() - start);
    const { raw, sourceRows } = resolveGeometry(output);
    const checkpoint = await persist(ctx, 'geometry', { ...output, sourceRows }, output.prediction.model.version, duration, (file) => ({
        rasterHash: hash,
        geometry: file,
    }));
    return { checkpoint, raw };
}

async function recognize(ctx: StageContext, checkpoint: Checkpoint, raw: ProcessingPrediction) {
    const start = performance.now();
    const output = await $$inferenceService.predictOcr(ctx);
    const duration = Math.round(performance.now() - start);
    const tokensByTarget = associateTokens(raw, output);
    await persist(ctx, 'ocr', { ...output, tokensByTarget }, output.prediction.model.version, duration, (ocr) => ({ ...checkpoint, ocr }));
}

export async function processRaster(ctx: StageContext) {
    const { checkpoint, raw } = await geometry(ctx);
    const degraded: string[] = [];
    if (!checkpoint.ocr) {
        try {
            await recognize(ctx, checkpoint, raw);
        } catch (cause) {
            if (!(cause instanceof InferenceError) || ctx.signal.aborted) throw cause;
            degraded.push('ocr');
        }
    }
    return { raw, degraded, detectedProperties: db.drawing.layoutProperties(raw) };
}

export async function retryOcr(params: Omit<StageContext, 'raster'>) {
    const { blueprint, signal } = params;
    const { raster, layout, inference } = blueprint;
    if (!raster || !layout || !inference || inference.ocr) return;
    const bytes = await readFile(raster.fileId, signal);
    const page = { bytes, width: raster.width, height: raster.height };
    if (rasterHash(page) !== inference.rasterHash) throw new InferenceError('The stored page does not match the saved geometry.');
    await recognize({ ...params, raster: page }, inference, layout.source.prediction);
}

const RoomTokensZod = OcrOutputZod.extend({
    tokensByTarget: z.record(z.string(), z.array(z.number().int().nonnegative())),
}).refine(({ tokensByTarget, prediction }) => Object.values(tokensByTarget).every((indices) => indices.every((index) => index < prediction.ocr.length)));

export async function readRoomEvidence(blueprint: Blueprint, roomId: string, signal: AbortSignal) {
    if (!blueprint.raster) throw new Error('Missing raster.');
    const bytes = await readFile(blueprint.raster.fileId, signal);
    const ocr = blueprint.inference?.ocr;
    if (!ocr) return { bytes, tokens: [] };
    const payload: unknown = JSON.parse((await readFile(ocr.fileId, signal)).toString('utf8'));
    const { prediction, tokensByTarget } = RoomTokensZod.parse(payload);
    const tokens = (tokensByTarget[roomId] ?? []).slice(0, 32).map((index) => prediction.ocr[index].text.slice(0, 100));
    return { bytes, tokens };
}
