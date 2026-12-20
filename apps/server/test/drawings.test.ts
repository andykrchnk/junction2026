import * as sdk from '@openai/agents';
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { Hono } from 'hono';
import mongoose from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import type { z } from 'zod';

import { localMongoUri } from '@repo/config';
import { BlueprintZod, type Drawing, type DrawingNoteZod, RoomEvidenceZod, RoomUseChoiceZod, type StructuredAnswerZod } from '@repo/types';

import type { TRPCContext } from '../src/shared/trpc';
import type { drawingRouter } from '../src/trpc/routers/drawing.router';

// Opt-in MongoDB integration tests: only use a unique disposable database.
const runMode = process.env.RUN_DRAWING_TESTS;
const enabled = runMode === 'local' || runMode === '1';
if (runMode === 'local') process.env.MONGODB_URI = localMongoUri;
if (enabled && !process.env.MONGODB_URI) throw new Error('MongoDB integration tests require MONGODB_URI. Run pnpm test:integration.');
const suite = enabled ? test : test.skip;
if (enabled) {
    process.env.MONGODB_DB_NAME = `junction_poc_test_${crypto.randomUUID().replaceAll('-', '')}`;
    process.env.OPENAI_API_KEY = 'test-key';
}
const answerOutput = (text: string) =>
    ({
        text,
        references: [],
        status: 'answered',
        clarificationQuestion: null,
        userProvidedInformation: [],
        suggestedPrompts: ['Show the floor areas.', 'Which measurements are missing?'],
        presentation: { version: 1, blocks: [{ type: 'text', text }] },
    }) satisfies z.infer<typeof StructuredAnswerZod>;
let response: unknown = answerOutput('6 + 4 = 10 m² of floor tiling.');
if (!enabled) {
    const connection = mongoose.createConnection();
    mock.module('../src/db/connection', () => ({ connection }));
}
let captured: { input: unknown; instructions: unknown; history: sdk.AgentInputItem[] } | null = null;
const runMock = mock(async (agent: { instructions: unknown }, input: unknown, options: { session?: sdk.Session } = {}) => {
    captured = { input, instructions: agent.instructions, history: options.session ? await options.session.getItems() : [] };
    return { finalOutput: response };
});
mock.module('@openai/agents', () => ({ ...sdk, run: runMock }));
function choice<T extends string>(options: readonly T[], selected: NoInfer<T>) {
    return { type: 'choice', choice: selected, probabilities: Object.fromEntries(options.map((option) => [option, Number(option === selected)])) };
}
const answers = { use: choice(RoomUseChoiceZod.options, 'Kitchen'), basis: choice(RoomEvidenceZod.options, 'printed_label') };
const localDecision = mock(async ({ schema }: { state: string; images: Buffer[]; schema: z.ZodType }) => schema.parse({ model: 'pplx-decider-flash-v1.2', answers }));
const cloudDecision = mock(async () => ({ answers }));
mock.module('../src/services/inference/inference.service', () => ({ $$inferenceService: { localReady: async () => true, decide: localDecision } }));
mock.module('ai', () => ({ experimental_decide: cloudDecision }));

const context: TRPCContext = {
    authUser: { id: 'identity', email: 'poc@example.test' },
    session: { id: 'login', userId: 'identity', token: 'test', createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date(Date.now() + 100000) },
    user: {
        id: '111111111111111111111111',
        betterAuthUserId: 'identity',
        email: 'poc@example.test',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    },
};
const blueprint = BlueprintZod.parse({
    id: 'sheet-1',
    pageNumber: 1,
    attachment: { id: '222222222222222222222222', name: 'synthetic.pdf', mediaType: 'application/pdf', pageNumber: 1 },
    raster: { fileId: '333333333333333333333333', width: 100, height: 100 },
    layout: {
        revision: 'test-revision',
        summary: 'Synthetic plan',
        rooms: [],
        fixtures: [],
        limitations: [],
        source: {
            prediction: { coordinate_system: 'image_pixels', image: { width: 100, height: 100 }, rooms: [], fixtures: [] },
            createdAt: new Date().toISOString(),
            degraded: [],
        },
    },
    misc: [{ title: 'Units', content: 'Areas are printed in square metres.' }],
    ppmCandidates: [],
    ppm: { message: 'No verified calibration.' },
    comments: [],
    status: { type: 'ready' },
});
const drawingFixture = (): Drawing => ({
    id: '111111111111111111111111',
    title: 'Synthetic drawing',
    updatedAt: new Date().toISOString(),
    status: 'ready',
    busy: false,
    error: null,
    blueprints: [blueprint],
    messages: [
        { id: crypto.randomUUID(), question: 'First question', answer: answerOutput('First reply') },
        { id: crypto.randomUUID(), question: 'Total floor tiling?', answer: null },
    ],
});

