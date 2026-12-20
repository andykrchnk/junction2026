import { useUnit } from 'effector-react';
import { useEffect, useState } from 'react';

import { Button } from '@repo/design-system/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@repo/design-system/components/ui/dialog';
import { Check, RefreshCw } from '@repo/design-system/lib/icons-remix';
import { type Blueprint, VerificationModeZod, type VerificationTarget } from '@repo/types';

import { OcrEvidence } from './evidence';
import { createVerificationModel } from './model';

const labels = { off: 'Off', local: 'Local', openai: 'OpenAI' };

const basisLabels = {
    printed_label: 'Printed label',
    visual_context: 'Visual context',
    both: 'Label and visual context',
    insufficient: 'Insufficient evidence',
    mixed: 'Mixed spaces',
};

export function VerificationDialog({ blueprint, target, label, onClose }: Readonly<{ blueprint: Blueprint; target: VerificationTarget; label: string; onClose: () => void }>) {
    const [model] = useState(() => createVerificationModel(target));
    const { settings, error, pending, provider, running, saving, refresh, modeSelected, verify, review, reviewing } = useUnit({
        settings: model.$settings,
        error: model.$error,
        pending: model.$pending,
        provider: model.$provider,
        running: model.$running,
        saving: model.$saving,
        refresh: model.refresh,
        modeSelected: model.modeSelected,
        verify: model.verify,
        review: model.review,
        reviewing: model.$reviewing,
    });
    useEffect(() => {
        refresh();
    }, [refresh]);
    const result = settings?.latest;
    const unavailable = settings && { off: false, local: !settings.localReady, openai: !settings.openaiConfigured };
    const refreshing = pending && !running && !saving && !reviewing;
    const original = blueprint.layout?.source.prediction.rooms.find((room) => room.id === target.roomId);
    const previous = blueprint.layout?.rooms.find((room) => room.id === target.roomId)?.lastReview;
    const suggestion = result?.decision.type === 'suggest' ? result.decision.class : null;
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent size="sm" className="p-5">
                <DialogHeader className="pr-7">
                    <DialogTitle className="wrap-anywhere">{label}</DialogTitle>
                    <DialogDescription className={result ? undefined : 'sr-only'} role="status" title={result?.model}>
                        {!result
                            ? 'Room verification'
                            : result.decision.type === 'confirm'
                              ? 'Confirmed by ' + labels[result.provider]
                              : result.decision.type === 'suggest'
                                ? labels[result.provider] + ' suggests ' + result.decision.class
                                : labels[result.provider] + ' could not classify this room'}
                    </DialogDescription>
                </DialogHeader>
                <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                    <dt className="text-muted-foreground">CubiCasa</dt>
                    <dd>{original ? original.class + ' · ' + Math.round(original.confidence * 100) + '%' : 'Unavailable'}</dd>
                    <dt className="text-muted-foreground">PaddleOCR</dt>
                    <dd className="max-h-20 min-w-0 overflow-y-auto">
                        <OcrEvidence drawingId={target.id} blueprint={blueprint} roomId={target.roomId} />
                    </dd>
                    {previous && (
                        <>
                            <dt className="text-muted-foreground">Last review</dt>
                            <dd>
                                {previous.action === 'accept' ? 'Accepted' : 'Rejected'} {previous.suggestion} · {labels[previous.provider]}
                            </dd>
                        </>
                    )}
                    {result && (
                        <>
                            <dt className="text-muted-foreground">Evidence</dt>
                            <dd>{basisLabels[result.basis]}</dd>
                        </>
                    )}
                </dl>
                {result && suggestion && (
                    <div className="mb-4 flex gap-2">
                        <Button disabled={pending} className="flex-1" onClick={() => review({ runId: result.runId, action: 'accept' })}>
                            Accept {suggestion}
                        </Button>
                        <Button disabled={pending} variant="secondary" onClick={() => review({ runId: result.runId, action: 'reject' })}>
                            Reject
                        </Button>
                    </div>
                )}
                {settings && unavailable && (
                    <fieldset disabled={pending}>
                        <legend className="mb-2 text-xs font-medium">Default provider</legend>
                        <div className="grid grid-cols-3 gap-1">
                            {VerificationModeZod.options.map((mode) => (
                                <Button
                                    key={mode}
                                    size="compact"
                                    leadingIcon={mode === settings.mode ? Check : undefined}
                                    variant={mode === settings.mode ? 'secondary' : 'ghost'}
                                    aria-pressed={mode === settings.mode}
                                    disabled={pending || unavailable[mode]}
                                    title={unavailable[mode] ? 'Unavailable' : undefined}
                                    aria-label={labels[mode] + (unavailable[mode] ? ' unavailable' : '')}
                                    onClick={() => modeSelected(mode)}
                                >
                                    {labels[mode]}
                                </Button>
                            ))}
                        </div>
                        {unavailable[settings.mode] ? (
                            <p role="status" className="text-muted-foreground mt-2 text-xs">
                                {settings.mode === 'local' ? 'Local model unavailable.' : 'OpenAI is not configured.'}
                            </p>
                        ) : (
                            settings.mode === 'openai' && (
                                <p className="text-muted-foreground mt-2 text-xs">Sends room crops, the sheet overview, room type and extracted text to OpenAI.</p>
                            )
                        )}
                    </fieldset>
                )}
                {error && (
                    <p role="alert" className="text-destructive mt-3 text-sm">
                        {error}
                    </p>
                )}
                <div className="mt-5 flex items-center justify-between gap-2">
                    <Button variant="ghost" size="icon" aria-label="Refresh providers" title="Refresh providers" loading={refreshing} disabled={pending} onClick={() => refresh()}>
                        <RefreshCw />
                    </Button>
                    <Button variant={suggestion ? 'ghost' : 'primary'} disabled={!provider} loading={running || saving} onClick={() => verify()}>
                        {saving ? 'Saving' : running ? 'Verifying' : result ? 'Verify again' : 'Verify room'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
