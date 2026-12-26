/**
 * End-to-end demo scenario (product-plan section 26) against live Postgres.
 *
 * Requires Postgres started via `pnpm dev:infra`. Run with:
 * pnpm test:integration
 *
 * The suite uses its own database (the DATABASE_URL database name plus
 * "_test"), created and migrated on first run, so it never touches
 * development data: its scheduler ticks only see its own campaigns, and the
 * fake platform tokens it stores can never reach a real API process.
 *
 * The queue driver comes from the environment (QUEUE_DRIVER); with "inline"
 * no Redis is needed. Platform APIs (X, YouTube, their OAuth endpoints) are
 * replaced by a fake fetch, so the real provider code paths run without
 * network access or credentials.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@hype/db';
import { LocalStorageAdapter } from '@hype/storage';
import { PublishingRegistry } from '@hype/publishing';
import { createContext, type AppContext } from '../src/context.js';
import { buildServer } from '../src/server.js';
import { JobSystem } from '../src/jobs/queue.js';
import { VideoService } from '../src/services/video-service.js';

const API_TOKEN = 'test-token';
const auth = { authorization: `Bearer ${API_TOKEN}` };

let ctx: AppContext;
let app: FastifyInstance;
let jobs: JobSystem;
let storageDir: string;
let pipelineProcess: ChildProcess;
/** True when ffmpeg is installed, so short videos render for real. */
let videoAvailable = false;

const PIPELINE_PORT = 8301;
const PIPELINE_URL = `http://127.0.0.1:${PIPELINE_PORT}`;
const PIPELINE_TOKEN = 'e2e-pipeline-token';

