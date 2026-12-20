import { TRPCError } from '@trpc/server';
import sharp from 'sharp';

import { type ProcessingGeometry, type ReviewRoom, RoomVerificationZod, type VerificationMode, VerificationModeZod, type VerificationTarget, type VerifyRoom } from '@repo/types';

import { db } from '../../db';
import { withDeadline } from '../../shared/deadline';
import { Env } from '../../shared/env';
import { $$drawingService } from '../drawings/drawing.service';
import { $$entityService } from '../drawings/entity.service';
import { readRoomEvidence } from '../processing/inference-artifacts';
import { $$inferenceService } from './inference.service';
import { verifyEvidence } from './verification';

async function roomViews({ bytes, geometry, width, height }: { bytes: Buffer; geometry: ProcessingGeometry; width: number; height: number }) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const [x0, y0, x1, y1] = polygons
        .flat(2)
        .reduce<[number, number, number, number]>(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [width, height, 0, 0]);
    const pad = Math.max(45, 0.14 * Math.max(x1 - x0, y1 - y0));
    const left = Math.max(0, Math.floor(x0 - pad));
    const top = Math.max(0, Math.floor(y0 - pad));
    const crop = { left, top, width: Math.min(width, Math.ceil(x1 + pad)) - left, height: Math.min(height, Math.ceil(y1 + pad)) - top };
    const image = sharp(bytes);
    const clean = await image.clone().extract(crop).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
    const path = polygons
        .flat()
        .map((ring) => 'M' + ring.map(([x, y]) => [x - left, y - top].join(',')).join('L') + 'Z')
        .join(' ');
    const overlay = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${clean.info.width}" height="${clean.info.height}" viewBox="0 0 ${crop.width} ${crop.height}"><path d="${path}" fill="none" stroke="#c000b5" stroke-width="${(2 * crop.width) / clean.info.width}"/></svg>`,
    );
    const marked = await sharp(clean.data)
        .composite([{ input: overlay }])
        .png()
        .toBuffer();
    const overview = await image.resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return [clean.data, marked, overview];
}

async function currentMode({ ownerId }: { ownerId: string }) {
    const user = await db.user.UserModel.findById(ownerId).select('verificationMode').lean();
    if (!user) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in to continue.' });
    return VerificationModeZod.parse(user.verificationMode ?? 'off');
}

async function settings({ ownerId, target }: { ownerId: string; target: VerificationTarget }) {
    const [mode, localReady, latest] = await Promise.all([currentMode({ ownerId }), $$inferenceService.localReady(), db.verification.latest({ ownerId, target })]);
    return { mode, localReady, openaiConfigured: Boolean(Env.OPENAI_API_KEY), latest };
}

async function setMode({ ownerId, mode }: { ownerId: string; mode: VerificationMode }) {
    const result = await db.user.UserModel.updateOne({ _id: ownerId }, { $set: { verificationMode: mode } });
    if (!result.matchedCount) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in to continue.' });
    return mode;
}

async function verifyRoom({ input, ownerId, signal }: { input: VerifyRoom; ownerId: string; signal?: AbortSignal }) {
    const drawing = await $$drawingService.get({ id: input.id, ownerId });
    const blueprint = drawing.blueprints.find((item) => item.id === input.blueprintId);
    const room = blueprint?.layout?.rooms.find((item) => item.id === input.roomId);
    if (!blueprint?.layout || !blueprint.raster || !room) throw new TRPCError({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (drawing.busy || blueprint.layout.revision !== input.revision)
        throw new TRPCError({ code: 'CONFLICT', message: 'Drawing is processing or has changed. Refresh and retry.' });
    const mode = await currentMode({ ownerId });
    if (mode === 'off' || mode !== input.provider)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Verification settings changed. Refresh before verifying this room.' });
    const { width, height } = blueprint.raster;
    const run = await db.verification.VerificationModel.create({
        ownerId,
        drawingId: input.id,
        blueprintId: input.blueprintId,
        roomId: input.roomId,
        revision: input.revision,
        provider: mode,
    });
    try {
        const result = await withDeadline({
            signal: signal ?? new AbortController().signal,
            timeoutMs: 30000,
            label: 'Room verification',
            run: async (signal) => {
                const { bytes, tokens } = await readRoomEvidence(blueprint, input.roomId, signal);
                const images = await roomViews({ bytes, geometry: room.geometry, width, height });
                const result = await verifyEvidence(mode, room.class, images, tokens, signal);
                return RoomVerificationZod.parse({ ...input, ...result, runId: run._id.toHexString() });
            },
        });
        run.result = result;
        await run.save();
        return result;
    } catch (cause) {
        if (cause instanceof TRPCError) throw cause;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Room verification failed. Check the selected provider and retry.', cause });
    }
}

async function reviewRoom({ input, ownerId }: { input: ReviewRoom; ownerId: string }) {
    const result = await db.verification.latest({ ownerId, target: input });
    if (!result || result.runId !== input.runId || result.decision.type !== 'suggest') {
        throw new TRPCError({ code: 'CONFLICT', message: 'This suggestion is no longer current. Refresh and retry.' });
    }
    const suggestion = result.decision.class;
    return $$entityService.updateEntityClass({
        ownerId,
        input: {
            id: input.id,
            blueprintId: input.blueprintId,
            revision: input.revision,
            entityId: input.roomId,
            kind: 'room',
            class: input.action === 'accept' ? suggestion : result.originalClass,
        },
        review: { runId: result.runId, provider: result.provider, suggestion, action: input.action },
    });
}

export const $$verificationService = { settings, setMode, verifyRoom, reviewRoom } as const;
