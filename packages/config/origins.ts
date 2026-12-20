import local from './local.json' with { type: 'json' };
import { apiOrigins } from '@repo/config/public';

const production = {
    APP_URL: 'https://junction2026.kavostudio.dev',
    API_URL: apiOrigins.production,
    INFERENCE_URL: 'https://inference.junction2026.kavostudio.dev',
} as const;

export const origins = {
    local: {
        APP_URL: `http://${local.host}:${local.app}`,
        API_URL: apiOrigins.local,
        INFERENCE_URL: `http://${local.host}:${local.inference}`,
    },
    remote: {
        APP_URL: `http://localhost:${local.app}`,
        API_URL: apiOrigins.remote,
        INFERENCE_URL: production.INFERENCE_URL,
    },
    production,
} as const;

export { local };
