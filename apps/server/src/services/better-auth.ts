import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';

import type { User } from '@repo/types';

import { database, mongoClient } from '../db/connection';
import { config } from '../shared/config';
import { Env } from '../shared/env';

const auth = betterAuth({
    database: mongodbAdapter(database, { client: mongoClient }),
    baseURL: config.API_URL,
    secret: Env.BETTER_AUTH_SECRET,
    trustedOrigins: [config.APP_URL],
    user: { modelName: 'betterauth-users' },
    account: { modelName: 'betterauth-accounts' },
    session: { modelName: 'betterauth-sessions', cookieCache: { enabled: false } },
    verification: { modelName: 'betterauth-verifications' },
    emailAndPassword: { enabled: true, disableSignUp: !Env.ALLOW_SIGNUP, minPasswordLength: 8, maxPasswordLength: 128, autoSignIn: true },
    rateLimit: { enabled: true, storage: 'database' },
    plugins: [bearer()],
});

export type AuthSession = Awaited<ReturnType<typeof auth.api.getSession>>;
export type AuthRequestContextVariables = {
    authUser: Pick<NonNullable<AuthSession>['user'], 'id' | 'email'> | null;
    session: NonNullable<AuthSession>['session'] | null;
    user: User | null;
};
export const $$betterAuth = {
    handler: auth.handler,
    getSession(request: Request) {
        const headers = new Headers(request.headers);
        if (headers.has('authorization')) headers.delete('cookie');
        return auth.api.getSession({ headers });
    },
    async deleteUser(input: { betterAuthUserId: string }) {
        const context = await auth.$context;
        await context.internalAdapter.deleteUser(input.betterAuthUserId);
    },
};
