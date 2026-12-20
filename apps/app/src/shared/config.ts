import { apiOrigins } from '@repo/config/public';

import { Env } from './env';

const profile = import.meta.env.PROD ? 'production' : import.meta.env.MODE === 'remote' ? 'remote' : 'local';

export const config = {
    API_URL: apiOrigins[profile],
    TLDRAW_LICENSE_KEY: Env.VITE_TLDRAW_LICENSE_KEY,
} as const;