let caller: ReturnType<(typeof drawingRouter)['createCaller']>;
let files: Hono<{ Variables: TRPCContext }>;
async function createVerificationDrawing() {
    const { verificationFixture } = await import('./verification-fixture');
    return verificationFixture(context);
}

async function createReadyDrawing() {
    const { DrawingModel } = await import('../src/db/drawing.schema');
    const drawing = await caller.create();
    await DrawingModel.updateOne({ _id: drawing.id }, { $set: { blueprints: [blueprint] } });
    return drawing.id;
}

beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= 'synthetic-test-secret-at-least-32-characters';
    process.env.MONGODB_URI ??= 'mongodb://unused:27017';
    process.env.MONGODB_DB_NAME ??= 'unused';
    if (!enabled) return;
    const { drawingRouter } = await import('../src/trpc/routers/drawing.router');
    const { drawingFiles } = await import('../src/app/routes/drawing-files');
    const { DrawingModel } = await import('../src/db/drawing.schema');
    await DrawingModel.init();
    caller = drawingRouter.createCaller(context);
    files = new Hono<{ Variables: TRPCContext }>();
    files.use('*', async (c, next) => {
        c.set('user', context.user);
        c.set('session', context.session);
        await next();
    });
    files.route('/', drawingFiles);
});
afterAll(async () => {
    if (!enabled) return;
    const { connection } = await import('../src/db/connection');
    await connection.dropDatabase();
    await connection.close();
});

test('chat rehydrates history and receives blueprint inventory without image bytes', async () => {
    const { answer } = await import('../src/services/chat/agent');
    response = answerOutput('6 + 4 = 10 m² of floor tiling.');
    expect((await answer(drawingFixture(), AbortSignal.timeout(1000))).text).toBe('6 + 4 = 10 m² of floor tiling.');
    expect(captured?.input).toBe('Total floor tiling?');
    expect(captured?.history).toHaveLength(2);
    expect(JSON.stringify(captured?.history)).toContain('First reply');
    expect(String(captured?.instructions)).toContain('Blueprint inventory:');
    expect(String(captured?.instructions)).toContain(blueprint.id);
    expect(JSON.stringify(captured)).not.toContain('data:');
    expect(JSON.stringify(captured)).not.toContain(blueprint.raster?.fileId);
});

test('blueprint inspection sends the canonical raster and validates context output', async () => {
    const { inspectBlueprint } = await import('../src/services/processing/blueprint-agent');
    const note = { title: 'Units', content: 'Areas are printed in square metres.', category: 'general_notes', originalText: 'Areas in m²', boundingBox: null } satisfies z.infer<
        typeof DrawingNoteZod
    >;
    const contextOutput = { summary: 'Synthetic plan', misc: [note], limitations: [] };
    response = contextOutput;
    const bytes = Buffer.from('synthetic raster bytes');
    expect(await inspectBlueprint(blueprint, bytes, AbortSignal.timeout(1000))).toEqual(contextOutput);
    expect(JSON.stringify(captured?.input)).toContain(`data:image/png;base64,${bytes.toString('base64')}`);
    response = { ...contextOutput, misc: [{ ...note, title: '' }] };
    await expect(inspectBlueprint(blueprint, bytes, AbortSignal.timeout(1000))).rejects.toThrow('title');
    response = { ...contextOutput, misc: blueprint.misc };
    await expect(inspectBlueprint(blueprint, bytes, AbortSignal.timeout(1000))).rejects.toThrow('category');
});

test('chat rejects unknown blueprint and entity references', async () => {
    const { answer } = await import('../src/services/chat/agent');
    response = { ...answerOutput('Answer'), references: [{ blueprintId: 'missing-sheet', entityId: null }] };
    await expect(answer(drawingFixture(), AbortSignal.timeout(1000))).rejects.toThrow('Unknown blueprint reference');
    response = { ...answerOutput('Answer'), references: [{ blueprintId: blueprint.id, entityId: 'missing-entity' }] };
    await expect(answer(drawingFixture(), AbortSignal.timeout(1000))).rejects.toThrow('Invalid answer entity reference');
    response = { ...answerOutput('Answer'), references: [{ blueprintId: blueprint.id, entityId: null }] };
    expect((await answer(drawingFixture(), AbortSignal.timeout(1000))).references).toHaveLength(1);
});

