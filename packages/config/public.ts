import local from './local.json' with { type: 'json' };

export const apiOrigins = {
    local: `http://${local.host}:${local.api}`,
    remote: `http://localhost:${local.api}`,
    production: 'https://reposerver-production-ee49c8a9.up.railway.app',
} as const;
