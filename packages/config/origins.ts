import local from './local.json' with { type: 'json' };
import { apiOrigins, type Environment } from '@repo/config/public';

export const origins = {
    local: {
        APP_URL: `http://${local.host}:${local.app}`,
        API_URL: apiOrigins.local,
        INFERENCE_URL: `http://${local.host}:${local.inference}`,
    },
    dev: null,
    prod: {
        APP_URL: 'https://junction2026.kavostudio.dev',
        API_URL: apiOrigins.prod,
        INFERENCE_URL: 'https://inference.junction2026.kavostudio.dev',
    },
} as const satisfies Record<Environment, { APP_URL: string; API_URL: string; INFERENCE_URL: string } | null>;

export const localMongoUri = `mongodb://${local.host}:27018/?replicaSet=junction&directConnection=true`;
export { local };
