import 'tldraw/tldraw.css';
import './blueprint-canvas.css';

import { useUnit } from 'effector-react';
import { useTheme } from 'next-themes';
import { useEffect, useId, useMemo, useState } from 'react';
import { createShapeId, createTLStore, type Editor, type TLAssetStore, Tldraw, type TldrawProps, type TLGridProps, type TLShape } from 'tldraw';

import { Button } from '@repo/design-system/components/ui/button';
import { type CanvasState, type Drawing } from '@repo/types';
import { config } from '@/shared/config';

import { type CommentsModel } from './canvas/comments-model';
import { startEditorSession } from './canvas/editor-session';
import { type CanvasModel } from './canvas/model';
import type { BlueprintPage } from './canvas/prepare-pages';
import { useCanvasInteractions } from './canvas/use-canvas-interactions';
import { usePreparedCanvas } from './canvas/use-prepared-canvas';
import { CanvasAgentActions } from './canvas-agent-actions';
import { CanvasEvidenceLayer } from './canvas-evidence-layer';
import { CommentCanvasLayer, CommentsContext } from './comment-layer';
import { DetectionCanvasLayer, DetectionContext } from './detection-layer';
import { AnnotationPicker } from './drawing-annotation';

const blueprintVisibility = (shape: TLShape) => (shape.meta.blueprintHidden === true ? 'hidden' : 'inherit');

const canvasOptions: TldrawProps['options'] = { maxPages: 1, camera: { isLocked: false, wheelBehavior: 'pan', panSpeed: 1, zoomSpeed: 1 } };

function CanvasLayers() {
    return (
        <>
            <DetectionCanvasLayer />
            <CanvasEvidenceLayer />
            <CommentCanvasLayer />
        </>
    );
}

function CanvasBackground() {
    return <div className="tl-background" style={{ backgroundColor: 'var(--background)' }} />;
}

