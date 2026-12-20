import { TRPCError } from '@trpc/server';
import type { z } from 'zod';

import { blueprintNeedsAnalysis } from '@repo/types';

import { db } from '../../db';
import { database } from '../../db/connection';
import { withDeadline } from '../../shared/deadline';
import { Env } from '../../shared/env';
import { $$drawingService } from '../drawings/drawing.service';
import { InferenceError } from '../inference/inference-error';
import { blueprintJobFilter } from './blueprint-job';
import { processBlueprint } from './blueprint-processing';
import { detectDrawing } from './detection';
import { retryOcr } from './inference-artifacts';
import type { JobDataZod } from './queue';
import { DRAWING_JOB, QUEUE_COLLECTION } from './queue';

const MAX_ATTEMPTS = 3;

// Progress doubles as an outbox record, atomically committed with uploaded pages.
async function enqueueDrawing({ id, ownerId, page, retryPpm = false }: { id: string; ownerId: string; page?: number; retryPpm?: boolean }) {
    const drawing = await $$drawingService.get({ id, ownerId });
    if (drawing.processing?.status === 'queued' || drawing.processing?.status === 'running') return drawing;
    if (page !== undefined && !drawing.blueprints.some((blueprint) => blueprint.pageNumber === page))
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid blueprint page.' });
    if (retryPpm && drawing.blueprints.some((blueprint) => !blueprint.layout || !blueprint.raster))
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Complete inference before retrying calibration.' });
    const selected = drawing.blueprints.find((blueprint) => blueprint.pageNumber === page);
    const ocrOnly = selected?.inference && !selected.inference.ocr && selected.layout?.source.degraded.includes('ocr');
    const pages = drawing.blueprints
        .filter((blueprint) => (ocrOnly || retryPpm || blueprintNeedsAnalysis(blueprint)) && (page === undefined || blueprint.pageNumber === page))
        .map((blueprint) => blueprint.pageNumber);
    if (!pages.length) return drawing;
    const processingJob = db.drawing.createProcessingJob(pages);
    if (ocrOnly) processingJob.tasks[0].retryOcr = true;
    await db.drawing.DrawingModel.updateOne(
        {
            _id: id,
            ownerId,
            'processingJob.status': { $nin: ['queued', 'running'] },
            $and: [{ $or: [{ lease: null }, { leaseUntil: { $lte: new Date() } }] }, { $or: [{ inferenceLease: null }, { inferenceLeaseUntil: { $lte: new Date() } }] }],
        },
        {
            $set: {
                processingJob,
                error: null,
                ...(retryPpm
                    ? {
                          'blueprints.$[].ppm': null,
                          'blueprints.$[].ppmCandidates': null,
                          'blueprints.$[].status': { type: 'pending', stage: 'ppm' },
                      }
                    : {}),
            },
            ...(retryPpm ? { $pull: { 'blueprints.$[].comments': { source: 'ppm' } } } : {}),
        },
    );
    return $$drawingService.get({ id, ownerId });
}

// Aggregate the current tasks in the same update as a page checkpoint. A sibling
// may finish or an upload may append pages while this worker is awaiting a provider.
const summarizeJob = {
    $set: {
        'processingJob.status': {
            $cond: [{ $allElementsTrue: [{ $map: { input: '$processingJob.tasks', as: 'task', in: { $eq: ['$$task.status', 'completed'] } } }] }, 'completed', 'running'],
        },
        'processingJob.cursor': { $size: { $filter: { input: '$processingJob.tasks', as: 'task', cond: { $eq: ['$$task.status', 'completed'] } } } },
    },
};

function pageCheckpoint({ page, fields }: { page: number; fields: Record<string, unknown> }) {
    return {
        $set: {
            'processingJob.tasks': {
                $map: {
                    input: '$processingJob.tasks',
                    as: 'task',
                    in: { $cond: [{ $eq: ['$$task.page', page] }, { $mergeObjects: ['$$task', { $literal: fields }] }, '$$task'] },
                },
            },
        },
    };
}

