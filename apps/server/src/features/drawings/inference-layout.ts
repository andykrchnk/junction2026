import { ProcessingGeometryZod, ProcessingPredictionZod, type ProcessingGeometry } from '@repo/types';
import { z } from 'zod';

const { rooms, fixtures, image } = ProcessingPredictionZod.shape;
const model = z.object({ version: z.string().min(1) });
const coordinates = z.literal('original_image_pixels');
const record = z.looseObject({ confidence: rooms.element.shape.confidence, requires_verification: z.boolean().optional() });
const icon = record.extend({ class: fixtures.element.shape.class.exclude(['Shower Cabin']) });
const polygon = z.object({ geometry: ProcessingGeometryZod, shape_id: z.number().int().nonnegative() });

// Keep worker-specific fields (class distributions, WKT and review reasons) in the artifact.
export const GeometryOutputZod = z
    .object({
        prediction: z.looseObject({
            model: model.extend({ name: z.literal('cubicasa-detail') }),
            coordinate_system: coordinates,
            image,
            room_instances: z.array(record.extend({ model_label: rooms.element.shape.class.exclude(['Sauna', 'Balcony']) })),
            icon_detections: z.array(icon),
            review_icon_detections: z.array(icon),
        }),
        rooms: z.array(polygon.nullable()),
        fixtures: z.array(polygon.extend({ room_distances: z.array(z.number().nonnegative().nullable()) }).nullable()),
    })
    .refine(
        ({ prediction, rooms, fixtures }) =>
            rooms.length === prediction.room_instances.length &&
            fixtures.length === prediction.icon_detections.length + prediction.review_icon_detections.length &&
            fixtures.every((fixture) => !fixture || fixture.room_distances.length === rooms.length),
    );

const point = z.tuple([z.number(), z.number()]);
export const OcrOutputZod = z.object({
    prediction: z.looseObject({
        model: model.extend({ name: z.literal('paddleocr') }),
        coordinate_system: coordinates,
        image,
        ocr: z.array(z.object({ text: z.string().max(4096), confidence: rooms.element.shape.confidence, polygon: z.array(point).min(3) })),
    }),
});

type GeometryOutput = z.infer<typeof GeometryOutputZod>;
type OcrOutput = z.infer<typeof OcrOutputZod>;

const structural = new Set(['Background', 'Wall', 'Railing']);
const ROOM_ADJACENCY_PX = 2;

export function resolveGeometry(output: GeometryOutput) {
    const { prediction } = output;
    const seen = new Set<string>();
    const sourceRows: Record<string, number> = {};
    function retain(kind: 'room' | 'fixture', label: string, shape: number, requiresVerification?: boolean) {
        const key = [kind, label, shape].join(':');
        if (seen.has(key)) return false;
        seen.add(key);
        return !requiresVerification;
    }
    const selectedRooms = new Map<number, string>();
    const rooms = prediction.room_instances.flatMap((row, index) => {
        const decoded = output.rooms[index];
        const label = row.model_label;
        if (!decoded || structural.has(label) || !retain('room', label, decoded.shape_id, row.requires_verification)) return [];
        const id = 'room-' + String(selectedRooms.size + 1).padStart(3, '0');
        selectedRooms.set(index, id);
        sourceRows[id] = index;
        return [{ id, class: label, geometry: decoded.geometry, confidence: row.confidence }];
    });
    let count = 0;
    const fixtures = [...prediction.icon_detections, ...prediction.review_icon_detections].flatMap((row, index) => {
        const decoded = output.fixtures[index];
        if (!decoded || row.class === 'No Icon' || !retain('fixture', row.class, decoded.shape_id, row.requires_verification)) return [];
        const id = 'fixture-' + String(++count).padStart(3, '0');
        sourceRows[id] = index;
        const room_ids = decoded.room_distances.flatMap((distance, i) => {
            const room = selectedRooms.get(i);
            return room && distance !== null && distance <= ROOM_ADJACENCY_PX ? [room] : [];
        });
        return [{ id, class: row.class, geometry: decoded.geometry, confidence: row.confidence, room_ids }];
    });
    return { raw: ProcessingPredictionZod.parse({ coordinate_system: 'image_pixels', image: prediction.image, rooms, fixtures }), sourceRows };
}

function covers(geometry: ProcessingGeometry, x: number, y: number) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.some((polygon) => {
        // Even-odd fill handles interior rings. A point on any boundary is covered.
        let inside = false;
        for (const ring of polygon) {
            for (let i = 1; i < ring.length; i++) {
                const [ax, ay] = ring[i - 1];
                const [bx, by] = ring[i];
                const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
                if (cross === 0 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
                const crossesScanline = ay > y !== by > y;
                const toRight = cross < 0 === by > ay;
                if (crossesScanline && toRight) inside = !inside;
            }
        }
        return inside;
    });
}

export function associateTokens(raw: z.infer<typeof ProcessingPredictionZod>, output: OcrOutput) {
    const centers = output.prediction.ocr.map(({ polygon }) => ({
        x: polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
        y: polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
    }));
    return Object.fromEntries(
        [...raw.rooms, ...raw.fixtures].map((target) => [target.id, centers.flatMap(({ x, y }, i) => (covers(target.geometry, x, y) ? [i] : []))]),
    );
}
