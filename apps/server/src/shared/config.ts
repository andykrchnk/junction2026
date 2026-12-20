import { origins } from '@repo/config';

import { Env } from './env';

const profile = Env.PIRTO_ENV ?? (Env.NODE_ENV === 'production' ? 'prod' : 'local');

const selected = origins[profile];
if (!selected) throw new Error(`PIRTO_ENV=${profile} has no configured application origins.`);

export const config = {
    ...selected,
    OPENAI_MODEL: 'gpt-6-luna',
    OPENAI_CHAT_MODEL: 'gpt-6-sol',
} as const;
