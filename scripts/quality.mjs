import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';

const [mode, ...staged] = process.argv.slice(2);
const write = mode === '--write';
const baseline = JSON.parse(readFileSync(new URL('./quality-baseline.json', import.meta.url), 'utf8'));
const files = write
    ? staged.map((path) => relative(process.cwd(), path))
    : execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(existsSync);
const typescript = files.filter((file) => /^(apps\/(app|server)|packages\/types)\/.*\.tsx?$/.test(file));
const python = files.filter((file) => file.startsWith('apps/inference/') && file.endsWith('.py'));

function run(check, command, args, targets) {
    // An exemption expires on the first edit and never applies to another tool.
    const paths = targets.filter((file) => {
        const expected = baseline[check][file];
        return write || !expected || createHash('sha256').update(readFileSync(file)).digest('hex') !== expected;
    });

    if (!paths.length) return;
    const result = spawnSync(command, [...args, ...paths.map((path) => './' + path)], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
}

if (mode !== '--format') {
    run('eslint', 'eslint', ['--max-warnings=0', '--no-warn-ignored', ...(write ? ['--fix'] : [])], typescript);
    run('ruff', 'uvx', ['ruff@0.17.8', 'check', ...(write ? ['--fix'] : [])], python);
    run('ruffFormat', 'uvx', ['ruff@0.17.8', 'format', ...(write ? [] : ['--check'])], python);
    run('pyright', 'uv', ['run', '--isolated', '--no-project', '--python', '3.11', 'pyright', '--project', 'apps/inference'], python);
}
run('prettier', 'prettier', [write ? '--write' : '--check', '--ignore-unknown'], files);
