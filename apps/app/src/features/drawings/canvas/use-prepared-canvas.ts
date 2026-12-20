import { useEffect, useState } from 'react';

import type { CanvasState, Drawing } from '@repo/types';

import type { CanvasPersistence } from './persistence/model';
import { type BlueprintPage, preparePages, releasePages } from './prepare-pages';

type Preparation = { type: 'loading' } | { type: 'ready'; pages: BlueprintPage[]; saved: CanvasState; recovery: CanvasState | null } | { type: 'error'; message: string };

export function usePreparedCanvas(drawing: Drawing, persistence: CanvasPersistence): Preparation {
    // The parent keys this session by blueprint IDs. Polling updates must not recreate page URLs.
    const [blueprints] = useState(() => drawing.blueprints);
    const [preparation, setPreparation] = useState<Preparation>({ type: 'loading' });
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let pages: BlueprintPage[] = [];
        async function open() {
            const saved = await persistence.loadFx(signal);
            pages = await preparePages(drawing.id, blueprints, signal);
            if (signal.aborted) {
                releasePages(pages);
                return;
            }
            setPreparation({ type: 'ready', saved, pages, recovery: persistence.readRecovery(saved) });
        }
        void open().catch((error: unknown) => {
            if (!signal.aborted) setPreparation({ type: 'error', message: error instanceof Error ? error.message : 'Could not load canvas.' });
        });
        return () => {
            controller.abort();
            releasePages(pages);
        };
    }, [drawing.id, blueprints, persistence]);
    return preparation;
}
