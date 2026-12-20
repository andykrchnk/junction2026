import { TRPCError } from '@trpc/server';
import type { z } from 'zod';

import type { DrawingIdZod, SaveCanvasZod } from '@repo/types';
import { CanvasStateZod } from '@repo/types';

import { db } from '../../db';
import { acknowledgeCanvasAction } from '../chat/tool-trace';
import { $$drawingService } from './drawing.service';

async function getCanvas({ input, ownerId }: { input: z.infer<typeof DrawingIdZod>; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: input.id, ownerId }).select('canvasDocument canvasRevision').lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
    return CanvasStateZod.parse({ document: doc.canvasDocument ?? null, revision: doc.canvasRevision ?? 0 });
}

async function saveCanvas({ input, ownerId }: { input: z.infer<typeof SaveCanvasZod>; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOneAndUpdate(
        {
            _id: input.id,
            ownerId,
            ...(input.revision === 0 ? { $or: [{ canvasRevision: 0 }, { canvasRevision: { $exists: false } }] } : { canvasRevision: input.revision }),
        },
        { $set: { canvasDocument: input.document }, $inc: { canvasRevision: 1 } },
        { returnDocument: 'after' },
    )
        .select('canvasDocument canvasRevision')
        .lean();
    if (!doc) {
        await $$drawingService.get({ id: input.id, ownerId });
        throw new TRPCError({
            code: 'CONFLICT',
            message: 'This canvas was updated in another tab. Your local recovery copy is retained. Reopen the drawing to load the latest version.',
        });
    }
    return CanvasStateZod.parse({ document: doc.canvasDocument, revision: doc.canvasRevision });
}

export const $$canvasService = { getCanvas, saveCanvas, acknowledgeCanvasAction } as const;
