import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const children = new Set();
const shutdown = new AbortController();
const inference = 'http://127.0.0.1:8002';
const app = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';

function stop(code) {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    process.exitCode = code;
    // Each native runner owns its workers and forwards termination once.
    for (const child of children) child.kill('SIGTERM');
}

function start(command, args, cwd, env = {}) {
    shutdown.signal.throwIfAborted();
    const child = spawn(command, args, { cwd, detached: true, stdio: 'inherit', env: { ...process.env, ...env } });
    children.add(child);
    child.once('error', (error) => {
        console.error(error.code === 'ENOENT' ? `Missing ${error.path}. Install the development prerequisites and run pnpm install.` : error.message);
        stop(1);
    });
    child.once('exit', (code) => {
        children.delete(child);
        if (!shutdown.signal.aborted) {
            console.error(`${command} ${args.join(' ')} exited unexpectedly.`);
            stop(code || 1);
        }
    });
}

async function waitFor(url, timeout) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        shutdown.signal.throwIfAborted();
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
            await response.body?.cancel();
            if (response.ok) return;
        } catch (error) {
            if (error.cause?.code !== 'ECONNREFUSED' && error.name !== 'TimeoutError') throw error;
        }
        await delay(500);
    }
    throw new Error(`Timed out waiting for ${url}`);
}

async function startDecisions() {
    const directory = '.local/inference/decisions';
    const model = 'official/pplx-decider-flash-v1.2';
    if (!existsSync(directory + '/key') || !existsSync(directory + '/' + model)) return '';
    const probe = createServer().listen(8005, '127.0.0.1');
    try {
        await once(probe, 'listening');
    } catch {
        console.warn('Port 8005 is unavailable. Skipping local verification.');
        return '';
    } finally {
        if (probe.listening) probe.close();
    }
    const key = readFileSync(directory + '/key', 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(key)) {
        console.warn('Invalid local verification key. Skipping local verification.');
        return '';
    }
    const child = spawn('venv/bin/mlx-decision', ['server', '--model', model, '--host', '127.0.0.1', '--port', '8005', '--max-image-mp', '0.25'], {
        cwd: directory,
        stdio: 'inherit',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, HF_HUB_OFFLINE: '1', MLX_DECISION_API_KEY: key },
    });
    children.add(child);
    const unavailable = () => {
        children.delete(child);
        if (!shutdown.signal.aborted) console.warn('Local verification is unavailable. Detection remains enabled.');
    };
    child.once('error', unavailable);
    child.once('exit', unavailable);
    return key;
}

async function run() {
    // Don't mistake another checkout's server for a successful startup.
    for (const port of [3000, 3001, 8002, 8003, 8004]) {
        const probe = createServer().listen(port, '127.0.0.1');
        await once(probe, 'listening');
        probe.close();
    }

    if (process.platform === 'darwin' && spawnSync('docker', ['context', 'show'], { encoding: 'utf8' }).stdout?.trim() === 'desktop-linux') {
        if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
            console.log('Starting Docker Desktop...');
            const desktop = spawn('docker', ['desktop', 'start', '--timeout', '120'], { stdio: 'inherit' });
            const [status] = await once(desktop, 'exit');
            if (status !== 0) throw new Error('Start Docker Desktop and retry pnpm dev.');
        }
    }
    shutdown.signal.throwIfAborted();
    console.log('Starting local MongoDB...');
    const mongo = spawn('docker', ['compose', 'up', '-d', '--wait', 'mongo'], { stdio: 'inherit' });
    const [code] = await once(mongo, 'exit');
    if (code !== 0) throw new Error('Local MongoDB failed to start. Check Docker Compose and port 27018.');

    console.log('Starting local inference. First launch downloads model weights.');
    start('uv', ['run', '--no-project', '--python', '3.11', 'apps/inference/local.py'], '.');
    await waitFor(inference + '/health/ready', 15 * 60_000);
    const { INFERENCE_API_KEY } = parseEnv(readFileSync('.local/inference/local.env', 'utf8'));
    if (!INFERENCE_API_KEY) throw new Error('Missing local inference key.');

    mkdirSync('.local', { recursive: true });
    const secret = '.local/auth-secret';
    if (!existsSync(secret)) writeFileSync(secret, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    start('bun', ['--env-file=../../.env', '--watch', 'src/app/index.ts'], 'apps/server', {
        API_HOST: '127.0.0.1',
        PORT: '3001',
        APP_ORIGIN: app,
        BETTER_AUTH_URL: api,
        BETTER_AUTH_SECRET: readFileSync(secret, 'utf8').trim(),
        ALLOW_SIGNUP: 'true',
        MONGODB_URI: 'mongodb://127.0.0.1:27018/?replicaSet=junction&directConnection=true',
        MONGODB_DB_NAME: 'junction_dev',
        MLX_DECISION_API_KEY: await startDecisions(),
        INFERENCE_BASE_URL: inference,
        INFERENCE_API_KEY,
        DRAWING_PROCESSING_CONCURRENCY: '1',
    });
    await waitFor(api + '/health', 45_000);
    start('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', '3000'], 'apps/app', { VITE_API_URL: api });
    await waitFor(app, 60_000);
    console.log(`\nDashboard ${app}   API ${api}   Inference ${inference}\n`);
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
try {
    await run();
} catch (error) {
    if (!shutdown.signal.aborted) {
        console.error(error.code === 'ENOENT' ? `Missing ${error.path}. Install the development prerequisites and run pnpm install.` : error.message);
        stop(1);
    }
}
