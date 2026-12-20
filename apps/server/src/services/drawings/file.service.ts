import { fileTypeFromBuffer } from 'file-type';
import { ObjectId } from 'mongodb';
import { PDFDocument } from 'pdf-lib';

import { AttachmentZod, DrawingCoversZod, MAX_PDF_PAGES } from '@repo/types';

import { db } from '../../db';
import { blueprintFiles } from '../../db/blueprint-files';

type OwnedDrawing = { id: string; ownerId: string };
async function upload({ id, ownerId, readFile }: OwnedDrawing & { readFile: () => Promise<File | null> }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).lean();
    if (!doc) return { message: 'Drawing not found.', reason: 'missing' } as const;
    const file = await readFile();
    if (!file) return { message: 'Choose a file between 1 byte and 20 MB.', reason: 'invalid' } as const;
    const existing = db.drawing.DrawingDto(doc).blueprints;
    const bytes = Buffer.from(await file.arrayBuffer());
    const detected = await fileTypeFromBuffer(bytes);
    const mediaType = AttachmentZod.shape.mediaType.safeParse(detected?.mime);
    if (!mediaType.success) return { message: 'Choose a JPEG, PNG or PDF.', reason: 'invalid' } as const;
    let pages = 1;
    if (mediaType.data === 'application/pdf') {
        try {
            pages = (await PDFDocument.load(bytes)).getPageCount();
        } catch {
            return { message: 'Choose a readable, unencrypted PDF.', reason: 'invalid' } as const;
        }
        if (pages < 1 || pages > MAX_PDF_PAGES) return { message: 'PDFs must contain 1–10 pages.', reason: 'invalid' } as const;
    }
    const name = file.name.replace(/[\r\n\x00-\x1f]/g, '').slice(0, 200) || 'Blueprint';
    const upload = blueprintFiles.openUploadStream(name, { metadata: { ownerId, drawingId: id } });
    try {
        await new Promise<void>((resolve, reject) => {
            upload.once('finish', resolve);
            upload.once('error', reject);
            upload.end(bytes);
        });
        const appendedPages = Array.from({ length: pages }, (_, index) => existing.length + index + 1);
        const blueprints = db.drawing
            .createBlueprints({ id: upload.id.toHexString(), name, mediaType: mediaType.data, pages })
            .map((blueprint, index) => ({ ...blueprint, pageNumber: existing.length + index + 1 }));
        // Decide from the current job in the same write as attachment insertion. A worker
        // may finish during upload; never replace an active run or append to a completed one.
        const result = await db.drawing.DrawingModel.updateOne(
            { _id: id, ownerId, blueprints: { $size: existing.length } },
            [
                {
                    $set: {
                        ...(!existing.length ? { title: { $literal: name } } : {}),
                        blueprints: { $concatArrays: ['$blueprints', { $literal: blueprints }] },
                        processingJob: {
                            $cond: [
                                { $in: ['$processingJob.status', ['queued', 'running']] },
                                {
                                    $mergeObjects: [
                                        '$processingJob',
                                        {
                                            pages: { $concatArrays: ['$processingJob.pages', { $literal: appendedPages }] },
                                        },
                                        // Keep legacy runs intact until the worker can safely upgrade them.
                                        {
                                            $cond: [
                                                { $isArray: '$processingJob.tasks' },
                                                {
                                                    tasks: {
                                                        $concatArrays: ['$processingJob.tasks', { $literal: appendedPages.map(db.drawing.createPageProcessingJob) }],
                                                    },
                                                },
                                                {},
                                            ],
                                        },
                                    ],
                                },
                                { $literal: db.drawing.createProcessingJob(appendedPages) },
                            ],
                        },
                    },
                },
            ],
            { updatePipeline: true },
        );
        if (!result.modifiedCount) {
            await blueprintFiles.delete(upload.id);
            return { message: 'Another upload changed this drawing. Retry this file.', reason: 'conflict' } as const;
        }
    } catch (error) {
        const referenced = await db.drawing.DrawingModel.exists({ _id: id, ownerId, 'blueprints.attachment.id': upload.id.toHexString() }).catch(() => true);
        if (!referenced) await blueprintFiles.delete(upload.id).catch(() => {});
        throw error;
    }
    return { ok: true } as const;
}

async function download({ fileId }: { fileId: string }) {
    const chunks: Buffer[] = [];
    for await (const chunk of blueprintFiles.openDownloadStream(new ObjectId(fileId))) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
}

async function attachment({ id, ownerId, page }: OwnedDrawing & { page: number | null }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).lean();
    if (!doc) return { message: 'Drawing not found.', reason: 'missing' } as const;
    if (page === null) return { message: 'Invalid blueprint page.', reason: 'invalid' } as const;
    const attachment = db.drawing.DrawingDto(doc).blueprints.find((item) => item.pageNumber === page)?.attachment;
    if (!attachment) return { message: 'Upload a blueprint first.', reason: 'missing' } as const;
    return { attachment, bytes: await download({ fileId: attachment.id }) };
}

async function prediction({ id, ownerId, page, stage }: OwnedDrawing & { page: number; stage: 'image' | 'geometry' | 'ocr' }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).lean();
    if (!doc) return null;
    const blueprint = db.drawing.DrawingDto(doc).blueprints.find((item) => item.pageNumber === page);
    const file = stage === 'image' ? blueprint?.raster : blueprint?.inference?.[stage];
    return file ? download({ fileId: file.fileId }) : null;
}

async function preview({ id, ownerId, theme }: OwnedDrawing & { theme: 'light' | 'dark' }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).lean();
    if (!doc) return { error: 'Preview not found.' } as const;
    const drawing = db.drawing.DrawingDto(doc);
    const { workspaceThumbnail } = await import('./covers');
    const thumbnail = await workspaceThumbnail({ drawing, ownerId, stored: doc.workspaceThumbnail });
    if (!thumbnail) return { error: 'Preview not available yet.' } as const;
    return { updatedAt: drawing.updatedAt, image: thumbnail[theme] };
}

async function cover({ id, ownerId, theme }: OwnedDrawing & { theme: 'light' | 'dark' }) {
    const doc = await db.drawing.DrawingModel.findOne({ _id: id, ownerId }).select('covers').lean();
    const covers = DrawingCoversZod.nullable().optional().parse(doc?.covers);
    if (!covers) return null;
    return download({ fileId: theme === 'light' ? covers.lightFileId : covers.darkFileId });
}

export const $$fileService = { upload, attachment, prediction, preview, cover } as const;