async function upgradeLegacyJob({ id }: { id: string }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, 'processingJob.tasks': { $exists: false } }).lean();
    if (!doc || !doc.processingJob) return;
    const previous = db.drawing.StoredJobZod.parse(doc.processingJob);
    if (previous.status === 'completed') return;
    const now = new Date();
    // Let a pre-upgrade worker finish its active stage before moving the run.
    if ([previous.leaseUntil, doc.leaseUntil, doc.inferenceLeaseUntil].some((deadline) => deadline && deadline > now)) return;
    if (previous.status === 'running' && !previous.leaseUntil && doc.updatedAt.getTime() + 300_000 > now.getTime()) return;
    const tasks = previous.pages.map((page, index) => ({
        ...db.drawing.createPageProcessingJob(page),
        status: index < previous.cursor ? 'completed' : 'queued',
        attempts: index === previous.cursor ? previous.attempts : 0,
    }));
    await db.drawing.DrawingModel.updateOne(
        {
            _id: doc._id,
            'processingJob.id': previous.id,
            'processingJob.pages': previous.pages,
            'processingJob.status': previous.status,
            'processingJob.lease': previous.lease,
            'processingJob.tasks': { $exists: false },
            $and: [{ $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }, { $or: [{ inferenceLeaseUntil: null }, { inferenceLeaseUntil: { $lte: now } }] }],
        },
        {
            $set: {
                // A fresh ID fences jobs scheduled by the old, session-level worker.
                processingJob: { ...previous, id: crypto.randomUUID(), status: 'running', lease: null, leaseUntil: null, startedAt: null, tasks },
                lease: null,
                leaseUntil: null,
                inferenceLease: null,
                inferenceLeaseUntil: null,
                error: null,
            },
        },
    );
}

// Fence an expired page before unlocking its Agenda record. Other pages continue.
async function recoverExpiredDrawingJob({ id }: { id: string }) {
    await upgradeLegacyJob({ id });
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, 'processingJob.status': { $in: ['queued', 'running'] } }).lean();
    if (!doc) return false;
    const progress = db.drawing.StoredJobZod.parse(doc.processingJob);
    if (!progress.tasks) return false;
    let recovered = false;
    for (const [index, task] of progress.tasks.entries()) {
        if (task.status === 'completed') continue;
        if (task.status === 'running' && task.leaseUntil && task.leaseUntil.getTime() > Date.now()) continue;
        if (task.status === 'queued' && [doc.leaseUntil, doc.inferenceLeaseUntil].some((date) => date && date.getTime() > Date.now())) continue;
        let completed = false;
        if (task.status === 'running') {
            const blueprint = doc.blueprints.find((item) => item.pageNumber === task.page);
            const saved = !blueprint || (task.retryOcr ? !!blueprint.inference?.ocr : !blueprintNeedsAnalysis(blueprint));
            const exhausted = !saved && task.attempts >= MAX_ATTEMPTS;
            completed = saved || exhausted;
            const message = exhausted
                ? 'Processing timed out repeatedly. Retry incomplete pages to resume from saved results.'
                : 'Processing was interrupted. Retrying from saved results.';
            const root = `processingJob.tasks.${index}`;
            const stage = blueprint && 'stage' in blueprint.status ? blueprint.status.stage : blueprint?.layout ? 'ppm' : 'inference';
            const result = await db.drawing.DrawingModel.updateOne(
                {
                    _id: doc._id,
                    'processingJob.id': progress.id,
                    [`${root}.page`]: task.page,
                    [`${root}.status`]: 'running',
                    [`${root}.lease`]: task.lease,
                    [`${root}.leaseUntil`]: task.leaseUntil ?? null,
                },
                [
                    {
                        $set: {
                            ...pageCheckpoint({
                                page: task.page,
                                fields: {
                                    status: completed ? 'completed' : 'queued',
                                    lease: null,
                                    leaseUntil: null,
                                    startedAt: null,
                                    availableAt: new Date(),
                                    lastError: saved ? null : message,
                                },
                            }).$set,
                            ...(exhausted && !task.retryOcr && blueprint
                                ? {
                                      blueprints: {
                                          $map: {
                                              input: '$blueprints',
                                              as: 'blueprint',
                                              in: {
                                                  $cond: [
                                                      { $eq: ['$$blueprint.pageNumber', task.page] },
                                                      { $mergeObjects: ['$$blueprint', { $literal: { status: { type: 'failed', stage, error: message } } }] },
                                                      '$$blueprint',
                                                  ],
                                              },
                                          },
                                      },
                                  }
                                : {}),
                        },
                    },
                    summarizeJob,
                ],
                { updatePipeline: true },
            );
            if (!result.matchedCount) continue;
            recovered = true;
        }
        const queueJob = await database.collection(QUEUE_COLLECTION).findOne({
            name: DRAWING_JOB,
            'data.runId': progress.id,
            'data.page': task.page,
            lockedAt: { $lte: task.status === 'running' ? (task.startedAt ?? doc.updatedAt) : new Date(Date.now() - 10_000) },
        });
        if (queueJob) {
            const result = await database
                .collection(QUEUE_COLLECTION)
                .updateOne({ _id: queueJob._id, lockedAt: queueJob.lockedAt }, { $set: { lockedAt: null, nextRunAt: completed ? null : task.availableAt, disabled: completed } });
            recovered ||= result.modifiedCount > 0;
        }
    }
    return recovered;
}

