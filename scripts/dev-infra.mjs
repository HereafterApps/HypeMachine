// Copyright (c) 2026 Raahil Kulshreshtha
//
// Cross-platform local dev infrastructure (Windows, macOS, Linux) without
// Docker: a private PostgreSQL cluster under .dev-infra/ using whatever
// PostgreSQL binaries are installed, plus Redis when a server binary exists.
// Redis is optional: with QUEUE_DRIVER=inline the API runs its job queue
// in-process and needs no Redis at all.
//
// Usage: node scripts/dev-infra.mjs [start|stop|status]

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INFRA_DIR = join(ROOT, '.dev-infra');
const PGDATA = join(INFRA_DIR, 'pgdata');
const PGPORT = process.env.HYPE_PGPORT ?? '54329';
const REDIS_PORT = process.env.HYPE_REDIS_PORT ?? '63790';
const IS_WINDOWS = process.platform === 'win32';
const EXE = IS_WINDOWS ? '.exe' : '';

/** Newest-version-first list of directories matching `<base>/<version>/bin`. */
function versionedBins(base, suffix = 'bin') {
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .sort((a, b) => parseFloat(b) - parseFloat(a))
    .map((version) => join(base, version, suffix));
}

function onPath(binary) {
  const probe = spawnSync(IS_WINDOWS ? 'where' : 'which', [binary], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  return probe.stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? null;
}

function findPgBin() {
  const candidates = [];
  if (process.env.HYPE_PGBIN) candidates.push(process.env.HYPE_PGBIN);
  const pgCtl = onPath('pg_ctl');
  if (pgCtl) candidates.push(dirname(pgCtl));
  if (IS_WINDOWS) {
    candidates.push(...versionedBins('C:\\Program Files\\PostgreSQL'));
  } else {
    candidates.push(...versionedBins('/usr/lib/postgresql'));
    candidates.push('/opt/homebrew/opt/postgresql/bin', '/usr/local/opt/postgresql/bin');
    for (const cellar of ['/opt/homebrew/opt', '/usr/local/opt']) {
      if (!existsSync(cellar)) continue;
      for (const name of readdirSync(cellar).filter((n) => n.startsWith('postgresql@')).sort().reverse()) {
        candidates.push(join(cellar, name, 'bin'));
      }
    }
  }
  return candidates.find((dir) => existsSync(join(dir, `pg_ctl${EXE}`))) ?? null;
}

function run(binary, args, options = {}) {
  return spawnSync(binary, args, { encoding: 'utf8', ...options });
}

function startPostgres(pgBin) {
  const pg = (name) => join(pgBin, `${name}${EXE}`);
  mkdirSync(INFRA_DIR, { recursive: true });

  if (!existsSync(PGDATA)) {
    const init = run(pg('initdb'), ['-D', PGDATA, '-U', 'hype', '--auth=trust', '-E', 'UTF8', '--no-locale']);
    if (init.status !== 0) throw new Error(`initdb failed:\n${init.stderr || init.stdout}`);
  }

  const status = run(pg('pg_ctl'), ['-D', PGDATA, 'status']);
  if (status.status !== 0) {
    // Unix sockets live in the infra dir; Windows has no socket directory.
    const serverOptions = [`-p ${PGPORT}`, '-c listen_addresses=127.0.0.1'];
    if (!IS_WINDOWS) serverOptions.push(`-k "${INFRA_DIR}"`);
    // stdio must be ignored: the postgres child inherits pipes and would keep
    // this process waiting forever otherwise.
    const start = run(
      pg('pg_ctl'),
      ['-D', PGDATA, '-o', serverOptions.join(' '), '-l', join(INFRA_DIR, 'postgres.log'), '-w', 'start'],
      { stdio: 'ignore' },
    );
    if (start.status !== 0) {
      throw new Error(`pg_ctl start failed - see ${join(INFRA_DIR, 'postgres.log')}`);
    }
  }

  const connection = ['-h', '127.0.0.1', '-p', PGPORT, '-U', 'hype'];
  const exists = run(pg('psql'), [
    ...connection, '-d', 'postgres', '-tAc', "SELECT 1 FROM pg_database WHERE datname='hype_machine'",
  ]);
  if (exists.status !== 0) throw new Error(`psql failed:\n${exists.stderr}`);
  if (!exists.stdout.includes('1')) {
    const created = run(pg('createdb'), [...connection, 'hype_machine']);
    if (created.status !== 0) throw new Error(`createdb failed:\n${created.stderr}`);
  }
  console.log(`Postgres:  postgresql://hype@127.0.0.1:${PGPORT}/hype_machine`);
}

function redisRunning() {
  const cli = onPath('redis-cli') ?? onPath('memurai-cli');
  if (!cli) return false;
  return run(cli, ['-p', REDIS_PORT, 'ping']).stdout?.includes('PONG') ?? false;
}

function startRedis() {
  const server = onPath('redis-server') ?? onPath('memurai');
  if (!server) {
    console.log(
      'Redis:     not installed - fine for local dev: set QUEUE_DRIVER=inline in .env (the default in .env.example).',
    );
    return;
  }
  if (!redisRunning()) {
    const child = spawn(
      server,
      ['--port', REDIS_PORT, '--dir', INFRA_DIR, '--save', '', '--appendonly', 'no'],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
  }
  console.log(`Redis:     redis://127.0.0.1:${REDIS_PORT}  (set QUEUE_DRIVER=bullmq to use it)`);
}

function stop(pgBin) {
  if (pgBin && existsSync(PGDATA)) {
    run(join(pgBin, `pg_ctl${EXE}`), ['-D', PGDATA, 'stop', '-m', 'fast'], { stdio: 'ignore' });
  }
  const cli = onPath('redis-cli') ?? onPath('memurai-cli');
  if (cli) run(cli, ['-p', REDIS_PORT, 'shutdown', 'nosave']);
  console.log('dev infra stopped');
}

function status(pgBin) {
  const pgUp =
    pgBin && existsSync(PGDATA) && run(join(pgBin, `pg_ctl${EXE}`), ['-D', PGDATA, 'status']).status === 0;
  console.log(`Postgres:  ${pgUp ? `running on :${PGPORT}` : 'stopped'}`);
  console.log(`Redis:     ${redisRunning() ? `running on :${REDIS_PORT}` : 'not running (optional)'}`);
}

const command = process.argv[2] ?? 'start';

// Postgres refuses to run as root; the bash script knows how to drop to the
// postgres user inside root-only containers.
if (!IS_WINDOWS && process.getuid?.() === 0) {
  const result = spawnSync('bash', [join(ROOT, 'scripts', 'dev-infra.sh'), command], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

const pgBin = findPgBin();
try {
  if (command === 'start') {
    if (!pgBin) {
      throw new Error(
        'PostgreSQL server binaries not found. Install PostgreSQL 16+ (or set HYPE_PGBIN to its bin directory), or use docker-compose.yml.',
      );
    }
    startPostgres(pgBin);
    startRedis();
  } else if (command === 'stop') {
    stop(pgBin);
  } else if (command === 'status') {
    status(pgBin);
  } else {
    console.error('usage: node scripts/dev-infra.mjs [start|stop|status]');
    process.exit(1);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
