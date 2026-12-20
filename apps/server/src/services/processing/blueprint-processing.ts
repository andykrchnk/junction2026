import { TRPCError } from '@trpc/server';
import { BSON, ObjectId } from 'mongodb';

import { blueprintNeedsAnalysis, type Drawing, hasDetailedEntityDescription, type LayoutFixture, type LayoutRoom, type ScanComments } from '@repo/types';

import { db } from '../../db';
import { blueprintFiles } from '../../db/blueprint-files';
import { DeadlineError, withDeadline } from '../../shared/deadline';
import { Env } from '../../shared/env';
import { createDoorPpmComment } from '../calibration/door-ppm-fallback';
import { estimatePpm } from '../calibration/ppm-agent';
import { createPpmComments } from '../calibration/ppm-comments';
import { resolvePpm } from '../calibration/ppm-resolution-agent';
import { enrichEntity, inspectBlueprint, prepareEntityOverview } from './blueprint-agent';
import { blueprintJobFilter, type BlueprintJobLease } from './blueprint-job';

type ProcessBlueprintParams = Readonly<{
    drawing: Drawing;
    ownerId: string;
    signal: AbortSignal;
    lease: string;
    blueprintId?: string;
    job?: BlueprintJobLease;
    review?: 'notes' | 'scale';
}>;

function previousDescription(entity: LayoutRoom | LayoutFixture) {
    if (entity.enrichment.type === 'complete') return entity.enrichment.result;
    return entity.enrichment.type === 'processing' || entity.enrichment.type === 'failed' ? entity.enrichment.previousResult : null;
}

// Reset calibration without replacing user comments that may be written concurrently.
export async function resetBlueprintPpm(params: Readonly<{ drawingId: string; ownerId: string; lease: string; blueprintId: string; job?: BlueprintJobLease }>) {
    const result = await db.drawing.DrawingModel.updateOne(
        {
            _id: params.drawingId,
            ownerId: params.ownerId,
            ...(params.job ? blueprintJobFilter(params.job) : { lease: params.lease, leaseUntil: { $gt: new Date() } }),
            'blueprints.id': params.blueprintId,
        },
        {
            $set: { 'blueprints.$.ppm': null, 'blueprints.$.ppmCandidates': null, 'blueprints.$.status': { type: 'pending', stage: 'ppm' } },
            $pull: { 'blueprints.$.comments': { source: 'ppm' } },
        },
    );
    if (!result.matchedCount) throw new TRPCError({ code: 'CONFLICT', message: 'Calibration reset expired. Retry.' });
}

