import { useUnit } from 'effector-react';
import { useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { Box, createShapeId, type Editor } from 'tldraw';

import type { Drawing } from '@repo/types';

import { layoutPages } from '../layout';
import type { CommentsModel } from './comments-model';
import type { CanvasModel } from './model';

export function useCanvasFocus(activeEditor: Editor | null, drawing: Drawing, model: CanvasModel, commentsModel: CommentsModel) {
    const focus = useUnit(model.$focus);
    const region = useUnit(model.$regionFocus);
    const reducedMotion = useReducedMotion();
    const sheetFocus = useUnit(model.$sheetFocus);
    useEffect(() => {
        if (!activeEditor || !sheetFocus) return;
        const bounds = activeEditor.getShapePageBounds(createShapeId(`blueprint-${sheetFocus.page}`));
        if (bounds) activeEditor.zoomToBounds(bounds.clone().expandBy(48), { animation: { duration: reducedMotion ? 0 : 350 } });
    }, [activeEditor, sheetFocus, reducedMotion]);
    useEffect(() => {
        if (!activeEditor || !region) return;
        const shape = activeEditor.getShape(createShapeId(`blueprint-${region.page}`));
        if (!shape || shape.type !== 'image') return;
        const transform = activeEditor.getShapePageTransform(shape);
        const { left, top, right, bottom } = region.bounds ?? { left: 0, top: 0, right: 1, bottom: 1 };
        const points = [
            [left, top],
            [right, top],
            [right, bottom],
            [left, bottom],
        ].map(([x, y]) => transform.applyToPoint({ x: x * shape.props.w, y: y * shape.props.h }));
        activeEditor.zoomToBounds(Box.FromPoints(points).expandBy(32), { targetZoom: 2, animation: { duration: reducedMotion ? 0 : 350 } });
    }, [activeEditor, region, reducedMotion]);
    useEffect(() => {
        if (!activeEditor || !focus) return;
        const page = layoutPages(drawing.blueprints).find((page) => page.page === focus.object.page);
        const property = page?.detectedProperties[focus.object.index];
        const shape = activeEditor.getShape(createShapeId(`blueprint-${focus.object.page}`));
        if (!page || !property || !shape || shape.type !== 'image') return;
        const geometry = property.geometry;
        const coordinates = geometry.type === 'Point' ? [geometry.coordinates] : geometry.type === 'Polygon' ? geometry.coordinates.flat() : geometry.coordinates.flat(2);
        const transform = activeEditor.getShapePageTransform(shape);
        const points = coordinates.map(([x, y]) => transform.applyToPoint({ x: (x * shape.props.w) / page.width, y: (y * shape.props.h) / page.height }));
        if (points.length) activeEditor.zoomToBounds(Box.FromPoints(points).expandBy(32), { targetZoom: 2, animation: { duration: reducedMotion ? 0 : 350 } });
    }, [activeEditor, focus, drawing.blueprints, reducedMotion]);
    const annotationFocus = useUnit(commentsModel.$annotationFocus);
    const lastAnnotationFocus = useRef<typeof annotationFocus>(null);
    useEffect(() => {
        if (!activeEditor || !annotationFocus || lastAnnotationFocus.current === annotationFocus) return;
        const context = annotationFocus.context;
        const blueprint = drawing.blueprints.find((item) => item.pageNumber === context.sheet);
        // A hidden sheet must stay hidden; consume the request without moving to an invisible target.
        if (blueprint?.attachment.hiddenFromCanvas) {
            lastAnnotationFocus.current = annotationFocus;
            return;
        }
        const page = layoutPages(drawing.blueprints).find((page) => page.page === context.sheet);
        const shape = activeEditor.getShape(createShapeId(`blueprint-${context.sheet}`));
        if (!page || !shape || shape.type !== 'image') return;
        lastAnnotationFocus.current = annotationFocus;
        const index = context.entityId ? page.detectedProperties.findIndex((property) => property.id === context.entityId) : (context.element ?? 0) - 1;
        if (index >= 0 && page.detectedProperties[index]) {
            model.visibilityChanged({ type: page.detectedProperties[index].type, visible: true });
            model.objectVisibilityChanged({ object: { page: context.sheet, index }, visible: true });
            model.selected({ page: context.sheet, index });
            model.focusRequested({ page: context.sheet, index });
            return;
        }
        const [left, top, right, bottom] = context.boundsPx;
        if (left === undefined || top === undefined || right === undefined || bottom === undefined) return;
        const transform = activeEditor.getShapePageTransform(shape);
        if (!transform) return;
        const point = transform.applyToPoint({
            x: ((left + right) / 2 / context.rasterWidth) * shape.props.w,
            y: ((top + bottom) / 2 / context.rasterHeight) * shape.props.h,
        });
        model.selected(null);
        activeEditor.centerOnPoint(point, { animation: { duration: reducedMotion ? 0 : 280 } });
    }, [activeEditor, annotationFocus, drawing.blueprints, model, reducedMotion]);
    return region;
}
