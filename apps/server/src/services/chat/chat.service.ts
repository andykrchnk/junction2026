import { setTimeout as delay } from 'node:timers/promises';

import { TRPCError } from '@trpc/server';
import { BSON } from 'mongodb';
import type { z } from 'zod';

import type { AskDrawingZod, DrawingTraceInputZod, StopDrawingChatZod } from '@repo/types';
import { MessageZod } from '@repo/types';

import { db } from '../../db';
import { $$drawingService } from '../drawings/drawing.service';
import { withDrawingLease } from '../drawings/lease';
import { answer } from './agent';
import { createToolTrace } from './tool-trace';

async function* trace({ input, ownerId, signal }: { input: z.infer<typeof DrawingTraceInputZod>; ownerId: string; signal?: AbortSignal }) {
    let after = Math.max(input.after, Number(input.lastEventId) || 0);
    const deadline = Date.now() + 160_000;
    while (!signal?.aborted && Date.now() < deadline) {
        // Read only this message; ownership is rechecked on every replay/live read.
        const doc = await db.drawing.DrawingModel.findOne({ _id: input.id, ownerId })
            .select({ messages: { $elemMatch: { id: input.messageId } }, lease: 1, leaseUntil: 1 })
            .lean();
        if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
        const message = MessageZod.optional().parse(doc.messages[0]);
        for (const event of message?.trace ?? []) {
            if (event.sequence <= after) continue;
            after = event.sequence;
            yield event;
        }
        const active = doc.lease !== null && doc.leaseUntil != null && doc.leaseUntil.getTime() > Date.now();
        if (message && (message.answer || (!active && message.trace?.length))) return;
        await delay(300, undefined, { signal }).catch((cause: unknown) => {
            if (!signal?.aborted) throw cause;
        });
    }
}

async function stop({ input, ownerId }: { input: z.infer<typeof StopDrawingChatZod>; ownerId: string }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: input.id, ownerId }).select('lease activeChatMessageId').lean();
    if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Drawing not found.' });
    if (doc.lease && doc.activeChatMessageId === input.messageId) {
        await db.drawing.DrawingModel.updateOne(
            {
                _id: input.id,
                ownerId,
                lease: doc.lease,
                activeChatMessageId: input.messageId,
                messages: { $elemMatch: { id: input.messageId, answer: null } },
            },
            {
                $set: {
                    'messages.$.stopped': true,
                    'messages.$.answer': {
                        text: 'Response stopped.',
                        status: 'answered',
                        references: [],
                        clarificationQuestion: null,
                        userProvidedInformation: [],
                    },
                    lease: null,
                    leaseUntil: null,
                    activeChatMessageId: null,
                    error: null,
                },
            },
        );
    }
    return $$drawingService.get({ id: input.id, ownerId });
}

async function ask({ input, ownerId }: { input: z.infer<typeof AskDrawingZod>; ownerId: string }) {
    return withDrawingLease({
        id: input.id,
        ownerId,
        chatMessageId: input.message.id,
        operation: async (drawing, signal, lease) => {
            if (!drawing.blueprints.length) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Upload a blueprint first.' });
            const previous = drawing.messages.find((message) => message.id === input.message.id);
            if (previous?.question !== undefined && previous.question !== input.message.question)
                throw new TRPCError({ code: 'BAD_REQUEST', message: 'This question ID was already used.' });
            if (previous?.answer) return {};
            if (!previous) {
                if (drawing.messages.some((message) => !message.answer)) throw new TRPCError({ code: 'CONFLICT', message: 'Retry the unanswered question first.' });
                if (drawing.messages.length >= 100) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This PoC supports 100 questions per drawing. Create a new session.' });
                const message = { ...input.message, answer: null };
                const saved = await db.drawing.DrawingModel.updateOne({ _id: input.id, ownerId, lease, leaseUntil: { $gt: new Date() } }, { $push: { messages: message } });
                if (!saved.matchedCount) throw new TRPCError({ code: 'CONFLICT', message: 'Processing expired. Please retry.' });
                drawing.messages.push(message);
            }
            const trace = createToolTrace(drawing, ownerId, input.message.id, lease, signal);
            await trace.emit({ type: 'run_started' });
            try {
                const output = await answer(drawing, signal, trace);
                const messages = drawing.messages.map((message) => (message.id === input.message.id ? { ...message, answer: output } : message));
                const current = await db.drawing.DrawingModel.findOne({ _id: input.id, ownerId, lease }).lean();
                if (!current) throw new TRPCError({ code: 'CONFLICT', message: 'Processing expired. Please retry.' });
                // Reserve space for the completion event committed alongside the answer.
                if (BSON.calculateObjectSize({ ...current, messages }) > 15 * 1024 * 1024 - 1024) {
                    throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'This answer exceeds the session’s supported storage size.' });
                }
                await trace.complete();
                return { messages };
            } catch (cause) {
                await trace.emit({
                    type: 'run_failed',
                    summary: signal.aborted ? 'Answer generation was interrupted. Retry to continue.' : 'Could not complete the answer. Please retry.',
                });
                throw cause;
            }
        },
    });
}

export const $$chatService = { trace, stop, ask } as const;
