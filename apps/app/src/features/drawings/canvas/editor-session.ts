import { AssetRecordType, createShapeId, type Editor, getSnapshot, parseTldrawJsonFile } from 'tldraw';

import type { CanvasState, Drawing } from '@repo/types';

import type { CanvasPersistence } from './persistence/model';
import type { BlueprintPage } from './prepare-pages';
import { readLocal, ViewZod, writeLocal } from './storage';

function serializeDocument(editor: Editor): string {
    const { document } = getSnapshot(editor.store);
    return JSON.stringify({ tldrawFileFormatVersion: 1, schema: document.schema, records: Object.values(document.store) });
}

function combineSavedPages(editor: Editor): boolean {
    const savedPages = editor.getPages();
    const [first] = savedPages;
    if (!first || savedPages.length === 1) return false;
    editor.run(
        () => {
            let offset = 0;
            for (const page of savedPages) {
                const roots = [...editor.getPageShapeIds(page.id)].flatMap((id) => {
                    const shape = editor.getShape(id);
                    return shape?.parentId === page.id ? [shape] : [];
                });
                let right = 0;
                for (const shape of roots) {
                    right = Math.max(right, editor.getShapePageBounds(shape)?.maxX ?? shape.x);
                    if (page.id !== first.id) editor.reparentShapes([shape], first.id);
                    editor.updateShape({ id: shape.id, type: shape.type, x: shape.x + offset, y: shape.y });
                }
                if (roots.length) offset += Math.max(right, 600) + 80;
                if (page.id !== first.id) editor.deletePage(page.id);
            }
            editor.updatePage({ id: first.id, name: 'Blueprint' });
            editor.setCurrentPage(first.id);
        },
        { ignoreShapeLock: true },
    );
    return true;
}

function addMissingPages(editor: Editor, drawing: Drawing, pages: readonly BlueprintPage[]) {
    let added = false;
    const firstPage = editor.getCurrentPageId();
    editor.updatePage({ id: firstPage, name: 'Blueprint' });
    let offset = Math.max(0, ...editor.getCurrentPageShapes().map((shape) => (editor.getShapePageBounds(shape)?.maxX ?? 0) + 80));
    pages.forEach((page, index) => {
        if (editor.getShape(createShapeId(`blueprint-${index + 1}`))) return;
        added = true;
        const assetId = AssetRecordType.createId(`blueprint-${drawing.blueprints[0]?.attachment.id}-${index + 1}`);
        editor.createAssets([
            {
                id: assetId,
                type: 'image',
                typeName: 'asset',
                props: {
                    name: drawing.title,
                    src: `https://blueprint.invalid/${index + 1}`,
                    w: page.width,
                    h: page.height,
                    mimeType: 'image/png',
                    isAnimated: false,
                },
                meta: { blueprintPage: index + 1 },
            },
        ]);
        editor.createShape({
            id: createShapeId(`blueprint-${index + 1}`),
            type: 'image',
            x: offset,
            y: 0,
            isLocked: true,
            props: { assetId, w: page.width, h: page.height },
        });
        offset += page.width + 80;
    });
    editor.setCurrentPage(firstPage);
    return added;
}

export function startEditorSession(
    editor: Editor,
    {
        drawing,
        pages,
        saved,
        recovery,
        model,
    }: Readonly<{ drawing: Drawing; pages: readonly BlueprintPage[]; saved: CanvasState; recovery: CanvasState | null; model: CanvasPersistence }>,
) {
    const { storageKey } = model;
    const document = recovery?.document && recovery.revision === saved.revision ? recovery.document : saved.document;
    let combinedPages = false;
    if (document) {
        const parsed = parseTldrawJsonFile({ json: document, schema: editor.store.schema });
        if (!parsed.ok) throw new Error('This saved canvas could not be opened. Your saved document has not been changed.');
        editor.store.loadStoreSnapshot(parsed.value.getStoreSnapshot());
        combinedPages = combineSavedPages(editor);
    }
    const addedPages = addMissingPages(editor, drawing, pages);
    const view = ViewZod.safeParse(readLocal(`${storageKey}:view`));
    const page = view.success ? editor.getPages().find((item) => item.id === view.data.page) : null;
    let fitFrame: number | null = null;
    if (view.success && page && !combinedPages && !addedPages) {
        editor.setCurrentPage(page.id);
        editor.setCamera(view.data.camera);
    } else fitFrame = requestAnimationFrame(() => editor.zoomToFit());
    editor.clearHistory();
    editor.updateInstanceState({ isReadonly: true, isGridMode: true });
    editor.setCurrentTool('hand');
    if (!saved.document || document !== saved.document || combinedPages || addedPages) model.changed(serializeDocument(editor));
    const stopDocument = editor.store.listen(
        () => {
            const document = serializeDocument(editor);
            model.changed(document);
        },
        { scope: 'document', source: 'user' },
    );
    let viewTimer: ReturnType<typeof setTimeout> | undefined;
    const saveView = () => writeLocal(`${storageKey}:view`, { page: editor.getCurrentPageId(), camera: editor.getCamera() });
    const stopSession = editor.store.listen(
        () => {
            clearTimeout(viewTimer);
            viewTimer = setTimeout(saveView, 250);
        },
        { scope: 'session' },
    );
    const timer = window.setInterval(() => model.saveRequested(), 5000);
    const warnUnsaved = (event: BeforeUnloadEvent) => {
        if (model.$status.getState().type !== 'saved') event.preventDefault();
    };
    window.addEventListener('beforeunload', warnUnsaved);
    return () => {
        window.clearInterval(timer);
        window.removeEventListener('beforeunload', warnUnsaved);
        model.saveRequested();
        stopDocument();
        stopSession();
        clearTimeout(viewTimer);
        if (fitFrame !== null) cancelAnimationFrame(fitFrame);
        saveView();
    };
}
