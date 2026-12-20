import { TRPCError } from '@trpc/server';
import sharp from 'sharp';

import type { ProcessingGeometry, VerifyRoom } from '@repo/types';

import { withDeadline } from '../../shared/deadline';
import { $$drawingService } from '../drawings/drawing.service';
import { readRoomEvidence } from '../processing/inference-artifacts';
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

async function verifyRoom({ input, ownerId, signal }: { input: VerifyRoom; ownerId: string; signal?: AbortSignal }) {
    const drawing = await $$drawingService.get({ id: input.id, ownerId });
    const blueprint = drawing.blueprints.find((item) => item.id === input.blueprintId);
    const room = blueprint?.layout?.rooms.find((item) => item.id === input.roomId);
    if (!blueprint?.layout || !blueprint.raster || !room) throw new TRPCError({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (drawing.busy || blueprint.layout.revision !== input.revision)
        throw new TRPCError({ code: 'CONFLICT', message: 'Drawing is processing or has changed. Refresh and retry.' });
    const { width, height } = blueprint.raster;
    try {
        return await withDeadline({
            signal: signal ?? new AbortController().signal,
            timeoutMs: 30000,
            label: 'Room verification',
            run: async (signal) => {
                const { bytes, tokens } = await readRoomEvidence(blueprint, input.roomId, signal);
                const images = await roomViews({ bytes, geometry: room.geometry, width, height });
                const result = await verifyEvidence(input.provider, room.class, images, tokens, signal);
                return { ...input, ...result };
            },
        });
    } catch (cause) {
        if (cause instanceof TRPCError) throw cause;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Room verification failed. Check the selected provider and retry.', cause });
    }
}

export const $$verificationService = { verifyRoom } as const;