async function startPipeline(): Promise<void> {
  // The launcher resolves `uv` or `python -m uv` (pip installs on Windows are
  // often not on PATH).
  const launcher = (await import(
    new URL('../../../scripts/pipeline.mjs', import.meta.url).href
  )) as {
    pipelineCommand(options: { port: string }): { binary: string; args: string[]; cwd: string };
  };
  const { binary, args, cwd } = launcher.pipelineCommand({ port: `${PIPELINE_PORT}` });
  pipelineProcess = spawn(binary, args, {
    cwd,
    env: { ...process.env, LLM_PROVIDER: 'stub', PIPELINE_TOKEN },
    stdio: 'ignore',
  });
  for (let i = 0; i < 150; i++) {
    try {
      const response = await fetch(`${PIPELINE_URL}/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Pipeline service failed to start for e2e tests.');
}

function stopPipeline(): void {
  if (!pipelineProcess?.pid) return;
  if (process.platform === 'win32') {
    // uv starts uvicorn as a child; only a tree kill frees the port on Windows.
    spawnSync('taskkill', ['/pid', String(pipelineProcess.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    pipelineProcess.kill('SIGTERM');
  }
}

/**
 * Points DATABASE_URL at a dedicated "<name>_test" database, creating and
 * migrating it when needed. Must run before the context (and with it the
 * Prisma client) is created.
 */
async function useTestDatabase(): Promise<void> {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error('DATABASE_URL is not set (copy .env.example to .env).');
  const url = new URL(baseUrl);
  const baseName = url.pathname.replace(/^\//, '');
  if (baseName.endsWith('_test')) return; // already pointed at a test database
  const testName = `${baseName}_test`;
  if (!/^[A-Za-z0-9_]+$/.test(testName)) {
    throw new Error(`Refusing to create a test database with an unusual name: ${testName}`);
  }

  const admin = new PrismaClient({ datasources: { db: { url: baseUrl } } });
  try {
    const existing = await admin.$queryRaw<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname = ${testName}`;
    if (existing.length === 0) {
      // Identifier validated above; CREATE DATABASE cannot take a parameter.
      await admin.$executeRawUnsafe(`CREATE DATABASE "${testName}"`);
    }
  } finally {
    await admin.$disconnect();
  }

  url.pathname = `/${testName}`;
  process.env.DATABASE_URL = url.href;
  const migrate = spawnSync('pnpm', ['--filter', '@hype/db', 'exec', 'prisma', 'migrate', 'deploy'], {
    cwd: fileURLToPath(new URL('../../..', import.meta.url)),
    env: process.env,
    encoding: 'utf8',
    shell: process.platform === 'win32', // pnpm is a .cmd shim on Windows
  });
  if (migrate.status !== 0) {
    throw new Error(`Migrating the test database failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }
}

/** A tiny valid solid-color PNG, used as an uploaded face reference. */
function makePng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(width).fill([r, g, b]).flat())]);
  const pixels = Buffer.concat(Array(height).fill(row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- fake platform APIs ----------

interface FakeCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}
const platformCalls: FakeCall[] = [];
const GRAPH = 'https://graph.facebook.com/v27.0';
const YOUTUBE_SESSION_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=e2e-session-1';
let tweetCounter = 1000;
let tokenCounter = 0;

const fakeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  // Keep text bodies (JSON, form-encoded) for assertions; drop binary uploads.
  const body =
    typeof init?.body === 'string'
      ? init.body
      : init?.body instanceof URLSearchParams
        ? init.body.toString()
        : null;
  platformCalls.push({ url, method, headers, body });
  const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json', ...extra },
    });

  if (url.startsWith('https://api.x.com/2/oauth2/token')) {
    tokenCounter++;
    return json({
      access_token: `x-access-${tokenCounter}`,
      refresh_token: `x-refresh-${tokenCounter}`,
      expires_in: 7200,
      scope: 'tweet.read tweet.write users.read offline.access',
      token_type: 'bearer',
    });
  }
  if (url.startsWith('https://api.x.com/2/users/me')) {
    return json({ data: { id: '4242', username: 'e2e_steve', name: 'E2E Steve' } });
  }
  if (url === 'https://api.x.com/2/tweets' && method === 'POST') {
    tweetCounter++;
    return json({ data: { id: String(tweetCounter), text: 'posted' } }, 201);
  }
  if (url.startsWith('https://api.x.com/2/tweets/')) {
    const id = url.slice('https://api.x.com/2/tweets/'.length).split('?')[0];
    return json({
      data: {
        id,
        public_metrics: {
          impression_count: 1200, like_count: 30, reply_count: 4,
          retweet_count: 5, quote_count: 1, bookmark_count: 2,
        },
      },
    });
  }
  // Resumable upload: POST opens a session, PUT sends the bytes to it. The
  // provider only accepts session URLs on googleapis.com.
  if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos') && method === 'POST') {
    return new Response('', { status: 200, headers: { location: YOUTUBE_SESSION_URL } });
  }
  if (url === YOUTUBE_SESSION_URL && method === 'PUT') {
    return json({ id: 'yt-video-1', snippet: { title: 'uploaded' } });
  }
  if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
    return json({ items: [] });
  }
  if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
    return json({
      items: [{ id: 'yt-video-1', statistics: { viewCount: '900', likeCount: '40', commentCount: '3' } }],
    });
  }
  if (url.includes('api.telegram.org') && url.endsWith('/getChat')) {
    return json({ ok: true, result: { id: -100123, type: 'channel', title: 'E2E News', username: 'e2e_news' } });
  }
  if (url.includes('api.telegram.org') && url.endsWith('/sendMessage')) {
    return json({ ok: true, result: { message_id: 55, chat: { id: -100123, username: 'e2e_news' } } });
  }
  if (url.startsWith(`${GRAPH}/oauth/access_token`)) {
    const long = url.includes('fb_exchange_token');
    return json({ access_token: long ? 'ig-long' : 'ig-short', expires_in: long ? 5183944 : 3600 });
  }
  if (url.startsWith(`${GRAPH}/me/accounts`)) {
    return json({ data: [{ id: 'page-1', name: 'E2E Page', access_token: 'ig-page-token' }] });
  }
  if (url.startsWith(`${GRAPH}/page-1`)) return json({ instagram_business_account: { id: 'ig-1' }, id: 'page-1' });
  if (url === `${GRAPH}/ig-1/media`) {
    return json({ id: 'box-1', uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/box-1' });
  }
  if (url.startsWith('https://rupload.facebook.com/')) return json({ success: true });
  if (url.startsWith(`${GRAPH}/box-1`)) return json({ status_code: 'FINISHED' });
  if (url === `${GRAPH}/ig-1/media_publish`) return json({ id: 'reel-1' });
  if (url.startsWith(`${GRAPH}/reel-1`)) return json({ permalink: 'https://www.instagram.com/reel/abc/' });
  if (url.startsWith(`${GRAPH}/ig-1`)) return json({ username: 'e2e_steve_ig', name: 'E2E Steve' });
  return json({ error: `unexpected fake fetch: ${method} ${url}` }, 500);
};

let personaId: string;
let campaignId: string;
let videoContentId: string;

async function api(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: unknown,
) {
  const response = await app.inject({
    method,
    url,
    headers: auth,
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: response.statusCode, body: response.json() };
}

beforeAll(async () => {
  // Deterministic, free video settings: no TTS, no avatar provider.
  process.env.VOICE_PROVIDER = 'silent';
  process.env.AVATAR_PROVIDER = 'none';
  process.env.VIDEO_FFMPEG_PRESET = 'ultrafast';

  await useTestDatabase();
  await startPipeline();
  storageDir = mkdtempSync(join(tmpdir(), 'hype-e2e-'));
  const storage = new LocalStorageAdapter(storageDir);
  ctx = createContext({
    env: {
      ...((await import('../src/env.js')).loadEnv()),
      API_TOKEN,
      STORAGE_DRIVER: 'local',
      PIPELINE_URL,
      PIPELINE_TOKEN,
      X_CLIENT_ID: 'x-client-id',
      X_CLIENT_SECRET: 'x-client-secret',
      INSTAGRAM_CLIENT_ID: 'ig-client-id',
      INSTAGRAM_CLIENT_SECRET: 'ig-client-secret',
      INSTAGRAM_LOGIN_CONFIG_ID: 'ig-config',
      YOUTUBE_CLIENT_ID: undefined,
      YOUTUBE_CLIENT_SECRET: undefined,
    },
    storage,
    publishing: new PublishingRegistry(storage, { fetchImpl: fakeFetch, instagramPollIntervalMs: 1 }),
    fetchImpl: fakeFetch,
  });
  app = await buildServer(ctx);
  jobs = new JobSystem(ctx);
  videoAvailable = await ctx.video.isAvailable();

  // Clean slate for repeatable runs.
  await removeE2eData();
  await ctx.prisma.user.upsert({
    where: { email: 'owner@hype.local' },
    update: {},
    create: { name: 'Owner', email: 'owner@hype.local', role: 'OWNER' },
  });
  await jobs.reset();
}, 90_000);

/** Deletes everything this suite created, so reruns start from the same state. */
async function removeE2eData(): Promise<void> {
  const personas = await ctx.prisma.persona.findMany({
    where: { slug: { startsWith: 'e2e-' } },
    select: { id: true, campaigns: { select: { id: true } } },
  });
  const personaIds = personas.map((p) => p.id);
  const campaignIds = personas.flatMap((p) => p.campaigns.map((c) => c.id));
  // Publish and video job logs carry only the content id.
  const content = await ctx.prisma.generatedContent.findMany({
    where: { personaId: { in: personaIds } },
    select: { id: true },
  });
  await ctx.prisma.jobLog.deleteMany({
    where: {
      OR: [
        { personaId: { in: personaIds } },
        { campaignId: { in: campaignIds } },
        { contentId: { in: content.map((c) => c.id) } },
      ],
    },
  });
  await ctx.prisma.persona.deleteMany({ where: { id: { in: personaIds } } });
  await ctx.prisma.product.deleteMany({ where: { slug: { startsWith: 'e2e-' } } });
}

afterAll(async () => {
  await jobs.stop();
  await removeE2eData();
  await app.close();
  await ctx.prisma.$disconnect();
  stopPipeline();
});

describe('demo scenario (section 26): persona to campaign to generate to approve to publish to learn', () => {
  it('rejects unauthenticated requests', async () => {
    const response = await app.inject({ method: 'GET', url: '/personas' });
    expect(response.statusCode).toBe(401);
  });

  it('1-2. creates Professor Steve and uploads a face reference', async () => {
    const persona = await api('POST', '/personas', {
      name: 'e2e Professor Steve',
      personaType: 'PROFESSOR',
      description: '80-year-old virtual professor.',
      backstory: 'Retired professor, internet-curious, sharp, funny.',
      worldview: 'Learning should be interactive.',
      speakingStyle: 'short sentences, dry jokes',
      tone: 'warm, blunt, amused',
      humorStyle: 'dry',
      disclosureText: 'Virtual AI-driven professor character.',
      cameraStyle: 'WEBCAM_DESK',
    });
    expect(persona.status).toBe(201);
    personaId = persona.body.id;

    // Real upload: raw body in, stored file out.
    const upload = await app.inject({
      method: 'POST',
      url: '/uploads?filename=steve%20face.png&folder=persona-assets',
      headers: { ...auth, 'content-type': 'image/png' },
      payload: makePng(64, 96, [120, 90, 60]),
    });
    expect(upload.statusCode).toBe(201);
    const uploaded = upload.json();
    expect(uploaded.contentType).toBe('image/png');
    expect(uploaded.key).toMatch(/^uploads\/persona-assets\/.*steve-face\.png$/);

    const asset = await api('POST', `/personas/${personaId}/assets`, {
      type: 'FACE_REFERENCE',
      name: 'steve-face-v1',
      url: uploaded.url,
      isDefault: true,
    });
    expect(asset.status).toBe(201);

    // The stored file is served back to the authenticated panel...
    const served = await app.inject({
      method: 'GET',
      url: `/files?url=${encodeURIComponent(uploaded.url)}`,
      headers: auth,
    });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.rawPayload.subarray(1, 4).toString('ascii')).toBe('PNG');
    // ...and nothing outside storage can be read through it.
    const outside = await api('GET', `/files?url=${encodeURIComponent('file:///C:/Windows/win.ini')}`);
    expect(outside.status).toBe(404);
    const empty = await app.inject({
      method: 'POST',
      url: '/uploads?filename=nothing.png',
      headers: { ...auth, 'content-type': 'image/png' },
    });
    expect(empty.statusCode).toBe(400);

    const memory = await api('POST', `/personas/${personaId}/memory`, {
      type: 'RECURRING_JOKE',
      title: 'Signature line',
      content: `"I'm not even the target audience, and even I get it."`,
      importance: 0.9,
    });
    expect(memory.status).toBe(201);
  });

  it('3-5. creates the GuidedGenius campaign with sources, guardrails, schedules', async () => {
    const campaign = await api('POST', '/campaigns', {
      personaId,
      name: 'e2e GuidedGenius',
      campaignType: 'PRODUCT_HYPE',
      subject: 'GuidedGenius E2E',
      objective: 'Get views and engagement for GuidedGenius.',
      targetAudience: 'parents, students, teachers',
      productName: 'GuidedGenius',
      productDescription: 'AI tutoring app that talks students through problems.',
      productUrl: 'https://guidedgenius.com',
      directnessLevel: 'CASUAL',
      plugFrequency: 'CUSTOM_PERCENTAGE',
      plugPercentage: 60,
      mainMessage: 'Learning should be interactive, adaptive, and less boring.',
      guardrails: {
        allowedTopics: ['education', 'learning', 'edtech'],
        bannedTopics: ['medical claims'],
        allowedClaims: ['GuidedGenius helps make learning interactive.'],
        bannedClaims: ['guaranteed marks improvement', 'replaces all teachers'],
        competitorRules: { allowCompetitorMentions: false, names: ['TutorBot'] },
      },
    });
    expect(campaign.status).toBe(201);
    expect(campaign.body.guardrailConfig.bannedClaims).toContain('guaranteed marks improvement');
    expect(campaign.body.optimizationTarget).toBe('REACH');
    campaignId = campaign.body.id;

    // A source whose file is NOT in storage: the renderer must skip it with a
    // warning instead of fetching an arbitrary URL.
    const source = await api('POST', `/campaigns/${campaignId}/sources`, {
      type: 'APP_VIDEO',
      title: 'App screen recording',
      content: 'Screen recording of a student using GuidedGenius to solve algebra.',
      fileUrl: 'file:///assets/app-demo.mp4',
    });
    expect(source.status).toBe(201);

    // 1 video/day at 19:00 UTC + text post every 12h (section 26 step 5).
    const videoSchedule = await api('POST', `/campaigns/${campaignId}/schedules`, {
      platform: 'YOUTUBE',
      contentType: 'SHORT_VIDEO',
      cadenceType: 'CRON',
      cronExpression: '0 19 * * *',
    });
    expect(videoSchedule.status).toBe(201);
    const textSchedule = await api('POST', `/campaigns/${campaignId}/schedules`, {
      platform: 'X',
      contentType: 'TEXT_POST',
      cadenceType: 'INTERVAL',
      intervalMinutes: 720,
    });
    expect(textSchedule.status).toBe(201);

    // Schedules can be paused and resumed; a bad cron is rejected up front.
    const paused = await api('PATCH', `/campaigns/${campaignId}/schedules/${textSchedule.body.id}`, {
      isActive: false,
    });
    expect(paused.body.isActive).toBe(false);
    const resumed = await api('PATCH', `/campaigns/${campaignId}/schedules/${textSchedule.body.id}`, {
      isActive: true,
    });
    expect(resumed.body.isActive).toBe(true);
    const badCron = await api('PATCH', `/campaigns/${campaignId}/schedules/${videoSchedule.body.id}`, {
      cronExpression: 'not a cron',
    });
    expect(badCron.status).toBe(400);
  });

  it('6-7. "Generate Now" produces a text post and a short video pending approval', async () => {
    const result = await api('POST', '/generation/run', { campaignId });
    expect(result.status).toBe(201);
    expect(result.body).toHaveLength(2);

    const types = result.body.map((r: any) => r.content.contentType).sort();
    expect(types).toEqual(['SHORT_VIDEO', 'TEXT_POST']);
    for (const item of result.body) {
      expect(item.content.status).toBe('PENDING_APPROVAL');
      expect(item.guardrails.passed).toBe(true);
      expect(item.guardrails.checklist.length).toBeGreaterThan(5);
    }

    // The storyboard is captured; with a renderer available the final video
    // is queued (PENDING), otherwise the draft stays a storyboard.
    const video = result.body.find((r: any) => r.content.contentType === 'SHORT_VIDEO');
    videoContentId = video.content.id;
    const detail = await api('GET', `/content/${videoContentId}`);
    expect(detail.body.videoAsset.status).toBe(videoAvailable ? 'PENDING' : 'STORYBOARD');
    expect(detail.body.videoAsset.storyboardJson.brollPlan.length).toBeGreaterThan(0);
    expect(detail.body.approvals[0].status).toBe('PENDING');
  });

  it('7b. renders the final video before it can be approved', async (test) => {
    if (!videoAvailable) return test.skip();

    // The reviewer approves the final cut, not a script still in production.
    const early = await api('POST', `/approvals/${videoContentId}/approve`, {});
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/still rendering/);

    const outcome = await new VideoService(ctx).render(videoContentId);
    expect(outcome.status).toBe('COMPLETE');

    const detail = await api('GET', `/content/${videoContentId}`);
    const asset = detail.body.videoAsset;
    expect(asset.status).toBe('COMPLETE');
    expect(asset.durationSec).toBeGreaterThan(3);
    expect(asset.metadata.providers.renderer).toBeTruthy();
    // The campaign source pointing outside storage was skipped, loudly.
    expect(asset.metadata.warnings.join(' ')).toMatch(/not found in storage/);

    for (const [url, type] of [
      [asset.finalVideoUrl, 'video/mp4'],
      [asset.thumbnailUrl, /^image\//],
      [asset.subtitlesUrl, /subrip/],
    ] as const) {
      const file = await app.inject({
        method: 'GET',
        url: `/files?url=${encodeURIComponent(url)}`,
        headers: auth,
      });
      expect(file.statusCode).toBe(200);
      expect(String(file.headers['content-type'])).toMatch(type);
      expect(file.rawPayload.length).toBeGreaterThan(20);
    }

    // A second render job for the same finished asset is a no-op.
    const again = await new VideoService(ctx).render(videoContentId);
    expect(again.status).toBe('SKIPPED');

    const logs = await api('GET', '/settings/jobs?jobName=GenerateVideoJob');
    expect(logs.body.some((l: any) => l.contentId === videoContentId && l.status === 'SUCCEEDED')).toBe(true);
  }, 180_000);

  it('8-12. approval queue works; approving publishes via manual export', async () => {
    const queue = await api('GET', '/approvals');
    // Scope to this suite's campaign (other suites may add their own later).
    const ours = queue.body.filter((c: any) => c.campaign?.name === 'e2e GuidedGenius');
    expect(ours.length).toBeGreaterThanOrEqual(2);

    const textItem = ours.find((c: any) => c.contentType === 'TEXT_POST');
    const videoItem = ours.find((c: any) => c.contentType === 'SHORT_VIDEO');

    const approved = await api('POST', `/approvals/${textItem.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('PUBLISHED');

    // Double-approval is a conflict, not a crash.
    const again = await api('POST', `/approvals/${textItem.id}/approve`, {});
    expect(again.status).toBe(409);

    // The export bundle is on disk with the post text.
    const published = await api('GET', '/published');
    const post = published.body.find((p: any) => p.generatedContentId === textItem.id);
    expect(post.platform).toBe('MANUAL_EXPORT');
    const exportDir = (id: string) =>
      join(storageDir, 'exports', 'e2e-professor-steve', 'e2e-guidedgenius', id);
    const bundle = await readFile(join(exportDir(textItem.id), 'post.txt'), 'utf8');
    expect(bundle.length).toBeGreaterThan(50);

    // No YouTube account is connected, so the video also exports manually -
    // and the bundle carries the finished video itself.
    const approvedVideo = await api('POST', `/approvals/${videoItem.id}/approve`, {});
    expect(approvedVideo.body.status).toBe('PUBLISHED');
    if (videoAvailable) {
      const exported = await readFile(join(exportDir(videoItem.id), 'video.mp4'));
      expect(exported.length).toBeGreaterThan(1000);
    }
  });

  it('13-15. metrics ingestion produces a learning insight that feeds future generations', async () => {
    const published = await api('GET', '/published');
    // Scope to this suite's campaign.
    const mine = published.body.filter(
      (p: any) => p.generatedContent?.campaign?.name === 'e2e GuidedGenius',
    );
    expect(mine.length).toBeGreaterThanOrEqual(2);

    const [first, second] = mine;
    const m1 = await api('POST', `/published/${first.id}/metrics`, {
      views: 42_300, likes: 2_500, comments: 180, shares: 60, saves: 30, clicks: 400,
    });
    expect(m1.status).toBe(201);
    expect(m1.body.engagementRate).toBeCloseTo(6.55, 1);
    await api('POST', `/published/${second.id}/metrics`, {
      views: 5_000, likes: 100, comments: 10, shares: 2, saves: 1, clicks: 20,
    });

    const insight = await api('POST', `/analytics/insights/${campaignId}`);
    expect(insight.status).toBe(200);
    expect(insight.body.insight.confidence).toBeGreaterThan(0);

    // Section 12.3: the insight became persona memory...
    const memories = await api('GET', `/personas/${personaId}/memory?q=broll`);
    const learning = memories.body.find((m: any) => m.type === 'CAMPAIGN_LEARNING');
    expect(learning).toBeTruthy();

    // ...and section 12.4: the next generation's prompt includes the learning.
    const next = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    expect(next.status).toBe(201);
    expect(next.body.content.generationPrompt).toContain('Recent performance learnings');

    // Campaign analytics rollup.
    const analytics = await api('GET', `/campaigns/${campaignId}/analytics`);
    expect(analytics.body.totals.views).toBe(47_300);
    expect(analytics.body.insights.length).toBeGreaterThanOrEqual(1);
  });

  it('rejection creates a FAILED_HOOK learning memory', async () => {
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    const rejected = await api('POST', `/approvals/${generated.body.content.id}/reject`, {
      reason: 'Too preachy.',
    });
    expect(rejected.body.status).toBe('REJECTED');

    const memories = await api('GET', `/personas/${personaId}/memory`);
    const failedHook = memories.body.find((m: any) => m.type === 'FAILED_HOOK');
    expect(failedHook).toBeTruthy();

    // Memories can be pruned by the operator.
    const removed = await api('DELETE', `/personas/${personaId}/memory/${failedHook.id}`);
    expect(removed.body.deleted).toBe(true);
  });

  it('guardrails re-run on edit and block bad edits from approval', async () => {
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    const contentId = generated.body.content.id;

    // Sneak a banned claim in via edit: guardrails catch it, status NEEDS_EDIT.
    const badEdit = await api('POST', `/approvals/${contentId}/edit`, {
      bodyText: 'GuidedGenius: guaranteed marks improvement for every child!',
    });
    expect(badEdit.body.status).toBe('NEEDS_EDIT');

    const blockedApproval = await api('POST', `/approvals/${contentId}/approve`, {});
    expect(blockedApproval.status).toBe(409);

    // Fix it: approvable again.
    const goodEdit = await api('POST', `/approvals/${contentId}/edit`, {
      bodyText: 'GuidedGenius helps make learning interactive. Worth a look.',
    });
    expect(goodEdit.body.status).toBe('PENDING_APPROVAL');
  });

  it('regenerate quick-actions archive the old draft and produce a new one', async () => {
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    const oldId = generated.body.content.id;

    const regenerated = await api('POST', `/approvals/${oldId}/regenerate`, {
      action: 'MAKE_FUNNIER',
    });
    expect(regenerated.status).toBe(200);
    expect(regenerated.body.content.id).not.toBe(oldId);
    expect(regenerated.body.content.generationPrompt).toContain('funnier');

    const old = await api('GET', `/content/${oldId}`);
    expect(old.body.status).toBe('ARCHIVED');
  });

  it('scheduled approval publishes via the scheduler tick', async () => {
    const scheduledFor = new Date(Date.now() + 1500).toISOString();
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
      scheduledFor,
    });
    const contentId = generated.body.content.id;

    const approved = await api('POST', `/approvals/${contentId}/approve`, {});
    expect(approved.body.status).toBe('SCHEDULED');

    // Start workers, then run a tick after the scheduled time passes.
    await jobs.start({ schedulerEveryMs: 60 * 60 * 1000, analyticsEveryMs: 60 * 60 * 1000 });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const tick = await jobs.tick();
    expect(tick.published).toBeGreaterThanOrEqual(1);

    // Wait for the publish worker to finish.
    let status = '';
    for (let i = 0; i < 50; i++) {
      const detail = await api('GET', `/content/${contentId}`);
      status = detail.body.status;
      if (status === 'PUBLISHED') break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(status).toBe('PUBLISHED');
  }, 30_000);

  it('rescheduling an approved item moves it between SCHEDULED and published', async () => {
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
      scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const contentId = generated.body.content.id;
    const approved = await api('POST', `/approvals/${contentId}/approve`, {});
    expect(approved.body.status).toBe('SCHEDULED');

    const later = new Date(Date.now() + 7_200_000).toISOString();
    const moved = await api('POST', `/content/${contentId}/schedule`, { scheduledFor: later });
    expect(moved.body.status).toBe('SCHEDULED');
    expect(new Date(moved.body.scheduledFor).toISOString()).toBe(later);

    // Clearing the time on an approved item publishes it now.
    const now = await api('POST', `/content/${contentId}/schedule`, { scheduledFor: null });
    expect(now.body.status).toBe('PUBLISHED');

    // A published item's schedule is closed.
    const closed = await api('POST', `/content/${contentId}/schedule`, { scheduledFor: later });
    expect(closed.status).toBe(409);
  });

  it('scheduler tick generates content for due schedules and respects backlog limits', async () => {
    // Make the interval schedule due now.
    await ctx.prisma.contentSchedule.updateMany({
      where: { campaignId, contentType: 'TEXT_POST' },
      data: { nextRunAt: new Date(Date.now() - 1000) },
    });
    const before = await ctx.prisma.generatedContent.count({ where: { campaignId } });
    const tick = await jobs.tick();
    expect(tick.generated).toBeGreaterThanOrEqual(1);

    let after = before;
    for (let i = 0; i < 50; i++) {
      after = await ctx.prisma.generatedContent.count({ where: { campaignId } });
      if (after > before) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(after).toBeGreaterThan(before);

    // nextRunAt advanced into the future.
    const schedule = await ctx.prisma.contentSchedule.findFirstOrThrow({
      where: { campaignId, contentType: 'TEXT_POST' },
    });
    expect(schedule.nextRunAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  }, 30_000);

  it('enforces build-spec sections 2.6 / 2.7 / 7.1 on DEBUNK campaigns', async () => {
    // 2.7: DEBUNK cannot optimize for engagement/reach.
    const badTarget = await api('POST', '/campaigns', {
      personaId,
      name: 'e2e Bad Debunk',
      campaignType: 'DEBUNK',
      subject: 'e2e viral claim',
      optimizationTarget: 'REACH',
    });
    expect(badTarget.status).toBe(409);
    expect(badTarget.body.error).toMatch(/cannot optimize for REACH/);

    // Defaults to CLARITY when unspecified.
    const debunk = await api('POST', '/campaigns', {
      personaId,
      name: 'e2e Debunk Claims',
      campaignType: 'DEBUNK',
      subject: 'e2e viral claim',
      objective: 'Debunk specific viral claims with primary sources.',
    });
    expect(debunk.status).toBe(201);
    expect(debunk.body.optimizationTarget).toBe('CLARITY');
    const debunkId = debunk.body.id;

    // 7.1 (conservative default): no automated schedules for DEBUNK.
    const schedule = await api('POST', `/campaigns/${debunkId}/schedules`, {
      platform: 'X',
      contentType: 'TEXT_POST',
      cadenceType: 'INTERVAL',
      intervalMinutes: 720,
    });
    expect(schedule.status).toBe(409);
    expect(schedule.body.error).toMatch(/human picks every debunk topic/);

    // Generation requires a human-selected claim.
    const noClaim = await api('POST', `/generation/run/${debunkId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    expect(noClaim.status).toBe(409);
    expect(noClaim.body.error).toMatch(/claimToDebunk/);

    // With a claim: content generates, cites a source, passes guardrails.
    const generated = await api('POST', `/generation/run/${debunkId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
      claimToDebunk: 'the viral clip shows the whole exchange',
    });
    expect(generated.status).toBe(201);
    expect(generated.body.content.status).toBe('PENDING_APPROVAL');
    expect(generated.body.content.sourceCitations.length).toBeGreaterThan(0);
    expect(generated.body.guardrails.warnings.join(' ')).toMatch(/Reviewer must confirm/);

    // 2.6 test A: sneaking advocacy in via edit gets blocked.
    const advocacyEdit = await api('POST', `/approvals/${generated.body.content.id}/edit`, {
      bodyText: 'The clip is edited - and that is why you should vote against the measure.',
    });
    expect(advocacyEdit.body.status).toBe('NEEDS_EDIT');
    const blocked = await api('POST', `/approvals/${generated.body.content.id}/approve`, {});
    expect(blocked.status).toBe(409);

    // Removing citations via edit is also blocked for DEBUNK.
    const noCitations = await api('POST', `/approvals/${generated.body.content.id}/edit`, {
      bodyText: 'The clip cuts off early; the full recording shows the answer.',
      sourceCitations: [],
    });
    expect(noCitations.body.status).toBe('NEEDS_EDIT');

    await api('PATCH', `/campaigns/${debunkId}`, { status: 'ARCHIVED' });
  });

  it('blocks cross-persona coordination on the same subject (section 2.4)', async () => {
    const second = await api('POST', '/personas', {
      name: 'e2e GadgetGwen',
      personaType: 'VIRTUAL_INFLUENCER',
      disclosureText: 'Virtual AI-driven creator.',
    });
    expect(second.status).toBe(201);

    const conflicting = await api('POST', '/campaigns', {
      personaId: second.body.id,
      name: 'e2e GG Echo',
      campaignType: 'PRODUCT_HYPE',
      subject: 'GuidedGenius E2E', // same subject as the first persona's active campaign
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body.error).toMatch(/Coordination guardrail/);

    // A different subject is fine.
    const distinct = await api('POST', '/campaigns', {
      personaId: second.body.id,
      name: 'e2e GG Gadgets',
      campaignType: 'PRODUCT_HYPE',
      subject: 'e2e gadget reviews',
    });
    expect(distinct.status).toBe(201);
  });

  it('records job logs with cost tracking (sections 24, 25)', async () => {
    const logs = await api('GET', '/settings/jobs');
    expect(logs.body.length).toBeGreaterThan(0);
    const generation = logs.body.filter((l: any) => l.jobName === 'GenerateContentJob');
    expect(generation.length).toBeGreaterThan(0);
    const succeeded = generation.find((l: any) => l.status === 'SUCCEEDED');
    expect(succeeded.durationMs).toBeGreaterThanOrEqual(0);
    // Generation logs carry the content they produced and what a retry needs.
    expect(succeeded.contentId).toBeTruthy();
    expect(succeeded.metadata.contentType).toBeTruthy();

    // Only failed jobs can be retried.
    const retry = await api('POST', `/settings/jobs/${succeeded.id}/retry`);
    expect(retry.status).toBe(409);
  });
});

describe('platform accounts and automatic publishing (build-spec M3, fake platform APIs)', () => {
  it('stores manual accounts without ever returning token material', async () => {
    const manual = await api('POST', `/personas/${personaId}/accounts`, {
      platform: 'TIKTOK',
      handle: '@e2e_steve_tt',
    });
    expect(manual.status).toBe(201);
    expect(manual.body.handle).toBe('e2e_steve_tt');
    expect(manual.body.authStatus).toBe('MANUAL');
    expect(manual.body.hasToken).toBe(false);

    const listed = await api('GET', `/personas/${personaId}/accounts`);
    const serialized = JSON.stringify(listed.body);
    expect(serialized).not.toMatch(/Encrypted/);

    // Platforms with no API connection cannot start OAuth.
    const noOauth = await api('POST', `/personas/${personaId}/accounts/oauth/tiktok/start`);
    expect(noOauth.status).toBe(400);
    // YouTube OAuth is not configured in this test environment.
    const unconfigured = await api('POST', `/personas/${personaId}/accounts/oauth/youtube/start`);
    expect(unconfigured.status).toBe(409);
    expect(unconfigured.body.error).toMatch(/YOUTUBE_CLIENT_ID/);

    const removed = await api('DELETE', `/personas/${personaId}/accounts/${manual.body.id}`);
    expect(removed.body.deleted).toBe(true);
  });

  it('connects an X account through OAuth (PKCE) and rejects forged callbacks', async () => {
    const start = await api('POST', `/personas/${personaId}/accounts/oauth/x/start`);
    expect(start.status).toBe(200);
    const authorize = new URL(start.body.url);
    expect(authorize.origin + authorize.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(authorize.searchParams.get('client_id')).toBe('x-client-id');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('redirect_uri')).toBe(start.body.redirectUri);
    const state = authorize.searchParams.get('state')!;

    // The callback is reachable without the bearer token (the platform
    // redirects the user's browser), but only with a state we issued.
    const forged = await app.inject({ method: 'GET', url: '/oauth/x/callback?code=abc&state=forged' });
    expect(forged.statusCode).toBe(400);
    const wrongPlatform = await app.inject({
      method: 'GET',
      url: `/oauth/linkedin/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    expect(wrongPlatform.statusCode).toBe(400);

    const callback = await app.inject({
      method: 'GET',
      url: `/oauth/x/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
    });
    expect(callback.statusCode).toBe(200);
    expect(callback.body).toContain('e2e_steve');

    // The code exchange carried the PKCE verifier.
    const exchange = platformCalls.find(
      (c) => c.url.startsWith('https://api.x.com/2/oauth2/token') && c.body?.includes('authorization_code'),
    );
    expect(exchange?.body).toContain('code_verifier=');

    const accounts = await api('GET', `/personas/${personaId}/accounts`);
    const account = accounts.body.find((a: any) => a.platform === 'X');
    expect(account.authStatus).toBe('CONNECTED');
    expect(account.handle).toBe('e2e_steve');
    expect(account.externalId).toBe('4242');
    expect(account.hasToken).toBe(true);
    expect(account.canRefresh).toBe(true);
  });

  it('publishes an approved text post to X and pulls its metrics', async () => {
    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    const contentId = generated.body.content.id;
    const approved = await api('POST', `/approvals/${contentId}/approve`, {});
    expect(approved.body.status).toBe('PUBLISHED');

    const detail = await api('GET', `/content/${contentId}`);
    expect(detail.body.publishedPost.platform).toBe('X');
    expect(detail.body.publishedPost.platformUrl).toMatch(/^https:\/\/x\.com\/e2e_steve\/status\/\d+$/);

    const tweet = platformCalls.filter((c) => c.url === 'https://api.x.com/2/tweets').at(-1)!;
    expect(tweet.headers.authorization).toMatch(/^Bearer x-access-/);
    expect(JSON.parse(tweet.body!).text.length).toBeLessThanOrEqual(280);

    const ingest = await api('POST', '/analytics/ingest');
    expect(ingest.body.fetched).toBeGreaterThanOrEqual(1);
    const metrics = await api('GET', `/published/${detail.body.publishedPost.id}/metrics`);
    expect(metrics.body[0].views).toBe(1200);
    expect(metrics.body[0].shares).toBe(6);
  });

  it('refreshes an expired token before publishing', async () => {
    await ctx.prisma.platformAccount.updateMany({
      where: { personaId, platform: 'X' },
      data: { tokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    const refreshesBefore = platformCalls.filter((c) => c.body?.includes('grant_type=refresh_token')).length;

    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'X',
      contentType: 'TEXT_POST',
    });
    const approved = await api('POST', `/approvals/${generated.body.content.id}/approve`, {});
    expect(approved.body.status).toBe('PUBLISHED');

    const refreshes = platformCalls.filter((c) => c.body?.includes('grant_type=refresh_token'));
    expect(refreshes.length).toBe(refreshesBefore + 1);
    const account = await ctx.prisma.platformAccount.findFirstOrThrow({
      where: { personaId, platform: 'X' },
    });
    expect(account.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(account.authStatus).toBe('CONNECTED');
  });

  it('uploads an approved short video to YouTube with the AI-content label', async (test) => {
    if (!videoAvailable) return test.skip();

    // Manual token entry (the operator pasted a token instead of using OAuth).
    const connected = await api('POST', `/personas/${personaId}/accounts`, {
      platform: 'YOUTUBE',
      handle: 'e2e-steve-channel',
      externalId: 'UC-e2e',
      accessToken: 'yt-access-token',
    });
    expect(connected.body.authStatus).toBe('CONNECTED');

    const generated = await api('POST', `/generation/run/${campaignId}`, {
      platform: 'YOUTUBE',
      contentType: 'SHORT_VIDEO',
    });
    const contentId = generated.body.content.id;
    const outcome = await new VideoService(ctx).render(contentId);
    expect(outcome.status).toBe('COMPLETE');

    const approved = await api('POST', `/approvals/${contentId}/approve`, {});
    expect(approved.body.status).toBe('PUBLISHED');
    const detail = await api('GET', `/content/${contentId}`);
    expect(detail.body.publishedPost.platform).toBe('YOUTUBE');
    expect(detail.body.publishedPost.platformUrl).toBe('https://www.youtube.com/shorts/yt-video-1');

    const init = platformCalls.find(
      (c) =>
        c.method === 'POST' && c.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos'),
    )!;
    expect(init.headers.authorization).toBe('Bearer yt-access-token');
    const snippet = JSON.parse(init.body!);
    // Disclosure is a hard rule: the platform-native synthetic-media flag is
    // set and the persona's disclosure line is in the description.
    expect(snippet.status.containsSyntheticMedia).toBe(true);
    expect(snippet.snippet.description).toContain('Virtual AI-driven professor character.');
    expect(platformCalls.some((c) => c.url === YOUTUBE_SESSION_URL && c.method === 'PUT')).toBe(true);
  }, 180_000);

  it('connects Instagram through Meta and stores the Page token, which does not expire', async () => {
    const start = await api('POST', `/personas/${personaId}/accounts/oauth/instagram/start`);
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const authorize = new URL(start.body.url);
    expect(authorize.hostname).toBe('www.facebook.com');
    expect(authorize.searchParams.get('config_id')).toBe('ig-config');
    expect(authorize.searchParams.has('scope')).toBe(false);
    const state = encodeURIComponent(authorize.searchParams.get('state')!);
    const callback = await app.inject({ method: 'GET', url: `/oauth/instagram/callback?code=c1&state=${state}` });
    expect(callback.statusCode, callback.body).toBe(200);

    const account = await ctx.prisma.platformAccount.findFirstOrThrow({ where: { personaId, platform: 'INSTAGRAM' } });
    expect(account).toMatchObject({ externalId: 'ig-1', handle: 'e2e_steve_ig', tokenExpiresAt: null });
    expect(ctx.crypto.decrypt(account.accessTokenEncrypted!)).toBe('ig-page-token');
  });

  it('a failed platform publish is retryable and can fall back to manual export', async () => {
    // Break the X API for one call.
    const original = ctx.publishing;
    const failing: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.x.com/2/tweets') {
        return new Response(JSON.stringify({ title: 'Forbidden', detail: 'duplicate content' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return fakeFetch(input, init);
    };
    ctx.publishing = new PublishingRegistry(ctx.storage, { fetchImpl: failing });
    try {
      const generated = await api('POST', `/generation/run/${campaignId}`, {
        platform: 'X',
        contentType: 'TEXT_POST',
      });
      const contentId = generated.body.content.id;
      const approved = await api('POST', `/approvals/${contentId}/approve`, {});
      expect(approved.status).toBe(502);

      const failed = await api('GET', `/content/${contentId}`);
      expect(failed.body.status).toBe('FAILED');
      expect(failed.body.lastError).toMatch(/403/);
      expect(failed.body.publishedPost).toBeNull();

      // The operator gives up on the API and exports by hand instead.
      const exported = await api('POST', `/publish/${contentId}`, { manual: true });
      expect(exported.status).toBe(200);
      const done = await api('GET', `/content/${contentId}`);
      expect(done.body.status).toBe('PUBLISHED');
      expect(done.body.lastError).toBeNull();
      expect(done.body.publishedPost.platform).toBe('MANUAL_EXPORT');
    } finally {
      ctx.publishing = original;
    }
  });
});

describe('products: campaigns, account permissions, budget, countdown, waitlist', () => {
  let productA: string;
  let productB: string;
  let persona: string;
  let campaignA: string;
  let campaignB: string;
  let accountId: string;

  const newDraft = async (campaign: string, extra: object = {}) => {
    const { status, body } = await api('POST', `/generation/run/${campaign}`, {
      platform: 'TELEGRAM', contentType: 'TEXT_POST', ...extra,
    });
    expect(status, JSON.stringify(body)).toBe(201);
    return body.content;
  };

  it('creates two products with a campaign each; campaigns inherit product facts and limits', async () => {
    const a = await api('POST', '/products', {
      name: 'E2E Alpha', description: 'Alpha helps people plan.', url: 'https://alpha.example',
      brandVoice: 'calm and dry', facts: ['Alpha has a free plan.'], bannedClaims: ['alpha cures boredom'],
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    productA = a.body.id;
    productB = (await api('POST', '/products', { name: 'E2E Beta' })).body.id;
    expect((await api('POST', '/products', { name: 'E2E Alpha' })).status).toBe(409);
    expect((await api('POST', '/products', { name: 'E2E Bad', url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await api('POST', '/products', { name: 'E2E Bad', monthlyBudgetUsd: 0 })).status).toBe(400);

    persona = (await api('POST', '/personas', { name: 'E2E Host', disclosureText: 'I am an AI character.' })).body.id;
    const make = (name: string, productId: string) =>
      api('POST', '/campaigns', { personaId: persona, productId, name, campaignType: 'PRODUCT_HYPE', formats: ['EXPLAINER', 'CHARACTER_SHOW'] });
    const first = await make('Alpha launch', productA);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    campaignA = first.body.id;
    campaignB = (await make('Beta launch', productB)).body.id;

    const draft = await newDraft(campaignA);
    for (const text of ['E2E Alpha', 'calm and dry', 'Alpha has a free plan.', 'alpha cures boredom']) {
      expect(draft.generationPrompt).toContain(text);
    }
    const edited = await api('PATCH', `/content/${draft.id}`, { bodyText: 'Alpha cures boredom.' });
    expect(edited.body.status).toBe('NEEDS_EDIT');
  });

  it('takes turns between the campaign formats and numbers episodes', async () => {
    const second = await newDraft(campaignA);
    const third = await newDraft(campaignA);
    expect([second.format, third.format]).toEqual(['CHARACTER_SHOW', 'EXPLAINER']);
    expect(second.generationPrompt).toContain('This is episode 1.');
  });

  it('another character cannot push the same product at the same time (section 2.4)', async () => {
    const other = (await api('POST', '/personas', { name: 'E2E Rival', disclosureText: 'AI character.' })).body.id;
    const clash = await api('POST', '/campaigns', { personaId: other, productId: productA, name: 'Alpha echo' });
    expect(clash.status).toBe(409);
  });

  it('posts only through accounts the product may use', async () => {
    const token = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const linked = await api('POST', `/personas/${persona}/accounts`, {
      platform: 'TELEGRAM', handle: '@e2e_news', accessToken: token, productIds: [productA],
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(201);
    expect(JSON.stringify(linked.body)).not.toContain(token);
    expect(linked.body).toMatchObject({ authStatus: 'CONNECTED', externalId: '-100123', products: [{ id: productA }] });
    accountId = linked.body.id;

    // Product B is not allowed: approving exports instead of posting.
    const forB = await newDraft(campaignB);
    expect((await api('GET', `/content/${forB.id}/destination`)).body).toMatchObject({ account: null, accountNotAllowed: true });
    const before = platformCalls.length;
    await api('POST', `/approvals/${forB.id}/approve`, {});
    expect((await api('GET', `/content/${forB.id}`)).body.publishedPost.platform).toBe('MANUAL_EXPORT');
    expect(platformCalls.length).toBe(before);

    // Product A is allowed: approving posts, with the AI disclosure.
    const forA = await newDraft(campaignA);
    await api('POST', `/approvals/${forA.id}/approve`, {});
    const live = (await api('GET', `/content/${forA.id}`)).body;
    expect(live.publishedPost).toMatchObject({ platform: 'TELEGRAM', accountId, platformUrl: 'https://t.me/e2e_news/55' });
    expect(JSON.parse(platformCalls.at(-1)!.body!).text).toContain('I am an AI character.');
  });

  it('sharing an account is an explicit switch, and picking one for a campaign grants it', async () => {
    const shared = await api('PUT', `/accounts/${accountId}/products`, { productIds: [productA, productB] });
    expect(shared.body.products).toHaveLength(2);
    await api('PUT', `/accounts/${accountId}/products`, { productIds: [productA] });
    const picked = await api('PATCH', `/campaigns/${campaignB}`, { accountIds: [accountId] });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const listed = (await api('GET', '/accounts')).body.find((a: { id: string }) => a.id === accountId);
    expect(listed.products).toHaveLength(2);
    expect((await api('PATCH', `/campaigns/${campaignId}`, { accountIds: [accountId] })).status).toBe(400);
  });

  it('stops generating when the monthly budget is used up', async () => {
    await api('PATCH', `/products/${productB}`, { monthlyBudgetUsd: 1 });
    await ctx.prisma.jobLog.create({
      data: { jobName: 'GenerateContentJob', campaignId: campaignB, status: 'SUCCEEDED', costUsd: 1.25 },
    });
    const blocked = await api('POST', `/generation/run/${campaignB}`, { platform: 'X', contentType: 'TEXT_POST' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/monthly budget/);
    const listed = (await api('GET', '/products')).body.find((p: { id: string }) => p.id === productB);
    expect(listed.spentThisMonthUsd).toBe(1.25);

    // The scheduler skips it quietly and keeps the schedule on.
    const schedule = (await api('POST', `/campaigns/${campaignB}/schedules`, {
      platform: 'X', contentType: 'TEXT_POST', intervalMinutes: 60,
    })).body;
    const count = () => ctx.prisma.generatedContent.count({ where: { campaignId: campaignB } });
    const before = await count();
    await jobs.tick();
    await new Promise((r) => setTimeout(r, 300));
    expect(await count()).toBe(before);
    expect((await ctx.prisma.contentSchedule.findUniqueOrThrow({ where: { id: schedule.id } })).isActive).toBe(true);
  });

  it('a paused product blocks generation', async () => {
    await api('PATCH', `/products/${productA}`, { status: 'PAUSED' });
    expect((await api('POST', `/generation/run/${campaignA}`, { platform: 'X', contentType: 'TEXT_POST' })).status).toBe(409);
    await api('PATCH', `/products/${productA}`, { status: 'ACTIVE' });
  });

  it('plans a launch countdown as dated drafts and refuses to post a late one', async () => {
    const launchAt = new Date(Date.now() + 5 * 86_400_000);
    const plan = await api('POST', `/campaigns/${campaignA}/countdown`, {
      launchAt, daysBefore: [7, 3, 0], targets: [{ platform: 'TELEGRAM', contentType: 'TEXT_POST' }],
    });
    expect(plan.status, JSON.stringify(plan.body)).toBe(202);
    expect(plan.body).toEqual({ drafts: 2, skippedDays: [7] });
    const load = () =>
      ctx.prisma.generatedContent.findMany({
        where: { campaignId: campaignA, format: { in: ['TEASER', 'LAUNCH'] } }, orderBy: { scheduledFor: 'asc' },
      });
    for (let i = 0; i < 50 && (await load()).length < 2; i++) await new Promise((r) => setTimeout(r, 200));
    const drafts = await load();
    expect(drafts.map((d) => d.format)).toEqual(['TEASER', 'LAUNCH']);
    expect(drafts.every((d) => ['PENDING_APPROVAL', 'NEEDS_EDIT'].includes(d.status))).toBe(true);
    expect(drafts[0]!.scheduledFor!.getTime()).toBe(launchAt.getTime() - 3 * 86_400_000);
    expect(drafts[0]!.generationPrompt).toContain('exactly 3 day(s) left');

    await ctx.prisma.generatedContent.update({
      where: { id: drafts[0]!.id }, data: { status: 'PENDING_APPROVAL', scheduledFor: new Date(Date.now() - 86_400_000) },
    });
    const late = await api('POST', `/approvals/${drafts[0]!.id}/approve`, {});
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/missed its day/);
  });

  it('collects waitlist sign-ups only when switched on and with consent', async () => {
    const visit = (method: 'GET' | 'POST', form?: Record<string, string>) =>
      app.inject({
        method, url: '/w/e2e-alpha',
        ...(form ? { payload: new URLSearchParams(form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
      });
    expect((await visit('GET')).statusCode).toBe(404);
    await api('PATCH', `/products/${productA}`, { waitlistEnabled: true, waitlistHeadline: '<b>Soon</b>' });
    const page = await visit('GET');
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain('<b>Soon</b>');

    expect((await visit('POST', { email: 'a@example.com' })).statusCode).toBe(400);
    expect((await visit('POST', { email: 'nope', consent: 'yes' })).statusCode).toBe(400);
    expect((await visit('POST', { email: 'A@Example.com', consent: 'yes' })).statusCode).toBe(200);
    expect((await visit('POST', { email: 'a@example.com', consent: 'yes' })).statusCode).toBe(200);
    expect((await visit('POST', { email: 'bot@example.com', consent: 'yes', website: 'x' })).statusCode).toBe(200);
    const signups = (await api('GET', `/products/${productA}/signups`)).body;
    expect(signups.map((s: { email: string }) => s.email)).toEqual(['a@example.com']);
    expect((await app.inject({ method: 'GET', url: `/products/${productA}/signups.csv` })).statusCode).toBe(401);
    expect((await api('DELETE', `/products/${productA}/signups/${signups[0].id}`)).body.deleted).toBe(true);
    for (let i = 0; i < 12; i++) await visit('POST', { email: 'x', consent: 'yes' });
    expect((await visit('POST', { email: 'b@example.com', consent: 'yes' })).statusCode).toBe(429);
  });

  it('filters approvals, content and analytics by product', async () => {
    const approvals = (await api('GET', `/approvals?productId=${productA}`)).body;
    expect(approvals.length).toBeGreaterThan(0);
    expect(approvals.every((i: { campaign: { product: { id: string } } }) => i.campaign.product.id === productA)).toBe(true);
    expect((await api('GET', `/analytics/overview?productId=${productA}`)).body.totals.posts).toBe(1);
    expect((await api('GET', `/content?productId=${productB}`)).body.length).toBeGreaterThan(0);
  });
});

describe('two characters in one video', () => {
  let host: string;
  let guest: string;
  let campaign: string;
  const run = (extra: object = {}) =>
    api('POST', `/generation/run/${campaign}`, { platform: 'INSTAGRAM', contentType: 'SHORT_VIDEO', ...extra });

  it('needs a different second character and is refused for mission campaigns', async () => {
    const persona = async (name: string, disclosureText: string) =>
      (await api('POST', '/personas', { name, disclosureText })).body.id;
    host = await persona('E2E Duo Host', 'Host is an AI character.');
    guest = await persona('E2E Duo Guest', 'Guest is an AI character.');
    const make = (extra: object) =>
      api('POST', '/campaigns', {
        personaId: host, name: 'Duo show', subject: 'e2e duo topic', campaignType: 'PRODUCT_HYPE',
        formats: ['DEBATE', 'EXPLAINER'], ...extra,
      });
    expect((await make({})).status).toBe(400);
    expect((await make({ guestPersonaId: host })).status).toBe(400);
    expect((await make({ guestPersonaId: 'nobody' })).status).toBe(400);
    const mission = await make({ guestPersonaId: guest, campaignType: 'DEBUNK', optimizationTarget: 'CLARITY' });
    expect(mission.status).toBe(400);
    const made = await make({ guestPersonaId: guest });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    campaign = made.body.id;
    expect((await api('PATCH', `/campaigns/${campaign}`, { guestPersonaId: null })).status).toBe(400);
  });

  it('keeps debates out of text posts', async () => {
    const text = await run({ platform: 'X', contentType: 'TEXT_POST' });
    expect(text.body.content.format).toBe('EXPLAINER');
    expect(text.body.content.guestPersonaId).toBeNull();
    expect((await run({ platform: 'X', contentType: 'TEXT_POST', format: 'DEBATE' })).status).toBe(409);
  });

  it('renders both characters, discloses both and posts the Reel from the host account', async (test) => {
    const draft = (await run({ format: 'DEBATE' })).body.content;
    expect(draft.status).toBe('PENDING_APPROVAL');
    expect(draft.guestPersonaId).toBe(guest);
    expect(draft.script).toContain('E2E Duo Guest:');

    const broken = await api('PATCH', `/content/${draft.id}`, { script: 'Nobody says who is talking.' });
    expect(broken.status).toBe(400);
    const review = await api('GET', `/approvals/${draft.id}`);
    const label =
      'E2E Duo Host and E2E Duo Guest are both AI characters. Host is an AI character. Guest is an AI character.';
    expect(review.body.disclosureText).toBe(label);

    if (!videoAvailable) return test.skip();
    // The queue workers are running by now, so the render is already under way.
    await expect
      .poll(async () => (await api('GET', `/content/${draft.id}`)).body.videoAsset.status, { timeout: 120_000, interval: 500 })
      .toBe('COMPLETE');
    await api('POST', `/personas/${host}/accounts`, {
      platform: 'INSTAGRAM', handle: 'duo', externalId: 'ig-1', accessToken: 'host-token',
    });
    const approved = await api('POST', `/approvals/${draft.id}/approve`, {});
    expect(approved.body.status, JSON.stringify(approved.body)).toBe('PUBLISHED');
    const setup = platformCalls.filter((c) => c.url === `${GRAPH}/ig-1/media`).at(-1)!;
    expect(setup.headers.authorization).toBe('Bearer host-token');
    const form = new URLSearchParams(setup.body!);
    expect(form.get('is_ai_generated')).toBe('true');
    expect(form.get('caption')).toContain(label);
    const published = await api('GET', `/content/${draft.id}`);
    expect(published.body.publishedPost.platformUrl).toBe('https://www.instagram.com/reel/abc/');
  }, 180_000);

  it('a guest pushing the same subject on their own account is still coordination (section 2.4)', async () => {
    const own = await api('POST', '/campaigns', { personaId: guest, name: 'Echo', subject: 'e2e duo topic' });
    expect(own.status).toBe(409);
  });
});

describe('control-room rollups', () => {
  it('dashboard, analytics, calendar, costs, providers, templates and assets respond with real data', async () => {
    const dashboard = await api('GET', '/dashboard');
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.counts.postsPublished).toBeGreaterThanOrEqual(2);
    expect(dashboard.body.totals.views).toBeGreaterThanOrEqual(47_300);
    expect(dashboard.body.bestHook).toBeTruthy();
    expect(dashboard.body.queue.driver).toBe(ctx.env.QUEUE_DRIVER);

    const overview = await api('GET', `/analytics/overview?campaignId=${campaignId}`);
    expect(overview.body.totals.views).toBeGreaterThanOrEqual(47_300);
    expect(overview.body.byPlatform.length).toBeGreaterThan(0);
    expect(overview.body.bestHooks.length).toBeGreaterThan(0);
    expect(overview.body.insights.length).toBeGreaterThan(0);

    const calendar = await api('GET', '/calendar');
    const types = new Set(calendar.body.events.map((e: any) => e.type));
    expect(types.has('PUBLISHED')).toBe(true);
    expect(types.has('GENERATION')).toBe(true);

    const costs = await api('GET', '/analytics/costs');
    expect(costs.status).toBe(200);
    expect(costs.body.totalUsd).toBeGreaterThanOrEqual(0);
    expect(costs.body.publishedPosts).toBeGreaterThanOrEqual(2);

    const providers = await api('GET', '/settings/providers');
    expect(providers.body.pipeline.reachable).toBe(true);
    expect(providers.body.publishing.implemented).toEqual(
      expect.arrayContaining(['YOUTUBE', 'X', 'LINKEDIN', 'INSTAGRAM']),
    );
    expect(providers.body.publishing.manualOnly).toEqual(
      expect.arrayContaining(['TIKTOK', 'WHATSAPP']),
    );
    expect(providers.body.publishing.oauth.find((o: any) => o.platform === 'X').configured).toBe(true);
    expect(providers.body.video.renderer.available).toBe(videoAvailable);

    const templates = await api('GET', '/templates');
    expect(templates.body.personas.some((t: any) => t.key === 'professor-steve')).toBe(true);
    expect(templates.body.campaigns.some((t: any) => t.key === 'guidedgenius')).toBe(true);

    const assets = await api('GET', '/assets');
    expect(assets.body.some((a: any) => a.kind === 'PERSONA_ASSET' && a.previewable)).toBe(true);
    if (videoAvailable) {
      expect(assets.body.some((a: any) => a.kind === 'GENERATED_VIDEO')).toBe(true);
    }

    const filtered = await api('GET', `/content?campaignId=${campaignId}&status=PUBLISHED&riskLevel=LOW`);
    expect(filtered.body.length).toBeGreaterThan(0);
    expect(filtered.body.every((c: any) => c.status === 'PUBLISHED')).toBe(true);
  });
});