test('chat requires a question only for clarification responses', async () => {
    const { answer } = await import('../src/services/chat/agent');
    response = { ...answerOutput('Need dimensions'), status: 'needs_clarification' };
    await expect(answer(drawingFixture(), AbortSignal.timeout(1000))).rejects.toThrow('Invalid clarification response');
    response = { ...answerOutput('Answer'), clarificationQuestion: 'Which room?' };
    await expect(answer(drawingFixture(), AbortSignal.timeout(1000))).rejects.toThrow('Invalid clarification response');
    response = { ...answerOutput('Need dimensions'), status: 'needs_clarification', clarificationQuestion: 'What is the wall height?' };
    expect((await answer(drawingFixture(), AbortSignal.timeout(1000))).status).toBe('needs_clarification');
});

suite('auth, ownership and analysis gating are enforced on the server', async () => {
    const { drawingRouter } = await import('../src/trpc/routers/drawing.router');
    const anonymous = drawingRouter.createCaller({ authUser: null, session: null, user: null });
    await expect(anonymous.list()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const drawing = await caller.create();
    const drawingId = drawing.id;
    expect(drawing.status).toBe('empty');
    const stranger = drawingRouter.createCaller({ ...context, user: context.user ? { ...context.user, id: '222222222222222222222222' } : null });
    expect(await stranger.list()).toEqual([]);
    await expect(stranger.get({ id: drawingId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(stranger.analyze({ id: drawingId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'Area?' } })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
});
suite('upload validates contents and PDF pages; GridFS preserves the original', async () => {
    const drawingId = (await caller.create()).id;
    const upload = (file: File) => {
        const body = new FormData();
        body.set('file', file);
        return files.request(`/${drawingId}/file`, { method: 'POST', body });
    };
    expect((await upload(new File(['not a PDF'], 'plan.pdf', { type: 'application/pdf' }))).status).toBe(400);
    const tooLong = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tooLong.addPage();
    expect((await upload(new File([new Uint8Array(await tooLong.save())], 'long.pdf'))).status).toBe(400);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Synthetic blueprint');
    const bytes = new Uint8Array(await pdf.save());
    expect((await upload(new File([bytes], 'plan.pdf'))).status).toBe(200);
    const first = await caller.get({ id: drawingId });
    expect(first.processing).toMatchObject({ status: 'queued', total: 1 });
    expect((await caller.analyze({ id: drawingId })).processing).toEqual(first.processing);
    pdf.addPage().drawText('Additional sheet');
    const second = new Uint8Array(await pdf.save());
    expect((await upload(new File([second], 'second.pdf'))).status).toBe(200);
    const downloaded = await files.request(`/${drawingId}/file`);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
    const appended = await files.request(`/${drawingId}/file?page=3`);
    expect(new Uint8Array(await appended.arrayBuffer())).toEqual(second);
    const queued = await caller.get({ id: drawingId });
    expect(queued.status).toBe('analyzing');
    expect(queued.processing).toMatchObject({ status: 'queued', total: 3 });
    expect(queued.blueprints.map((page) => page.pageNumber)).toEqual([1, 2, 3]);
});
suite('calibration requires inference and analysis reuses completed blueprint context', async () => {
    const { DrawingModel, createBlueprints } = await import('../src/db/drawing.schema');
    const drawingId = (await caller.create()).id;
    const pages = createBlueprints({ id: blueprint.attachment.id, name: 'synthetic.pdf', mediaType: 'application/pdf', pages: 1 });
    await DrawingModel.updateOne({ _id: drawingId }, { $set: { blueprints: pages } });
    await expect(caller.analyze({ id: drawingId, retryPpm: true })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await DrawingModel.updateOne({ _id: drawingId }, { $set: { blueprints: [blueprint] } });
    const count = runMock.mock.calls.length;
    const result = await caller.analyze({ id: drawingId });
    expect(result.status).toBe('ready');
    expect(result.blueprints).toEqual([blueprint]);
    expect((await caller.analyze({ id: drawingId })).blueprints).toEqual([blueprint]);
    expect(runMock.mock.calls.length).toBe(count);
});
suite('failed chat is durable, retries are idempotent, SDK history is restored', async () => {
    const drawingId = await createReadyDrawing();
    response = answerOutput('6 + 4 = 10 m² of floor tiling.');
    const message = { id: crypto.randomUUID(), question: 'How much floor tiling?' };
    runMock.mockImplementationOnce(async () => {
        throw new Error('Temporary provider failure');
    });
    await expect(caller.ask({ id: drawingId, message })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    const failed = await caller.get({ id: drawingId });
    expect(failed.messages).toHaveLength(1);
    expect(failed.messages).toMatchObject([{ ...message, answer: null }]);
    expect(failed.messages[0]?.trace?.at(-1)?.type).toBe('run_failed');
    const answered = await caller.ask({ id: drawingId, message });
    expect(answered.messages[0]?.answer?.text).toBe('6 + 4 = 10 m² of floor tiling.');
    const calls = runMock.mock.calls.length;
    expect((await caller.ask({ id: drawingId, message })).messages).toHaveLength(1);
    expect(runMock.mock.calls.length).toBe(calls);
    // A fresh caller rehydrates the same MongoDB conversation after a process boundary.
    const { drawingRouter } = await import('../src/trpc/routers/drawing.router');
    const fresh = drawingRouter.createCaller(context);
    expect((await fresh.get({ id: drawingId })).messages).toEqual(answered.messages);
    response = answerOutput('Wall heights are missing; wall tiling cannot be determined.');
    const next = await fresh.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'And the walls?' } });
    expect(next.messages).toHaveLength(2);
    expect(captured?.history).toHaveLength(2);
});
suite('expired operations recover and active operations reject concurrent requests', async () => {
    const drawingId = await createReadyDrawing();
    const { DrawingModel } = await import('../src/db/drawing.schema');
    await DrawingModel.updateOne({ _id: drawingId }, { $set: { lease: 'interrupted', leaseUntil: new Date(0) } });
    expect((await caller.get({ id: drawingId })).error).toContain('interrupted');
    response = answerOutput('Still 10 m².');
    expect((await caller.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'Total again?' } })).busy).toBe(false);
    await DrawingModel.updateOne({ _id: drawingId }, { $set: { lease: 'another-worker', leaseUntil: new Date(Date.now() + 150000) } });
    await expect(caller.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'Concurrent?' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    await DrawingModel.updateOne({ _id: drawingId }, { $set: { lease: null, leaseUntil: null } });
});
suite('an old operation cannot commit after its lease is replaced', async () => {
    const { DrawingModel } = await import('../src/db/drawing.schema');
    const drawingId = await createReadyDrawing();
    runMock.mockImplementationOnce(async () => {
        await DrawingModel.updateOne({ _id: drawingId }, { $set: { lease: 'new-worker', leaseUntil: new Date(Date.now() + 150000) } });
        return { finalOutput: answerOutput('Stale answer') };
    });
    await expect(caller.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'Stale request' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    const stored = await DrawingModel.findById(drawingId).lean();
    expect(stored?.lease).toBe('new-worker');
    expect((await caller.get({ id: drawingId })).messages[0]?.answer).toBeNull();
});
suite('invalid answer output is rejected before saving an answer', async () => {
    const drawingId = await createReadyDrawing();
    response = { text: 123 };
    await expect(caller.ask({ id: drawingId, message: { id: crypto.randomUUID(), question: 'Something else?' } })).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
    });
    expect((await caller.get({ id: drawingId })).messages.at(-1)?.answer).toBeNull();
});

