import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { MAX_FILE_BYTES, MongoIdZod } from '@repo/types';

import type { AuthRequestContextVariables } from '../../services/better-auth';
import { $$fileService } from '../../services/drawings/file.service';

export const drawingFiles = new Hono<{ Variables: AuthRequestContextVariables & { drawingOwnerId: string } }>();
drawingFiles.use('*', async (c, next) => {
    const user = c.get('user');
    if (!c.get('session') || !user) return c.json({ message: 'Sign in to continue.' }, 401);
    c.set('drawingOwnerId', user.id);
    await next();
});

drawingFiles.use('*', bodyLimit({ maxSize: MAX_FILE_BYTES + 64 * 1024, onError: (c) => c.json({ message: 'File must be 20 MB or smaller.' }, 413) }));
drawingFiles.post('/:id/file', async (c) => {
    const ownerId = c.get('drawingOwnerId');
    const id = MongoIdZod.safeParse(c.req.param('id'));

    if (!id.success) return c.json({ message: 'Drawing not found.' }, 404);
    const result = await $$fileService.upload({
        id: id.data,
        ownerId,
        readFile: async () => {
            const { file } = await c.req.parseBody();
            return file instanceof File && file.size > 0 && file.size <= MAX_FILE_BYTES ? file : null;
        },
    });
    if ('reason' in result) return c.json({ message: result.message }, result.reason === 'missing' ? 404 : result.reason === 'conflict' ? 409 : 400);
    return c.json(result);
});

drawingFiles.get('/:id/file', async (c) => {
    const ownerId = c.get('drawingOwnerId');
    const id = MongoIdZod.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ message: 'Drawing not found.' }, 404);
    const page = z.coerce
        .number()
        .int()
        .positive()
        .safeParse(c.req.query('page') ?? 1);

    const result = await $$fileService.attachment({ id: id.data, ownerId, page: page.data ?? null });
    if ('reason' in result) return c.json({ message: result.message }, result.reason === 'missing' ? 404 : 400);
    const { attachment, bytes } = result;
    c.header('Content-Type', attachment.mediaType);
    c.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(attachment.name)}`);
    c.header('Cache-Control', 'private, no-store');
    return c.body(bytes);
});

// Resolve file IDs from the owned page. Never accept a GridFS ID from the caller.
drawingFiles.get('/:id/predictions/:page/:stage', async (c) => {
    const ownerId = c.get('drawingOwnerId');
    const id = MongoIdZod.safeParse(c.req.param('id'));
    const page = z.coerce.number().int().positive().safeParse(c.req.param('page'));
    const stage = z.enum(['image', 'geometry', 'ocr']).safeParse(c.req.param('stage'));
    if (!id.success || !page.success || !stage.success) return c.json({ message: 'Prediction page not found.' }, 404);

    const bytes = await $$fileService.prediction({ id: id.data, ownerId, page: page.data, stage: stage.data });
    if (!bytes) return c.json({ message: 'Prediction page not found.' }, 404);
    c.header('Content-Type', stage.data === 'image' ? 'image/png' : 'application/json');
    c.header('Cache-Control', 'private, no-store');
    return c.body(bytes);
});

// On-demand visual preview reuses stored rasters; it never invokes inference or writes processing state.
drawingFiles.get('/:id/workspace-preview/:theme', async (c) => {
    const ownerId = c.get('drawingOwnerId');
    const id = MongoIdZod.safeParse(c.req.param('id'));
    const theme = z.enum(['light', 'dark']).safeParse(c.req.param('theme'));
    if (!id.success || !theme.success) return c.json({ message: 'Preview not found.' }, 404);

    const result = await $$fileService.preview({ id: id.data, ownerId, theme: theme.data });
    if ('error' in result) return c.json({ message: result.error }, 404);
    c.header('Content-Type', 'image/webp');
    c.header('Cache-Control', 'private, no-cache');
    const etag = `"workspace-webp-640-v1-${theme.data}-${result.updatedAt}"`;
    c.header('ETag', etag);
    if (c.req.header('If-None-Match') === etag) return c.body(null, 304);
    return c.body(new Uint8Array(Buffer.from(result.image, 'base64')));
});

// Covers are generated during detection; this route only serves stored, owner-scoped images.
drawingFiles.get('/:id/covers/:theme', async (c) => {
    const ownerId = c.get('drawingOwnerId');
    const id = MongoIdZod.safeParse(c.req.param('id'));
    const theme = z.enum(['light', 'dark']).safeParse(c.req.param('theme'));
    if (!id.success || !theme.success) return c.json({ message: 'Drawing cover not found.' }, 404);

    const bytes = await $$fileService.cover({ id: id.data, ownerId, theme: theme.data });
    if (!bytes) return c.json({ message: 'Drawing cover not found.' }, 404);
    c.header('Content-Type', 'image/png');
    c.header('Cache-Control', 'private, no-store');
    return c.body(bytes);
});