// Each Agenda record owns one blueprint; each invocation executes one bounded stage.
async function processDrawingStage({ data, signal }: { data: z.infer<typeof JobDataZod>; signal: AbortSignal }) {
    if (signal.aborted) return;
    const current = await db.drawing.DrawingModel.findOne({ _id: data.drawingId, 'processingJob.id': data.runId }).lean();
    if (!current) return;
    const progress = db.drawing.StoredJobZod.parse(current.processingJob);
    const index = progress.tasks?.findIndex((task) => task.page === data.page) ?? -1;
    if (index < 0) return;
    const target = current.blueprints.find((item) => item.pageNumber === data.page);
    const inference = progress.tasks?.[index].retryOcr || (target && (!target.layout || !target.raster));
    const stageTimeout = inference ? Env.INFERENCE_TIMEOUT_MS + 30_000 : 120_000;
    const startedAt = new Date();
    const token = crypto.randomUUID();
    const root = `processingJob.tasks.${index}`;
    const doc = await db.drawing.DrawingModel.findOneAndUpdate(
        {
            _id: data.drawingId,
            'processingJob.id': data.runId,
            [`${root}.page`]: data.page,
            [`${root}.status`]: 'queued',
            [`${root}.availableAt`]: { $lte: startedAt },
            $and: [{ $or: [{ lease: null }, { leaseUntil: { $lte: startedAt } }] }, { $or: [{ inferenceLease: null }, { inferenceLeaseUntil: { $lte: startedAt } }] }],
        },
        {
            $set: {
                'processingJob.status': 'running',
                [`${root}.status`]: 'running',
                [`${root}.lease`]: token,
                [`${root}.startedAt`]: startedAt,
                [`${root}.leaseUntil`]: new Date(startedAt.getTime() + stageTimeout + 30_000),
                // The claim only matches absent/expired foreground leases.
                lease: null,
                leaseUntil: null,
                inferenceLease: null,
                inferenceLeaseUntil: null,
                activeChatMessageId: null,
                error: null,
            },
            $inc: { [`${root}.attempts`]: 1 },
        },
        { returnDocument: 'after' },
    ).lean();
    if (!doc) return;
    const drawing = db.drawing.DrawingDto(doc);
    const task = db.drawing.StoredJobZod.parse(doc.processingJob).tasks?.[index];
    if (!task) throw new Error('Claimed blueprint job is missing.');
    const job = { runId: data.runId, page: data.page, index, lease: token };
    const ownership = () => ({ _id: drawing.id, ownerId: doc.ownerId, ...blueprintJobFilter(job) });
    let advance = false;
    let failed = false;
    let backpressure = false;
    let lastError: string | null = null;
    try {
        const blueprint = drawing.blueprints.find((item) => item.pageNumber === data.page);
        if (task.attempts > MAX_ATTEMPTS) throw new Error('Repeatedly interrupted processing');
        if (task.retryOcr && blueprint?.layout) {
            // Patch only provenance. The user may have edited the layout since detection.
            const source = blueprint.layout.source;
            await retryOcr({
                blueprint,
                ownerId: doc.ownerId,
                drawingId: drawing.id,
                runId: data.runId,
                signal: AbortSignal.any([signal, AbortSignal.timeout(stageTimeout)]),
                save: async (checkpoint) => {
                    const saved = await db.drawing.DrawingModel.updateOne(
                        {
                            ...ownership(),
                            blueprints: {
                                $elemMatch: { id: blueprint.id, 'inference.geometry.fileId': checkpoint.geometry.fileId, 'inference.ocr': { $exists: false } },
                            },
                        },
                        {
                            $set: {
                                'blueprints.$.inference': checkpoint,
                                'blueprints.$.layout.source.degraded': source.degraded.filter((stage) => stage !== 'ocr'),
                            },
                            $pull: { 'blueprints.$.layout.limitations': 'Inference enrichment was incomplete: ocr.' },
                        },
                    );
                    if (!saved.matchedCount) throw new Error('OCR retry expired.');
                },
            });
            advance = true;
            return;
        }
        if (!blueprint || !blueprintNeedsAnalysis(blueprint)) {
            advance = true;
            return;
        }
        if (!blueprint.layout || !blueprint.raster) {
            const updated = await withDeadline({
                signal,
                timeoutMs: stageTimeout,
                label: 'Object detection',
                run: (stageSignal) => detectDrawing({ id: drawing.id, ownerId: doc.ownerId, page: data.page, job: { ...job, signal: stageSignal } }),
            });
            advance = updated.blueprints.find((item) => item.pageNumber === data.page)?.status.type === 'not_configured';
        } else if (!Env.OPENAI_API_KEY) {
            await db.drawing.DrawingModel.updateOne(
                { ...ownership(), 'blueprints.id': blueprint.id },
                { $set: { 'blueprints.$.status': { type: 'partial', stage: 'misc', error: 'Analysis is not configured. Inference results are saved.' } } },
            );
            advance = true;
        } else {
            await withDeadline({
                signal,
                timeoutMs: stageTimeout,
                label: 'Blueprint analysis',
                run: (stageSignal) => processBlueprint({ drawing, ownerId: doc.ownerId, signal: stageSignal, lease: token, blueprintId: blueprint.id, job }),
            });
            const updated = await $$drawingService.get({ id: drawing.id, ownerId: doc.ownerId });
            advance = updated.blueprints.find((item) => item.pageNumber === data.page)?.status.type === 'ready';
        }
    } catch (cause) {
        failed = true;
        lastError = signal.aborted ? 'Processing was interrupted. Retrying from saved results.' : 'Processing failed or timed out. Retrying from saved results.';
        backpressure = (cause instanceof InferenceError && cause.busy) || (cause instanceof TRPCError && cause.cause instanceof InferenceError && cause.cause.busy);
        const currentDrawing = await $$drawingService.get({ id: drawing.id, ownerId: doc.ownerId });
        const blueprint = currentDrawing.blueprints.find((item) => item.pageNumber === data.page);
        advance = !backpressure && (blueprint?.status.type === 'rejected' || task.attempts >= MAX_ATTEMPTS);
        if (advance && !task.retryOcr && blueprint && blueprint.status.type !== 'rejected') {
            lastError = 'Processing failed repeatedly. Retry incomplete pages to resume from saved results.';
            const stage = 'stage' in blueprint.status ? blueprint.status.stage : blueprint.layout ? 'ppm' : 'inference';
            await db.drawing.DrawingModel.updateOne(
                { ...ownership(), 'blueprints.id': blueprint.id },
                { $set: { 'blueprints.$.status': { type: 'failed', stage, error: lastError } } },
            );
        }
    } finally {
        await db.drawing.DrawingModel.updateOne(
            ownership(),
            [
                pageCheckpoint({
                    page: data.page,
                    fields: {
                        status: advance ? 'completed' : 'queued',
                        attempts: backpressure ? Math.max(0, task.attempts - 1) : advance || !failed ? 0 : task.attempts,
                        availableAt: new Date(Date.now() + (signal.aborted ? 0 : backpressure ? 1000 : failed && !advance ? 5000 * task.attempts : 0)),
                        lease: null,
                        leaseUntil: null,
                        startedAt: null,
                        lastError,
                    },
                }),
                summarizeJob,
            ],
            { updatePipeline: true },
        );
    }
}

export const $$processingService = { enqueueDrawing, recoverExpiredDrawingJob, processDrawingStage } as const;
