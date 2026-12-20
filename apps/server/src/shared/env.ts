import { z } from 'zod';

import { local } from '@repo/config';
import { environments } from '@repo/config/public';

const EnvZod = z.object({
    OPENAI_API_KEY: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),
    INFERENCE_API_KEY: z.preprocess(
        (value) => (value === '' ? undefined : value),
        z
            .string()
            .min(32)
            .regex(/^[\x20-\x7e]+$/)
            .optional(),
    ),
    INFERENCE_TIMEOUT_MS: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(5000).max(240000).default(240000)),
    DRAWING_PROCESSING_CONCURRENCY: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(1).max(32).default(15)),
    DRAWING_OPENAI_CONCURRENCY: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(1).max(64).default(18)),
    DRAWING_ENTITY_CONCURRENCY: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(1).max(12).default(6)),
    BETTER_AUTH_SECRET: z.string().min(32),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PIRTO_ENV: z.enum(environments).optional(),
    ALLOW_SIGNUP: z
        .enum(['true', 'false'])
        .default('true')
        .transform((value) => value === 'true'),
    API_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(local.api),
    MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
    MONGODB_DB_NAME: z.string().min(1),
});

const parsed = EnvZod.safeParse(process.env);
if (!parsed.success) {
    throw new Error(`Invalid server environment: ${parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')}`);
}
export const Env = parsed.data;
