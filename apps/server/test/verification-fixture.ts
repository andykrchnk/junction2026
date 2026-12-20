import { once } from 'node:events';

import { ObjectId } from 'mongodb';
import sharp from 'sharp';

import { BlueprintZod, type VerificationTarget } from '@repo/types';

import { db } from '../src/db';
import { blueprintFiles } from '../src/db/blueprint-files';
import type { TRPCContext } from '../src/shared/trpc';
import { drawingRouter } from '../src/trpc/routers/drawing.router';

async function store(name: string, bytes: Buffer) {
    const upload = blueprintFiles.openUploadStream(name);
    const finished = once(upload, 'finish');
    upload.end(bytes);
    await finished;
    return upload.id.toHexString();
}

export async function verificationFixture(context: TRPCContext) {
    const user = await db.user.create({ betterAuthUserId: new ObjectId().toHexString(), email: crypto.randomUUID() + '@example.test' });
    const caller = drawingRouter.createCaller({ ...context, user });
    const { id } = await caller.create();
    const image = { width: 100, height: 100 };
    const raster = await store(
        'room.png',
        await sharp({ create: { ...image, channels: 3, background: 'white' } })
            .png()
            .toBuffer(),
    );
    const room = {
        id: 'room-001',
        class: 'Bath',
        confidence: 0.72,
        geometry: {
            type: 'Polygon',
            coordinates: [
                [
                    [10, 10],
                    [90, 10],
                    [90, 90],
                    [10, 90],
                    [10, 10],
                ],
            ],
        },
    };
    const prediction = { coordinate_system: 'image_pixels', image, rooms: [room], fixtures: [] };
    const tokens = ['KITCHEN', 'OTHER ROOM'].map((text) => ({
        text,
        confidence: 0.97,
        polygon: [
            [20, 20],
            [60, 20],
            [60, 30],
            [20, 30],
        ],
    }));
    const ocr = await store(
        'ocr.json',
        Buffer.from(
            JSON.stringify({
                prediction: { coordinate_system: 'original_image_pixels', model: { name: 'paddleocr', version: '1' }, image, ocr: tokens },
                tokensByTarget: { [room.id]: [0] },
            }),
        ),
    );
    const artifact = { durationMs: 10, modelVersion: '1', runId: crypto.randomUUID() };
    const target: VerificationTarget = { id, blueprintId: 'sheet-1', revision: crypto.randomUUID(), roomId: room.id };
    const blueprint = BlueprintZod.parse({
        id: target.blueprintId,
        pageNumber: 1,
        attachment: { id: raster, name: 'room.png', mediaType: 'image/png', pageNumber: 1 },
        raster: { fileId: raster, ...image },
        inference: {
            rasterHash: 'a'.repeat(64),
            geometry: { ...artifact, fileId: await store('geometry.json', Buffer.from(JSON.stringify(prediction))) },
            ocr: { ...artifact, fileId: ocr },
        },
        layout: {
            revision: target.revision,
            summary: '',
            rooms: [{ ...room, enrichment: { type: 'pending' } }],
            fixtures: [],
            limitations: [],
            source: { prediction, createdAt: new Date().toISOString(), degraded: [] },
        },
        misc: [],
        comments: [],
        ppmCandidates: [],
        ppm: null,
        status: { type: 'pending', stage: 'ppm' },
    });
    await db.drawing.DrawingModel.updateOne({ _id: id, ownerId: user.id }, { $set: { blueprints: [blueprint] } });
    return { caller, target };
}
