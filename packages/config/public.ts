import local from './local.json' with { type: 'json' };

export const environments = ['local', 'dev', 'prod'] as const;
export type Environment = (typeof environments)[number];

export const apiOrigins = {
    local: `http://${local.host}:${local.api}`,
    dev: null,
    prod: 'https://reposerver-production-ee49c8a9.up.railway.app',
} as const satisfies Record<Environment, string | null>;
