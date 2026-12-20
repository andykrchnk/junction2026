import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { Button } from '@repo/design-system/components/ui/button';
import type { Blueprint } from '@repo/types';
import { authenticatedFetch } from '@/shared/auth';
import { config } from '@/shared/config';

import type { layerObjects } from '../layout';
import { ProgressStep } from '../progress-step';

const OcrZod = z
    .object({
        prediction: z.object({ ocr: z.array(z.object({ text: z.string().max(4096), confidence: z.number().min(0).max(1) })) }),
        tokensByTarget: z.record(z.string(), z.array(z.number().int().nonnegative())),
    })
    .refine(({ prediction, tokensByTarget }) => Object.values(tokensByTarget).every((indices) => indices.every((index) => index < prediction.ocr.length)));

type Sheet = Readonly<{ drawingId: string; blueprint: Blueprint }>;
type LayerObject = ReturnType<typeof layerObjects>[number];

export function OcrEvidence({ drawingId, blueprint, roomId }: Sheet & Readonly<{ roomId?: string }>) {
    const file = blueprint.inference?.ocr;
    const { data, isError, refetch, isFetching } = useQuery({
        queryKey: ['prediction-ocr', drawingId, blueprint.id, file?.fileId],
        enabled: !!file,
        staleTime: Infinity,
        queryFn: async ({ signal }) => {
            const response = await authenticatedFetch(`${config.API_URL}/api/drawings/${drawingId}/predictions/${blueprint.pageNumber}/ocr`, { signal });
            if (!response.ok) throw new Error('Could not load OCR.');
            const payload: unknown = await response.json();
            return OcrZod.parse(payload);
        },
    });
    if (!file) return <span>Unavailable</span>;
    if (isError)
        return (
            <Button size="compact" variant="ghost" disabled={isFetching} onClick={() => void refetch()}>
                Retry loading text
            </Button>
        );
    if (!data) return <span role="status">Loading text…</span>;
    const { prediction, tokensByTarget } = data;
    if (roomId) {
        const text = (tokensByTarget[roomId] ?? []).map((index) => prediction.ocr[index].text).join(' · ');
        return <span className="wrap-anywhere">{text || 'No matching text'}</span>;
    }
    if (!prediction.ocr.length) return <p>No text detected</p>;
    const targets = new Map<number, string[]>();
    for (const [id, indices] of Object.entries(tokensByTarget)) {
        for (const index of indices) targets.set(index, [...(targets.get(index) ?? []), id]);
    }
    return (
        <ul className="max-h-56 divide-y overflow-y-auto">
            {prediction.ocr.map((token, index) => (
                <li key={index} className="flex items-start justify-between gap-2 py-1.5">
                    <span className="min-w-0 wrap-anywhere">
                        {token.text}
                        {targets.has(index) && <span className="text-muted-foreground block">{targets.get(index)?.join(', ')}</span>}
                    </span>
                    <span className="text-muted-foreground tabular-nums">{Math.round(token.confidence * 100)}%</span>
                </li>
            ))}
        </ul>
    );
}

export function PredictionEvidence({ drawingId, blueprint, objects, onSelect }: Sheet & Readonly<{ objects: LayerObject[]; onSelect: (object: LayerObject) => void }>) {
    const { layout, inference } = blueprint;
    const source = layout?.source.prediction;
    const current = new Map(objects.map((object) => [object.property.id, object]));
    const original = source ? [...source.rooms, ...source.fixtures] : [];
    const reviews = new Map(layout?.rooms.map((room) => [room.id, room.lastReview]));
    const processing = blueprint.status.type === 'processing' && blueprint.status.stage === 'inference';
    if (!source && !inference) return null;
    return (
        <>
            {!source && inference && <p className="text-muted-foreground text-xs">CubiCasa · Detections saved</p>}
            {source && (
                <ProgressStep
                    title="CubiCasa"
                    status={undefined}
                    detail={`${source.rooms.length} ${source.rooms.length === 1 ? 'room' : 'rooms'} · ${source.fixtures.length} ${source.fixtures.length === 1 ? 'fixture' : 'fixtures'}`}
                >
                    {!original.length && <p>No detections</p>}
                    <ul className="max-h-56 divide-y overflow-y-auto">
                        {original.map((item) => {
                            const object = current.get(item.id);
                            const review = reviews.get(item.id);
                            return (
                                <li key={item.id}>
                                    <button
                                        type="button"
                                        className="hover:bg-muted flex w-full items-start justify-between gap-2 py-1.5 text-left disabled:cursor-default"
                                        disabled={!object || blueprint.attachment.hiddenFromCanvas}
                                        onClick={() => object && onSelect(object)}
                                    >
                                        <span>
                                            {item.class}
                                            {!object ? ' → Removed' : object.property.label !== item.class ? ' → ' + object.property.label : ''}
                                            <span className="text-muted-foreground block">
                                                {item.id}
                                                {review && ' · ' + (review.action === 'accept' ? 'Accepted ' : 'Rejected ') + review.suggestion}
                                            </span>
                                        </span>
                                        <span className="text-muted-foreground tabular-nums">{Math.round(item.confidence * 100)}%</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </ProgressStep>
            )}
            {inference?.ocr ? (
                <ProgressStep title="PaddleOCR" status={undefined} detail={`${inference.ocr.durationMs} ms`}>
                    <OcrEvidence drawingId={drawingId} blueprint={blueprint} />
                </ProgressStep>
            ) : (
                <p className="text-muted-foreground text-xs">PaddleOCR · {processing ? 'Reading text…' : 'Unavailable'}</p>
            )}
        </>
    );
}
