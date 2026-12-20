import { TRPCError } from '@trpc/server';
import type { z } from 'zod';

import type { RenameDrawingZod, UpdateDrawingUploadZod } from '@repo/types';

import { db } from '../../db';

async function get({ id, ownerId }: { id: string; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).select('-canvasDocument -canvasRevision').lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
    return db.drawing.DrawingDto(doc);
}

async function rename({ input, ownerId }: { input: z.infer<typeof RenameDrawingZod>; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOneAndUpdate({ _id: input.id, ownerId }, { $set: { title: input.title } }, { returnDocument: 'after' }).lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
    return db.drawing.DrawingDto(doc);
}

async function updateUpload({ input, ownerId }: { input: z.infer<typeof UpdateDrawingUploadZod>; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOneAndUpdate(
        { _id: input.id, ownerId, 'blueprints.pageNumber': input.page ?? 1 },
        {
            $set: {
                ...(input.name !== undefined ? { 'blueprints.$[blueprint].attachment.name': input.name } : {}),
                ...(input.hiddenFromCanvas !== undefined ? { 'blueprints.$[blueprint].attachment.hiddenFromCanvas': input.hiddenFromCanvas } : {}),
            },
        },
        { returnDocument: 'after', arrayFilters: [{ 'blueprint.pageNumber': input.page ?? 1 }] },
    ).lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Upload not found.' });
    return db.drawing.DrawingDto(doc);
}

async function list({ ownerId }: { ownerId: string }) {
    const docs = await db.drawing.DrawingModel.find({ ownerId }).select('-canvasDocument -canvasRevision -workspaceThumbnail').sort({ updatedAt: -1 }).lean();
    return docs.map(db.drawing.DrawingDto);
}

async function create({ ownerId }: { ownerId: string }) {
    const doc = await db.drawing.DrawingModel.create({ ownerId });
    return db.drawing.DrawingDto(doc.toObject());
}

export const $$drawingService = { get, list, create, rename, updateUpload } as const;
