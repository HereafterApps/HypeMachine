// Copyright (c) 2026 Raahil Kulshreshtha
//
// Starts the Python pipeline service. Resolves `uv` from PATH and falls back
// to `python -m uv`, because a pip-installed uv is often not on PATH on
// Windows.
//
// Usage: node scripts/pipeline.mjs [--port 8300] [--host 127.0.0.1]

import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The command prefix that runs uv on this machine, or null when missing. */
export function resolveUv() {
  const candidates = [
    ['uv'],
    ['python', '-m', 'uv'],
    ['python3', '-m', 'uv'],
    ['py', '-m', 'uv'],
  ];
  for (const candidate of candidates) {
    const [binary, ...prefix] = candidate;
    const probe = spawnSync(binary, [...prefix, '--version'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

export function pipelineCommand({ port = '8300', host = '127.0.0.1' } = {}) {
  const uv = resolveUv();
  if (!uv) {
    throw new Error('uv not found. Install it with: pip install uv  (https://docs.astral.sh/uv/)');
  }
  const [binary, ...prefix] = uv;
  return {
    binary,
    args: [...prefix, 'run', 'uvicorn', 'hype_pipeline.main:app', '--host', host, '--port', String(port)],
    cwd: join(ROOT, 'apps', 'pipeline'),
  };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const argv = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
  };
  try {
    const { binary, args, cwd } = pipelineCommand({
      port: option('port', process.env.PIPELINE_PORT ?? '8300'),
      host: option('host', '127.0.0.1'),
    });
    const child = spawn(binary, args, { cwd, stdio: 'inherit' });
    child.on('exit', (code) => process.exit(code ?? 0));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