// One bounded stage per claim; durable jobs resume from persisted checkpoints.
export async function processBlueprint(params: ProcessBlueprintParams) {
    const { drawing, ownerId, signal, lease } = params;
    const blueprint = drawing.blueprints.find((item) => (params.blueprintId ? item.id === params.blueprintId : blueprintNeedsAnalysis(item)));
    if (!blueprint) return;
    if (!blueprint.raster || !blueprint.layout) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Complete inference before blueprint analysis.' });
    const layoutRevision = blueprint.layout.revision;
    const ownership = () => ({
        _id: drawing.id,
        ownerId,
        ...(params.job ? blueprintJobFilter(params.job) : { lease, leaseUntil: { $gt: new Date() } }),
        blueprints: { $elemMatch: { id: blueprint.id, 'layout.revision': layoutRevision } },
    });
    const root = `blueprints.$`;
    const save = async (fields: Record<string, unknown>, comments: ScanComments = [], processingPath?: string) => {
        signal.throwIfAborted();
        // Include concurrent comments and prior entity checkpoints when enforcing the BSON budget.
        const current = await db.drawing.DrawingModel.findOne({ _id: drawing.id, ownerId }).lean();
        if (!current || BSON.calculateObjectSize(current) + BSON.calculateObjectSize({ fields, comments }) > 15 * 1024 * 1024) {
            throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'Blueprint context exceeds this session’s supported size.' });
        }
        signal.throwIfAborted();
        const owned = ownership();
        const result = await db.drawing.DrawingModel.updateOne(
            {
                ...owned,
                ...(processingPath ? { blueprints: { $elemMatch: { ...owned.blueprints.$elemMatch, [processingPath]: 'processing' } } } : {}),
                $expr: { $lte: [{ $add: [{ $bsonSize: '$$ROOT' }, BSON.calculateObjectSize({ fields, comments })] }, 15 * 1024 * 1024] },
            },
            {
                $set: Object.fromEntries(Object.entries(fields).map(([path, value]) => [`${root}.${path}`, value])),
                ...(comments.length ? { $push: { [`${root}.comments`]: { $each: comments } } } : {}),
            },
        );
        if (!result.matchedCount) throw new TRPCError({ code: 'CONFLICT', message: 'Blueprint processing expired or its layout changed. Retry.' });
    };
    const stage =
        params.review === 'notes'
            ? 'misc'
            : params.review === 'scale'
              ? 'ppm'
              : blueprint.misc === null
                ? 'misc'
                : [...blueprint.layout.rooms, ...blueprint.layout.fixtures].some((entity) => !hasDetailedEntityDescription(entity))
                  ? 'entities'
                  : 'ppm';
    let activity = blueprint.processingActivity;
    let hasReportedProgress = false;
    const reportProgress = async (step: string) => {
        const now = new Date().toISOString();
        const history =
            hasReportedProgress && activity?.status === 'running'
                ? [...activity.history, { step: activity.step, startedAt: activity.startedAt, finishedAt: now }].slice(-20)
                : (activity?.history ?? []);
        activity = { step, startedAt: now, updatedAt: now, status: 'running', history };
        hasReportedProgress = true;
        await save({ processingActivity: activity });
    };
    const finishProgress = async () => {
        if (!activity) return;
        const now = new Date().toISOString();
        activity = {
            ...activity,
            updatedAt: now,
            status: 'completed',
            history: [...activity.history, { step: activity.step, startedAt: activity.startedAt, finishedAt: now }].slice(-20),
        };
        await save({ processingActivity: activity });
    };
    const startedAt = performance.now();
    let succeeded = false;
    let attemptedEntities = 0;
    let completedEntities = 0;
    try {
        await save({ status: { type: 'processing', stage } });
        await reportProgress(
            stage === 'misc'
                ? 'Reading drawing notes'
                : stage === 'entities'
                  ? 'Describing rooms and fixtures'
                  : blueprint.ppmCandidates === null
                    ? 'Reading scale clues'
                    : 'Resolving scale',
        );
        const chunks: Buffer[] = [];
        for await (const chunk of blueprintFiles.openDownloadStream(new ObjectId(blueprint.raster.fileId))) {
            signal.throwIfAborted();
            chunks.push(Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        if (stage === 'misc') {
            const context = await inspectBlueprint(blueprint, bytes, signal);
            await save({
                misc: context.misc,
                'layout.summary': context.summary,
                'layout.limitations': [...new Set([...blueprint.layout.limitations, ...context.limitations])],
                status: params.review === 'notes' ? { type: 'ready' } : { type: 'pending', stage: 'entities' },
            });
            await finishProgress();
            succeeded = true;
            return;
        }
        if (stage === 'entities') {
            if (blueprint.ppm !== null || blueprint.ppmCandidates !== null) {
                await resetBlueprintPpm({ drawingId: drawing.id, ownerId, lease, blueprintId: blueprint.id, job: params.job });
                await save({ status: { type: 'processing', stage: 'entities' } });
            }
            const rooms = blueprint.layout.rooms.map((entity, index) => ({ kind: 'room' as const, collection: 'rooms', entity, index }));
            const fixtures = blueprint.layout.fixtures.map((entity, index) => ({ kind: 'fixture' as const, collection: 'fixtures', entity, index }));
            // Finish rooms before fixtures, so fixture requests can consume saved room context.
            const pending: { kind: 'room' | 'fixture'; collection: string; entity: LayoutRoom | LayoutFixture; index: number }[] = rooms.some(
                ({ entity }) => !hasDetailedEntityDescription(entity),
            )
                ? rooms
                : fixtures;
            const batch = pending.filter(({ entity }) => !hasDetailedEntityDescription(entity)).slice(0, Env.DRAWING_ENTITY_CONCURRENCY);
            const overview = await prepareEntityOverview(bytes);
            await save(
                Object.fromEntries(
                    batch.map(({ collection, index, entity }) => [
                        `layout.${collection}.${index}.enrichment`,
                        { type: 'processing', startedAt: new Date().toISOString(), previousResult: previousDescription(entity) },
                    ]),
                ),
            );
            const outcomes = await Promise.allSettled(
                batch.map(async ({ kind, collection, entity, index }) => {
                    attemptedEntities += 1;
                    try {
                        const enrichment = await enrichEntity({ blueprint, entity, kind, bytes, overview, signal });
                        await save({ [`layout.${collection}.${index}.enrichment`]: enrichment });
                        completedEntities += 1;
                    } catch (cause) {
                        if (!signal.aborted)
                            // Do not replace a completed checkpoint when its write acknowledgement was lost.
                            await save(
                                {
                                    [`layout.${collection}.${index}.enrichment`]: {
                                        type: 'failed',
                                        error: 'Entity analysis failed. Retry to resume.',
                                        previousResult: previousDescription(entity),
                                    },
                                },
                                [],
                                `layout.${collection}.${index}.enrichment.type`,
                            );
                        throw cause;
                    }
                }),
            );
            const failure = outcomes.find((outcome) => outcome.status === 'rejected');
            if (failure?.status === 'rejected') {
                if (failure.reason instanceof TRPCError) throw failure.reason;
                throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Some entity analyses failed. Completed results are saved; retry to resume.' });
            }
            await save({ status: { type: 'pending', stage: 'entities' } });
            await finishProgress();
            succeeded = true;
            return;
        }
        const pages = [{ page: blueprint.pageNumber, width: blueprint.raster.width, height: blueprint.raster.height, bytes }];
        if (blueprint.ppmCandidates === null) {
            const candidates = await withDeadline({
                signal,
                timeoutMs: 90_000,
                label: 'Reading scale clues',
                run: (stepSignal) => estimatePpm({ pages, blueprint, signal: stepSignal }),
            });
            await save({ ppmCandidates: candidates, status: { type: 'pending', stage: 'ppm' } }, createPpmComments({ candidates, createdAt: new Date().toISOString() }));
            await finishProgress();
            succeeded = true;
            return;
        }
        if (blueprint.ppm === null) {
            const ppm = await resolvePpm({ blueprint, messages: drawing.messages, pages, signal, onProgress: reportProgress });
            await save({ ppm, status: { type: 'ready' } }, createDoorPpmComment({ ppm, width: blueprint.raster.width, height: blueprint.raster.height }));
        } else {
            await save({ status: { type: 'ready' } });
        }
        await finishProgress();
        succeeded = true;
    } catch (cause) {
        // Even an expired/aborted call must leave a retryable checkpoint, without changing completed entities.
        const error = cause instanceof TRPCError || cause instanceof DeadlineError ? cause.message : 'Blueprint analysis failed or timed out. Retry to resume.';
        const failedActivity = activity ? { ...activity, status: 'failed', updatedAt: new Date().toISOString() } : undefined;
        await db.drawing.DrawingModel.updateOne(
            ownership(),
            // A review preserves the last completed context until its replacement is saved.
            {
                $set: {
                    [`${root}.status`]: params.review ? { type: 'ready' } : { type: 'partial', stage, error },
                    ...(failedActivity ? { [`${root}.processingActivity`]: failedActivity } : {}),
                },
            },
        );
        throw new TRPCError({ code: cause instanceof TRPCError ? cause.code : 'INTERNAL_SERVER_ERROR', message: error, cause });
    } finally {
        console.info('Blueprint analysis stage', {
            stage,
            elapsedMs: Math.round(performance.now() - startedAt),
            outcome: succeeded ? 'completed' : signal.aborted ? 'aborted' : 'failed',
            attemptedEntities,
            completedEntities,
            entityConcurrency: Env.DRAWING_ENTITY_CONCURRENCY,
        });
    }
}
