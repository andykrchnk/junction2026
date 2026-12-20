import { combine, createEffect, createEvent, createStore, sample } from 'effector';
import { readonly } from 'patronum';

import {
    DrawingZod,
    type ReviewRoom,
    RoomVerificationZod,
    type VerificationMode,
    VerificationModeZod,
    type VerificationSettings,
    VerificationSettingsZod,
    type VerificationTarget,
    type VerifyRoom,
} from '@repo/types';
import { queryClient, trpc, trpcClient } from '@/shared/trpc';

export function createVerificationModel(target: VerificationTarget) {
    const refresh = createEvent();
    const modeSelected = createEvent<VerificationMode>();
    const verify = createEvent();
    const review = createEvent<Pick<ReviewRoom, 'runId' | 'action'>>();
    const $settings = createStore<VerificationSettings | null>(null);
    const $error = createStore<string | null>(null);
    const loadFx = createEffect(async () => VerificationSettingsZod.parse(await trpcClient.drawings.verificationSettings.query(target)));
    const saveFx = createEffect(async (mode: VerificationMode) => VerificationModeZod.parse(await trpcClient.drawings.setVerificationMode.mutate(mode)));
    const verifyFx = createEffect(async (provider: VerifyRoom['provider']) => RoomVerificationZod.parse(await trpcClient.drawings.verifyRoom.mutate({ ...target, provider })));
    const reviewFx = createEffect(async (input: ReviewRoom) => {
        const drawing = DrawingZod.parse(await trpcClient.drawings.reviewRoom.mutate(input));
        queryClient.setQueryData(trpc.drawings.get.queryKey({ id: target.id }), drawing);
        await Promise.all([queryClient.invalidateQueries(trpc.drawings.get.queryFilter({ id: target.id })), queryClient.invalidateQueries(trpc.drawings.list.queryFilter())]);
    });
    const $pending = combine(
        loadFx.pending,
        saveFx.pending,
        verifyFx.pending,
        reviewFx.pending,
        (loading, saving, running, reviewing) => loading || saving || running || reviewing,
    );
    const $suggestion = combine($settings, $pending, (settings, pending) => (!pending && settings?.latest?.decision.type === 'suggest' ? settings.latest.runId : null));
    const $provider = combine($settings, $pending, (settings, pending) => {
        if (pending) return null;
        if (settings?.mode === 'local' && settings.localReady) return 'local';
        if (settings?.mode === 'openai' && settings.openaiConfigured) return 'openai';
        return null;
    });
    sample({ clock: refresh, source: $pending, filter: (pending) => !pending, fn: () => undefined, target: loadFx });
    sample({ clock: loadFx.doneData, target: $settings });
    sample({ clock: modeSelected, source: $pending, filter: (pending) => !pending, fn: (_, mode) => mode, target: saveFx });
    sample({ clock: saveFx.doneData, source: $settings, fn: (settings, mode) => settings && { ...settings, mode }, target: $settings });
    sample({ clock: verify, source: $provider, filter: (provider): provider is VerifyRoom['provider'] => provider !== null, target: verifyFx });
    sample({ clock: verifyFx.doneData, source: $settings, fn: (settings, latest) => settings && { ...settings, latest }, target: $settings });
    sample({ clock: review, source: $suggestion, filter: (runId, input) => runId === input.runId, fn: (_, input) => ({ ...target, ...input }), target: reviewFx });
    sample({ clock: [loadFx, saveFx, verifyFx, reviewFx], fn: () => null, target: $error });
    sample({ clock: [loadFx.failData, saveFx.failData, verifyFx.failData, reviewFx.failData], fn: (error) => error.message, target: $error });
    return {
        refresh,
        modeSelected,
        verify,
        review,
        $reviewing: reviewFx.pending,
        $settings: readonly($settings),
        $error: readonly($error),
        $pending: readonly($pending),
        $provider: readonly($provider),
        $running: verifyFx.pending,
        $saving: saveFx.pending,
    };
}
