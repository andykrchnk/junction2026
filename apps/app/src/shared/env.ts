import { z } from 'zod';

import { environments } from '@repo/config/public';

export const Env = z
    .object({
        PIRTO_ENV: z.enum(environments),
        VITE_TLDRAW_LICENSE_KEY: z.string().optional(),
    })
    .parse({
        PIRTO_ENV: import.meta.env.PIRTO_ENV ?? (import.meta.env.PROD ? 'prod' : 'local'),
        VITE_TLDRAW_LICENSE_KEY: import.meta.env.VITE_TLDRAW_LICENSE_KEY,
    });
