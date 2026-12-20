import '../shared/config';

import { db } from '../db';
import { connection } from '../db/connection';
import { Env } from '../shared/env';
import { startDrawingWorker } from '../workers/drawing.worker';
import { app } from './hono';

await Promise.all([db.user.UserModel.init(), db.drawing.DrawingModel.init()]);
const worker = await startDrawingWorker();
const server = Bun.serve({ hostname: Env.API_HOST, port: Env.PORT, idleTimeout: 255, fetch: app.fetch });
console.log(`API listening on port ${server.port}`);

async function shutdown() {
    await worker.stop();
    await server.stop();
    await connection.close();
    process.exit(0);
}
process.once('SIGINT', () => {
    void shutdown();
});
process.once('SIGTERM', () => {
    void shutdown();
});