suite('room verification defaults to off and never falls back to OpenAI', async () => {
    const { caller, target } = await createVerificationDrawing();
    const cloudCalls = cloudDecision.mock.calls.length;
    expect(await caller.verificationSettings(target)).toMatchObject({ mode: 'off', latest: null });
    await expect(caller.verifyRoom({ ...target, provider: 'local' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await caller.setVerificationMode('local');
    await expect(caller.verifyRoom({ ...target, provider: 'openai' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    localDecision.mockRejectedValueOnce(new Error('Local model unavailable'));
    await expect(caller.verifyRoom({ ...target, provider: 'local' })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(cloudDecision.mock.calls).toHaveLength(cloudCalls);
    expect(await caller.verificationSettings(target)).toMatchObject({ mode: 'local', latest: null });
});

suite('accepting a local suggestion updates the current class and preserves source evidence', async () => {
    const { caller, target } = await createVerificationDrawing();
    await caller.setVerificationMode('local');
    const result = await caller.verifyRoom({ ...target, provider: 'local' });
    expect(result).toMatchObject({ provider: 'local', originalClass: 'Bath', decision: { type: 'suggest', class: 'Kitchen' } });
    const evidence = localDecision.mock.calls.at(-1)?.[0];
    expect(evidence?.images).toHaveLength(3);
    expect(evidence?.state).toContain('KITCHEN');
    expect(evidence?.state).not.toContain('OTHER ROOM');
    expect((await caller.get({ id: target.id })).blueprints[0].layout?.rooms[0].class).toBe('Bath');
    await caller.setVerificationMode('openai');
    expect((await caller.verificationSettings(target)).latest).toEqual(result);
    const review = { ...target, runId: result.runId, action: 'accept' } as const;
    await caller.reviewRoom(review);
    const { layout } = (await caller.get({ id: target.id })).blueprints[0];
    expect(layout?.revision).not.toBe(target.revision);
    expect(layout?.source.prediction.rooms[0].class).toBe('Bath');
    expect(layout?.rooms[0]).toMatchObject({ class: 'Kitchen', lastReview: { action: 'accept', provider: 'local', runId: result.runId, suggestion: 'Kitchen' } });
    await expect(caller.reviewRoom({ ...review, action: 'reject' })).rejects.toMatchObject({ code: 'CONFLICT' });
});

suite('rejecting an OpenAI suggestion keeps the class and records the choice across reruns', async () => {
    const { caller, target } = await createVerificationDrawing();
    await caller.setVerificationMode('openai');
    const check = await caller.verifyRoom({ ...target, provider: 'openai' });
    const reviewed = await caller.reviewRoom({ ...target, action: 'reject', runId: check.runId });
    const layout = reviewed.blueprints[0].layout;
    if (!layout) throw new Error('Review removed the layout');
    const next = await caller.verifyRoom({ ...target, revision: layout.revision, provider: 'openai' });
    expect(next.runId).not.toBe(check.runId);
    expect(next.originalClass).toBe('Bath');
    expect((await caller.get({ id: target.id })).blueprints[0].layout?.rooms[0]).toMatchObject({
        class: 'Bath',
        lastReview: { action: 'reject', provider: 'openai', suggestion: 'Kitchen', runId: check.runId },
    });
});

suite('review rejects another owner, a superseded run and a stale layout', async () => {
    const { caller: owner, target } = await createVerificationDrawing();
    await owner.setVerificationMode('local');
    const first = await owner.verifyRoom({ ...target, provider: 'local' });
    const latest = await owner.verifyRoom({ ...target, provider: 'local' });
    const review = { ...target, action: 'accept', runId: latest.runId } as const;
    await expect(caller.reviewRoom(review)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(owner.reviewRoom({ ...review, runId: first.runId })).rejects.toMatchObject({ code: 'CONFLICT' });
    await owner.updateEntityClass({ id: target.id, blueprintId: target.blueprintId, revision: target.revision, entityId: target.roomId, kind: 'room', class: 'Bedroom' });
    await expect(owner.reviewRoom(review)).rejects.toMatchObject({ code: 'CONFLICT' });
    const room = (await owner.get({ id: target.id })).blueprints[0].layout?.rooms[0];
    expect(room?.class).toBe('Bedroom');
    expect(room?.lastReview).toBeUndefined();
});

suite('manual corrections with a stored null review remain readable', async () => {
    const { DrawingModel } = await import('../src/db/drawing.schema');
    const { caller, target } = await createVerificationDrawing();
    await DrawingModel.updateOne({ _id: target.id }, { $set: { 'blueprints.0.layout.rooms.0.lastReview': null } });
    const drawing = await caller.get({ id: target.id });
    expect(drawing.blueprints[0].layout?.rooms[0]).toMatchObject({ class: 'Bath', lastReview: null });
});

suite('confirmations and abstentions cannot be applied as suggestions', async () => {
    const { caller, target } = await createVerificationDrawing();
    await caller.setVerificationMode('openai');
    for (const [use, type] of [
        ['Bath', 'confirm'],
        ['unknown', 'abstain'],
    ] as const) {
        cloudDecision.mockResolvedValueOnce({ answers: { ...answers, use: choice(RoomUseChoiceZod.options, use) } });
        const result = await caller.verifyRoom({ ...target, provider: 'openai' });
        expect(result.decision.type).toBe(type);
        await expect(caller.reviewRoom({ ...target, runId: result.runId, action: 'accept' })).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    expect((await caller.get({ id: target.id })).blueprints[0].layout?.revision).toBe(target.revision);
});
