import { TRPCError } from '@trpc/server';
import type { z } from 'zod';

import type { ReviewDrawingContextZod } from '@repo/types';

import { withDrawingLease } from '../drawings/lease';
import { processBlueprint } from './blueprint-processing';

async function reviewContext({ input, ownerId }: { input: z.infer<typeof ReviewDrawingContextZod>; ownerId: string }) {
    return withDrawingLease({
        id: input.id,
        ownerId,
        operation: async (drawing, signal, lease) => {
            const blueprint = drawing.blueprints.find((item) => item.id === input.blueprintId);
            if (!blueprint || blueprint.status.type !== 'ready')
                throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Finish blueprint analysis before reviewing drawing context.' });
            await processBlueprint({
                drawing: {
                    ...drawing,
                    blueprints: [
                        {
                            ...blueprint,
                            ...(input.section === 'scale' ? { ppm: null } : { misc: null }),
                            status: { type: 'pending', stage: input.section === 'scale' ? 'ppm' : 'misc' },
                        },
                    ],
                },
                ownerId,
                signal,
                lease,
                review: input.section,
            });
            return {};
        },
    });
}

export const $$contextService = { reviewContext } as const;
