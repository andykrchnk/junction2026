import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { CommentCreateZod, CommentDeleteZod, CommentListZod } from '@repo/types';
import { type Blueprint, BlueprintZod, type CommentCreate, type ScanComment, ScanCommentZod } from '@repo/types';

import { db } from '../../db';

const MAX_COMMENTS = 500;
async function getSnapshot({ drawingId, ownerId }: Readonly<{ drawingId: string; ownerId: string }>): Promise<{ blueprints: Blueprint[]; comments: ScanComment[] }> {
    const doc = await db.drawing.DrawingModel.findOne({ _id: drawingId, ownerId }).select('blueprints').lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
    const { blueprints } = z.object({ blueprints: z.array(BlueprintZod) }).parse(doc);
    const comments = blueprints.flatMap((blueprint) => blueprint.comments);
    const userComments = comments
        .filter((comment) => comment.type === 'comment' && comment.source === 'user')
        .toSorted(
            (first, second) =>
                (first.number ?? Number.MAX_SAFE_INTEGER) - (second.number ?? Number.MAX_SAFE_INTEGER) ||
                first.createdAt.localeCompare(second.createdAt) ||
                first.id.localeCompare(second.id),
        );
    const corrections = userComments.flatMap((comment, index) => (comment.number === index + 1 ? [] : [{ comment, number: index + 1 }]));
    // Include deleted user comments to preserve their numbers; annotations never consume a number.
    for (const { comment, number } of corrections) {
        await db.drawing.DrawingModel.updateOne(
            { _id: drawingId, ownerId },
            { $set: { 'blueprints.$[].comments.$[comment].number': number } },
            {
                arrayFilters: [
                    {
                        'comment.id': comment.id,
                        'comment.type': 'comment',
                        'comment.source': 'user',
                        'comment.number': comment.number === undefined ? { $exists: false } : comment.number,
                    },
                ],
            },
        );
    }
    if (corrections.length) return getSnapshot({ drawingId, ownerId });
    return { blueprints, comments };
}

function existingComment({ comments, input }: Readonly<{ comments: ScanComment[]; input: CommentCreate }>) {
    const existing = comments.find((comment) => comment.id === input.id);
    if (!existing) return undefined;
    const sameTarget =
        (existing.application === 'point' && input.application === 'point' && existing.x === input.x && existing.y === input.y) ||
        (existing.application === 'entity' && input.application === 'entity' && existing.roomId === input.roomId && existing.fixtureId === input.fixtureId);
    if (existing.deletedAt != null || existing.source !== 'user' || existing.type !== 'comment' || existing.page !== input.page || existing.text !== input.text || !sameTarget) {
        throw new TRPCError({ code: 'CONFLICT', message: 'This comment ID was already used for a different comment.' });
    }
    return existing;
}

async function list({ input, ownerId }: { input: z.infer<typeof CommentListZod>; ownerId: string }) {
    const params = { drawingId: input.drawingId, ownerId };
    return (await getSnapshot(params)).comments.filter((comment) => comment.deletedAt == null);
}

async function remove({ input, ownerId }: { input: z.infer<typeof CommentDeleteZod>; ownerId: string }) {
    const snapshot = await getSnapshot({ drawingId: input.drawingId, ownerId });
    const existing = snapshot.comments.find((comment) => comment.id === input.id);
    if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'Comment not found.' });
    if (existing.type !== 'comment' || existing.source !== 'user') throw new TRPCError({ code: 'FORBIDDEN', message: 'Annotations cannot be deleted.' });
    if (existing.author && existing.author.id !== ownerId) throw new TRPCError({ code: 'FORBIDDEN', message: 'You can only delete your own comments.' });
    await db.drawing.DrawingModel.updateOne(
        { _id: input.drawingId, ownerId },
        {
            $set: { 'blueprints.$[].comments.$[comment].deletedAt': existing.deletedAt ?? new Date().toISOString() },
        },
        {
            arrayFilters: [
                {
                    'comment.id': input.id,
                    'comment.source': 'user',
                    'comment.type': 'comment',
                    $or: [{ 'comment.author.id': ownerId }, { 'comment.author': { $exists: false } }],
                },
            ],
        },
    );
    return { id: input.id };
}

async function create({ input, ownerId, email }: { input: z.infer<typeof CommentCreateZod>; ownerId: string; email: string }) {
    const params = { drawingId: input.drawingId, ownerId };
    const snapshot = await getSnapshot(params);
    const existing = existingComment({ comments: snapshot.comments, input });
    if (existing) return existing;
    const blueprint = snapshot.blueprints.find((item) => item.pageNumber === input.page);
    if (!blueprint) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a page in the uploaded blueprint.' });
    const layout = blueprint.layout;
    const entityTarget = input.application === 'entity' ? input : null;
    if (
        entityTarget &&
        (!layout ||
            (entityTarget.roomId !== null && !layout.rooms.some((room) => room.id === entityTarget.roomId)) ||
            (entityTarget.fixtureId !== null && !layout.fixtures.some((fixture) => fixture.id === entityTarget.fixtureId)))
    ) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a detected room or fixture on this blueprint page.' });
    }
    const comment = ScanCommentZod.parse({
        ...input,
        source: 'user',
        type: 'comment',
        createdAt: new Date().toISOString(),
        number: Math.max(0, ...snapshot.comments.filter((item) => item.type === 'comment' && item.source === 'user').map((item) => item.number ?? 0)) + 1,
        author: { id: ownerId, name: email },
    });
    const saved = await db.drawing.DrawingModel.updateOne(
        {
            _id: input.drawingId,
            ownerId,
            blueprints: {
                $elemMatch: {
                    id: blueprint.id,
                    ...(entityTarget && layout
                        ? {
                              'layout.revision': layout.revision,
                              ...(entityTarget.roomId !== null ? { 'layout.rooms.id': entityTarget.roomId } : { 'layout.fixtures.id': entityTarget.fixtureId }),
                          }
                        : {}),
                },
            },
            'blueprints.comments.id': { $ne: input.id },
            $expr: {
                $and: [
                    { $lt: [{ $sum: { $map: { input: '$blueprints', as: 'blueprint', in: { $size: '$$blueprint.comments' } } } }, MAX_COMMENTS] },
                    {
                        $eq: [
                            {
                                $sum: {
                                    $map: {
                                        input: '$blueprints',
                                        as: 'blueprint',
                                        in: {
                                            $size: {
                                                $filter: {
                                                    input: '$$blueprint.comments',
                                                    as: 'comment',
                                                    cond: { $and: [{ $eq: ['$$comment.source', 'user'] }, { $eq: ['$$comment.type', 'comment'] }] },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                            snapshot.comments.filter((item) => item.source === 'user' && item.type === 'comment').length,
                        ],
                    },
                ],
            },
        },
        { $push: { 'blueprints.$.comments': comment } },
    );
    if (saved.matchedCount) return comment;
    const latest = await getSnapshot(params);
    const duplicate = existingComment({ comments: latest.comments, input });
    if (duplicate) return duplicate;
    if (latest.comments.length >= MAX_COMMENTS) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This drawing supports up to 500 comments.' });
    throw new TRPCError({ code: 'CONFLICT', message: 'The blueprint changed. Reopen the drawing and retry.' });
}

export const $$commentService = { list, remove, create } as const;