function SquareGrid({ x, y, z, size }: TLGridProps) {
    const id = useId();
    const spacing = size * z * Math.pow(2, Math.ceil(Math.log2(16 / (size * z))));
    return (
        <svg className="tl-grid" aria-hidden="true" width="100%" height="100%">
            <defs>
                <pattern id={id} width={spacing} height={spacing} patternUnits="userSpaceOnUse" x={x * z} y={y * z}>
                    <path d={`M ${spacing} 0 H 0 V ${spacing}`} fill="none" stroke="var(--muted-foreground)" strokeOpacity={0.16} strokeWidth={1} />
                </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${id})`} />
        </svg>
    );
}

function CanvasEditor({
    drawing,
    pages,
    saved,
    recovery,
    model,
    commentsModel,
}: Readonly<{
    drawing: Drawing;
    pages: BlueprintPage[];
    saved: CanvasState;
    recovery: CanvasState | null;
    model: CanvasModel;
    commentsModel: CommentsModel;
}>) {
    const { resolvedTheme } = useTheme();
    const { status, recoveryAvailable } = useUnit({
        status: model.persistence.$status,
        recoveryAvailable: model.persistence.$recoveryAvailable,
    });
    const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!activeEditor) return;
        for (const blueprint of drawing.blueprints) {
            const shape = activeEditor.getShape(createShapeId(`blueprint-${blueprint.pageNumber}`));
            const hidden = Boolean(blueprint.attachment.hiddenFromCanvas);
            if (shape && shape.meta.blueprintHidden !== hidden) activeEditor.store.put([{ ...shape, meta: { ...shape.meta, blueprintHidden: hidden } }]);
        }
    }, [activeEditor, drawing.blueprints]);
    const { commentMode, handlers } = useCanvasInteractions(activeEditor, drawing, model, commentsModel);
    const [recoveryConflict, setRecoveryConflict] = useState(!!recovery?.document && recovery.revision !== saved.revision);
    const [assets] = useState<TLAssetStore>(() => ({
        upload: async () => {
            throw new Error('Add blueprints through the drawing upload.');
        },
        resolve: async (asset) => {
            const page = asset.meta.blueprintPage;
            return typeof page === 'number' ? (pages[page - 1]?.src ?? null) : null;
        },
    }));
    const [store] = useState(() => createTLStore({ assets }));

    useEffect(() => {
        activeEditor?.user.updateUserPreferences({ colorScheme: resolvedTheme === 'dark' ? 'dark' : 'light' });
    }, [resolvedTheme, activeEditor]);

    const mount = (editor: Editor) => {
        try {
            editor.user.updateUserPreferences({ colorScheme: resolvedTheme === 'dark' ? 'dark' : 'light' });
            // Uploaded assets need durable storage. Keep file/URL insertion disabled until that exists.
            editor.registerExternalContentHandler('files', async () => {
                setError('Add documents using the Blueprints menu.');
            });
            editor.registerExternalContentHandler('url', async () => {
                setError('Pasting external assets is not supported in this workspace yet.');
            });
            const stop = startEditorSession(editor, { drawing, pages, saved, recovery, model: model.persistence });
            setActiveEditor(editor);
            return stop;
        } catch (cause) {
            editor.updateInstanceState({ isReadonly: true, isGridMode: true });
            setError(cause instanceof Error ? cause.message : 'Could not open canvas.');
        }
    };

    if (recoveryConflict)
        return (
            <div className="m-auto max-w-md p-6 text-sm">
                <p>A local recovery draft and a newer saved canvas both exist. Your draft has been kept.</p>
                <div className="mt-4 flex gap-3">
                    <Button
                        onClick={() => {
                            const url = URL.createObjectURL(new Blob([recovery?.document ?? ''], { type: 'application/json' }));
                            const link = window.document.createElement('a');
                            link.href = url;
                            link.download = `${drawing.id}-recovery.tldr`;
                            link.click();
                            URL.revokeObjectURL(url);
                        }}
                    >
                        Download recovery
                    </Button>
                    <Button variant="secondary" onClick={() => setRecoveryConflict(false)}>
                        Open saved canvas
                    </Button>
                </div>
            </div>
        );

    return (
        <div className="flex h-full min-h-0 flex-col">
            {!recoveryAvailable && status.type !== 'saved' && (
                <div role="alert" className="bg-card text-destructive border-b px-3 py-2 text-xs">
                    Local recovery storage is unavailable. Keep this page open until the canvas is saved.
                </div>
            )}
            {(error || status.type === 'error') && (
                <div role="alert" className="bg-card text-destructive border-b px-3 py-2 text-xs">
                    {error ?? (status.type === 'error' ? status.message : '')}
                    {status.type === 'error' && !status.conflict && (
                        <Button size="sm" variant="ghost" onClick={() => model.persistence.saveRequested()}>
                            Retry save
                        </Button>
                    )}
                </div>
            )}
            <div className="relative min-h-0 flex-1" aria-label="Blueprint canvas" data-comment-mode={commentMode} tabIndex={-1} {...handlers}>
                <CanvasAgentActions drawing={drawing} editor={activeEditor} model={model} />
                <CommentsContext.Provider
                    value={{
                        drawing: { ...drawing, blueprints: drawing.blueprints.filter((item) => !item.attachment.hiddenFromCanvas) },
                        model: commentsModel,
                    }}
                >
                    <DetectionContext.Provider
                        value={{
                            drawing: { ...drawing, blueprints: drawing.blueprints.filter((item) => !item.attachment.hiddenFromCanvas) },
                            model,
                        }}
                    >
                        <Tldraw
                            getShapeVisibility={blueprintVisibility}
                            store={store}
                            onMount={mount}
                            hideUi
                            initialState="hand"
                            licenseKey={config.TLDRAW_LICENSE_KEY}
                            options={canvasOptions}
                            components={{ OnTheCanvas: CanvasLayers, Grid: SquareGrid, Background: CanvasBackground, ContextMenu: null }}
                        />
                    </DetectionContext.Provider>
                </CommentsContext.Provider>
                {activeEditor && <AnnotationPicker drawing={drawing} canvas={model} model={commentsModel} editor={activeEditor} />}
            </div>
        </div>
    );
}

function SavedBlueprintCanvas({ drawing, model, commentsModel }: Readonly<{ drawing: Drawing; model: CanvasModel; commentsModel: CommentsModel }>) {
    const preparation = usePreparedCanvas(drawing, model.persistence);
    if (preparation.type === 'loading')
        return (
            <p role="status" className="text-muted-foreground m-auto p-6 text-sm">
                Opening blueprint canvas…
            </p>
        );
    if (preparation.type === 'error')
        return (
            <p role="alert" className="text-destructive m-auto p-6 text-sm">
                {preparation.message} Reopen the drawing to retry.
            </p>
        );
    return <CanvasEditor commentsModel={commentsModel} key={drawing.id} drawing={drawing} model={model} {...preparation} />;
}

function EmptyBlueprintCanvas({ locked }: Readonly<{ locked: boolean }>) {
    const options = useMemo<TldrawProps['options']>(() => ({ maxPages: 1, camera: { isLocked: locked, wheelBehavior: 'pan', panSpeed: 1, zoomSpeed: 1 } }), [locked]);
    const { resolvedTheme } = useTheme();
    const [editor, setEditor] = useState<Editor | null>(null);
    useEffect(() => {
        editor?.user.updateUserPreferences({ colorScheme: resolvedTheme === 'dark' ? 'dark' : 'light' });
    }, [editor, resolvedTheme]);
    return (
        <Tldraw
            hideUi
            components={{ Grid: SquareGrid, Background: CanvasBackground }}
            initialState="hand"
            licenseKey={config.TLDRAW_LICENSE_KEY}
            options={options}
            onMount={(instance) => {
                instance.updateInstanceState({ isReadonly: true, isGridMode: true });
                instance.user.updateUserPreferences({ colorScheme: resolvedTheme === 'dark' ? 'dark' : 'light' });
                instance.registerExternalContentHandler('files', async () => {});
                instance.registerExternalContentHandler('url', async () => {});
                setEditor(instance);
            }}
        />
    );
}

export default function BlueprintCanvas(props: Readonly<{ drawing: Drawing; model: CanvasModel; commentsModel: CommentsModel }>) {
    return props.drawing.blueprints.some((blueprint) => !blueprint.attachment.hiddenFromCanvas) ? (
        <SavedBlueprintCanvas key={props.drawing.blueprints.map((item) => item.id).join(',')} {...props} />
    ) : (
        <EmptyBlueprintCanvas locked={!props.drawing.blueprints.length} />
    );
}
