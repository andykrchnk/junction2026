import { MongoBackend } from '@agendajs/mongo-backend';
import { Agenda } from 'agenda';

import { db } from '../db';
import { database } from '../db/connection';
import { $$processingService } from '../services/processing/processing.service';
import { DRAWING_JOB, JobDataZod, QUEUE_COLLECTION } from '../services/processing/queue';
import { Env } from '../shared/env';

const LEGACY_DRAWING_JOB = 'process-drawing';
const RECONCILE_JOB = 'enqueue-pending-drawings';

export async function startDrawingWorker() {
    const controller = new AbortController();
    const agenda = new Agenda({
        backend: new MongoBackend({ mongo: database, collection: QUEUE_COLLECTION }),
        processEvery: '1 second',
        maxConcurrency: Env.DRAWING_PROCESSING_CONCURRENCY + 1,
        lockLimit: Env.DRAWING_PROCESSING_CONCURRENCY + 1,
    });
    agenda.on('error', () => console.error('Drawing queue encountered an error; pending work remains durable.'));
    agenda.on('fail', () => console.error('Drawing queue job failed; it will retry.'));
    // Old records remain for history, but only page-level jobs run on this worker.
    await database.collection(QUEUE_COLLECTION).updateMany({ name: LEGACY_DRAWING_JOB }, { $set: { disabled: true } });
    agenda.define(LEGACY_DRAWING_JOB, async (job) => {
        job.disable();
        await job.save();
    });
    agenda.define<unknown>(
        DRAWING_JOB,
        async (job) => {
            const data = JobDataZod.parse(job.attrs.data);
            if (!controller.signal.aborted) await $$processingService.processDrawingStage({ data, signal: controller.signal });
            const doc = await db.drawing.DrawingModel.findOne({ _id: data.drawingId, 'processingJob.id': data.runId }).select('processingJob').lean();
            const task = doc ? db.drawing.StoredJobZod.parse(doc.processingJob).tasks?.find((task) => task.page === data.page) : null;
            if (!task || task.status === 'completed') job.disable();
            else job.schedule(task.availableAt);
            await job.save();
        },
        { concurrency: Env.DRAWING_PROCESSING_CONCURRENCY, lockLimit: Env.DRAWING_PROCESSING_CONCURRENCY, lockLifetime: 6 * 60_000, backoff: () => 5000 },
    );
    agenda.define(
        RECONCILE_JOB,
        async (job) => {
            let touchedAt = Date.now();
            const pending = db.drawing.DrawingModel.find({ 'processingJob.status': { $in: ['queued', 'running'] } })
                .select('processingJob')
                .lean()
                .cursor();
            for await (const doc of pending) {
                if (controller.signal.aborted) break;
                if (Date.now() - touchedAt > 15_000) {
                    await job.touch();
                    touchedAt = Date.now();
                }
                await $$processingService.recoverExpiredDrawingJob({ id: doc._id.toHexString() });
                const current = await db.drawing.DrawingModel.findById(doc._id).select('processingJob').lean();
                const progress = current ? db.drawing.StoredJobZod.parse(current.processingJob) : null;
                if (!progress || progress.status === 'completed' || !progress.tasks) continue;
                for (const task of progress.tasks) {
                    if (task.status === 'completed') continue;
                    await agenda
                        .create(DRAWING_JOB, { drawingId: doc._id.toHexString(), runId: progress.id, page: task.page })
                        .unique({ name: DRAWING_JOB, 'data.runId': progress.id, 'data.page': task.page }, { insertOnly: true })
                        .repeatEvery('1 second')
                        .schedule(task.availableAt)
                        .save();
                }
            }
        },
        { concurrency: 1, lockLimit: 1, lockLifetime: 60_000 },
    );
    await database.collection(QUEUE_COLLECTION).createIndex({ name: 1, 'data.runId': 1, 'data.page': 1 }, { unique: true, partialFilterExpression: { name: DRAWING_JOB } });
    await agenda.every('2 seconds', RECONCILE_JOB);
    await agenda.start();
    return {
        stop: async () => {
            controller.abort();
            await agenda.drain({ closeConnection: false });
        },
    };
}
