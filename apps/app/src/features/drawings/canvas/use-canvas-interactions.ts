import { useUnit } from 'effector-react';
import { type HTMLAttributes, useEffect, useRef } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { createShapeId, type Editor } from 'tldraw';

import type { Drawing } from '@repo/types';

import { layoutPages } from '../layout';
import type { CommentsModel } from './comments-model';
import type { CanvasModel, ObjectSelection } from './model';
import { useCanvasFocus } from './use-canvas-focus';

type SelectionGesture = {
    pointerId: number;
    x: number;
    y: number;
    moved: boolean;
    object: ObjectSelection | null;
};

export function useCanvasInteractions(activeEditor: Editor | null, drawing: Drawing, model: CanvasModel, commentsModel: CommentsModel) {
    const { commentMode, openCommentId, selectedObject, draftComment } = useUnit({
        commentMode: commentsModel.$mode,
        openCommentId: commentsModel.$openId,
        draftComment: commentsModel.$draft,
        selectedObject: model.$selected,
    });
    const selectionGesture = useRef<SelectionGesture | null>(null);
    const region = useCanvasFocus(activeEditor, drawing, model, commentsModel);
    useHotkeys(
        'c',
        (event) => {
            if (!activeEditor || event.repeat || event.shiftKey) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
            commentsModel.modeChanged(commentMode === 'comment' ? 'default' : 'comment');
            activeEditor.setCurrentTool('hand');
            activeEditor.focus();
            event.stopPropagation();
        },
        { enabled: activeEditor !== null, preventDefault: true, eventListenerOptions: { capture: true } },
        [activeEditor, commentsModel, commentMode],
    );
    useEffect(() => {
        if (!activeEditor) return;
        const toggleComments = (event: KeyboardEvent) => {
            if (event.code !== 'KeyC' || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            commentsModel.visibilityToggled();
        };
        window.addEventListener('keydown', toggleComments, true);
        return () => window.removeEventListener('keydown', toggleComments, true);
    }, [activeEditor, commentsModel]);
    useHotkeys(
        'esc',
        (event) => {
            if (event.repeat || event.defaultPrevented) return;
            const target = event.target instanceof Element ? event.target : null;
            const commentUi = target?.closest('[data-comment-ui]');
            // Portaled menus/dialogs and text editors own Escape before canvas selection.
            if (!commentUi && target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
            if (!commentUi && openCommentId === null && target?.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (openCommentId === null && commentMode === 'default' && document.querySelector('[data-detected-object][data-popup-open]')) return;
            event.preventDefault();
            event.stopPropagation();
            selectionGesture.current = null;
            if (draftComment && (openCommentId === null || openCommentId === draftComment.id)) commentsModel.draftCancelled();
            else if (openCommentId !== null) commentsModel.openChanged(null);
            else if (commentMode !== 'default') commentsModel.modeChanged('default');
            else model.selected(null);
        },
        {
            enabled: activeEditor !== null && (commentMode !== 'default' || openCommentId !== null || selectedObject !== null || region !== null),
            enableOnFormTags: true,
            enableOnContentEditable: true,
            eventListenerOptions: { capture: true },
        },
        [activeEditor, commentsModel, openCommentId, commentMode, model, draftComment, region],
    );
    const handlers = {
        onPointerDownCapture: (event) => {
            selectionGesture.current = null;
            if (!(event.target instanceof Element) || event.target.closest('[data-comment-ui], input, textarea, select, [contenteditable="true"]')) return;
            if (event.button !== 0 || !event.isPrimary || !activeEditor || !event.target.closest('.tl-canvas')) return;
            activeEditor.setCurrentTool('hand');
            activeEditor.focus();
            if (openCommentId !== null) {
                if (draftComment?.id === openCommentId) commentsModel.draftCancelled();
                else commentsModel.modeChanged('default');
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            const element = event.target.closest('[data-detected-object]');
            const pageNumber = Number(element?.getAttribute('data-detected-page'));
            const index = Number(element?.getAttribute('data-detected-index'));
            const property =
                element && Number.isInteger(index) && index >= 0 ? layoutPages(drawing.blueprints).find((page) => page.page === pageNumber)?.detectedProperties[index] : null;
            if (commentMode !== 'comment') {
                const object = property ? { page: pageNumber, index } : null;
                selectionGesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, object };
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (property?.type === 'room' || property?.type === 'icon') {
                commentsModel.placementRequested({
                    application: 'entity',
                    page: pageNumber,
                    roomId: property.type === 'room' ? property.id : null,
                    fixtureId: property.type === 'icon' ? property.id : null,
                });
                return;
            }
            const point = activeEditor.screenToPage({ x: event.clientX, y: event.clientY });
            const hit = drawing.blueprints
                .filter((item) => !item.attachment.hiddenFromCanvas)
                .map((blueprint) => blueprint.pageNumber)
                .flatMap((page) => {
                    const shape = activeEditor.getShape(createShapeId(`blueprint-${page}`));
                    if (!shape || shape.type !== 'image') return [];
                    const local = activeEditor.getPointInShapeSpace(shape, point);
                    const x = local.x / shape.props.w;
                    const y = local.y / shape.props.h;
                    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [{ page, x, y }] : [];
                })
                .at(-1);
            if (hit) commentsModel.placementRequested({ ...hit, application: 'point' });
        },
        onPointerMoveCapture: (event) => {
            const gesture = selectionGesture.current;
            if (gesture?.pointerId === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 5) gesture.moved = true;
        },
        onPointerUpCapture: (event) => {
            const gesture = selectionGesture.current;
            selectionGesture.current = null;
            if (gesture?.pointerId === event.pointerId && !gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= 5 && commentMode !== 'comment') {
                if (event.shiftKey && gesture.object) model.selectionToggled(gesture.object);
                else model.selected(gesture.object);
            }
        },
        onPointerCancelCapture: () => {
            selectionGesture.current = null;
        },
        onKeyDownCapture: (event) => {
            if (!activeEditor || !(event.target instanceof Element)) return;
            if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (!event.target.closest('.tl-container')) return;
            if (event.key === '+' || event.key === '=') activeEditor.zoomIn();
            else if (event.key === '-') activeEditor.zoomOut();
            else if (event.key === '0') activeEditor.zoomToFit();
            else return;
            event.preventDefault();
            event.stopPropagation();
        },
    } satisfies HTMLAttributes<HTMLDivElement>;
    return { commentMode, handlers };
}
