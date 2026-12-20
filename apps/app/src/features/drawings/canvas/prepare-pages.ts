import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';

import type { Blueprint } from '@repo/types';
import { authenticatedFetch } from '@/shared/auth';
import { config } from '@/shared/config';

export type BlueprintPage = Readonly<{ src: string; width: number; height: number }>;

async function prepareAttachment(id: string, blueprint: Blueprint, pages: BlueprintPage[], signal: AbortSignal) {
    const response = await authenticatedFetch(`${config.API_URL}/api/drawings/${id}/file?page=${blueprint.pageNumber}`, { signal });
    if (!response.ok) throw new Error('Could not load the blueprint. Try opening it again.');
    const blob = await response.blob();
    if (blueprint.attachment.mediaType !== 'application/pdf') {
        const bitmap = await createImageBitmap(blob);
        try {
            signal.throwIfAborted();
            pages.push({ src: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height });
        } finally {
            bitmap.close();
        }
        return;
    }
    const pdf = await import('pdfjs-dist');
    pdf.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    const task = pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });

    try {
        const document = await task.promise;
        for (let number = 1; number <= document.numPages; number++) {
            signal.throwIfAborted();
            const page = await document.getPage(number);
            const canvas = window.document.createElement('canvas');
            try {
                const original = page.getViewport({ scale: 1 });
                const viewport = page.getViewport({ scale: Math.min(2, 2400 / Math.max(original.width, original.height)) });
                canvas.width = Math.ceil(viewport.width);
                canvas.height = Math.ceil(viewport.height);
                await page.render({ canvas, viewport }).promise;
                const image = await new Promise<Blob>((resolve, reject) =>
                    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('Could not render PDF page.'))), 'image/png'),
                );
                signal.throwIfAborted();
                pages.push({ src: URL.createObjectURL(image), width: canvas.width, height: canvas.height });
            } finally {
                canvas.width = 0;
                canvas.height = 0;
                page.cleanup();
            }
        }
    } finally {
        await task.destroy();
    }
}

export function releasePages(pages: readonly BlueprintPage[]) {
    for (const page of pages) URL.revokeObjectURL(page.src);
}

export async function preparePages(id: string, blueprints: readonly Blueprint[], signal: AbortSignal) {
    const pages: BlueprintPage[] = [];
    const prepared = new Set<string>();
    try {
        for (const blueprint of blueprints) {
            if (prepared.has(blueprint.attachment.id)) continue;
            signal.throwIfAborted();
            await prepareAttachment(id, blueprint, pages, signal);
            prepared.add(blueprint.attachment.id);
        }
        return pages;
    } catch (error) {
        releasePages(pages);
        throw error;
    }
}
