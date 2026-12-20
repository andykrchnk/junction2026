import { apiOrigins } from '@repo/config/public';

import { Env } from './env';

const apiUrl = apiOrigins[Env.PIRTO_ENV];
if (!apiUrl) throw new Error(`PIRTO_ENV=${Env.PIRTO_ENV} has no configured API origin.`);

export const config = {
    API_URL: apiUrl,
    TLDRAW_LICENSE_KEY: Env.VITE_TLDRAW_LICENSE_KEY,
} as const;
