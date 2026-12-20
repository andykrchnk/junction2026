import { origins } from '@repo/config';

import { Env } from './env';

const profile = Env.NODE_ENV === 'production' ? 'production' : (Env.APP_ENV ?? 'local');

export const config = {
    ...origins[profile],
    OPENAI_MODEL: 'gpt-6-luna',
    OPENAI_CHAT_MODEL: 'gpt-6-sol',
} as const;
