# Hype Machine

Infrastructure for creating and operating **disclosed AI personas** ("virtual
creators") that run configurable campaigns across multiple platforms - with a
mandatory human approval gate on every outgoing item.

The core loop, wired end to end:

```
Persona -> Campaign -> Generate -> Guardrails -> (Video) -> Approve -> Publish -> Measure -> Learn -> Generate better
```

## What works

- **Products** - facts, brand voice, bans and a monthly AI budget shared by a
  product's campaigns; accounts are linked once and allowed per product;
  launch countdowns; a waitlist sign-up page per product.
- **Personas and campaigns** - setup wizards with starter templates, assets
  (uploads), memory, platform accounts, guardrail configs, schedules.
- **Content generation** - short-video plans, text posts, threads, replies via
  Anthropic Claude structured outputs (or a deterministic keyless stub),
  persona memory retrieval, plug-frequency pacing, duplicate avoidance.
- **Guardrails** - banned claims/topics, competitor rules, platform limits,
  risk scoring, the pre-approval checklist; blockers make content
  unapprovable until edited (edits re-run the checks). Political-content
  policy for DEBUNK / CIVIC_MECHANICS, cross-persona coordination block,
  mission campaigns locked out of engagement optimization.
- **Video pipeline** - every short video is rendered to a finished vertical
  MP4 before review: voice (ElevenLabs, or the operating system's speech),
  optional HeyGen avatar, b-roll from uploaded footage, burned-in captions,
  an on-screen AI disclosure label, thumbnail, subtitles. Rendering is local
  (ffmpeg).
- **Approval workflow** - queue and detail page with video preview; approve /
  reject (becomes learning memory) / edit / regenerate quick actions /
  schedule; email, Discord and console notifications.
- **Publishing** - YouTube Shorts (with the platform's synthetic-media flag),
  X posts and threads, LinkedIn text posts through connected accounts
  (OAuth), own Telegram and Discord channels; manual-export bundles for everything else and as the fallback.
  Encrypted platform tokens with automatic refresh.
- **Scheduling** - cron/interval content schedules, quiet hours, daily caps,
  approval-backlog limits, scheduled publishing. Runs on Redis + BullMQ, or
  in-process with no Redis for local development.
- **Analytics and learning loop** - metrics pulled from YouTube and X (manual
  entry elsewhere), engagement rates, LLM-generated learning insights that
  become persona memory and shape the next generation.
- **Control room** - dashboard, calendar, asset library, analytics, cost
  tracking (per campaign, persona, post, 1,000 views), job log with retry,
  provider health.

Not built (see the status section of [`docs/build-spec.md`](docs/build-spec.md)):
automated posting to Instagram, TikTok, Facebook, Threads and WhatsApp (manual
export by design), image-carousel generation, multi-user accounts and
billing, hosting.

See [`docs/build-spec.md`](docs/build-spec.md) for the authoritative product
spec, [`docs/product-plan.md`](docs/product-plan.md) for the detailed
reference plan, [`docs/architecture.md`](docs/architecture.md) for how the
implementation maps to it, and [`docs/setup.md`](docs/setup.md) to get
running.

## Stack (hybrid, per build-spec 4.1)

React + Vite control panel -> TypeScript control plane (Fastify, Prisma, job
queue, publishing adapters, video pipeline) -> Python/FastAPI pipeline service
(prompts, Claude structured outputs, guardrail engine, learning loop).

## Quick start

Works on Windows, macOS and Linux. Needs Node 20+, pnpm 10, Python 3.11+,
uv, and a PostgreSQL 16+ install. No Docker or Redis needed.

```bash
pnpm install
cd apps/pipeline && uv sync && cd ../..
cp .env.example .env
pnpm dev:infra                 # private local Postgres
pnpm db:deploy && pnpm db:seed # schema + Professor Steve / GuidedGenius
pnpm dev:pipeline              # Python pipeline on :8300
pnpm dev:api                   # API + workers on :3001
pnpm dev:web                   # control panel on :3000
```

Runs fully offline with `LLM_PROVIDER=stub`; set `LLM_PROVIDER=anthropic` and
`ANTHROPIC_API_KEY` for real generation. Install ffmpeg to render videos.

```bash
pnpm test                              # unit tests
cd apps/pipeline && uv run pytest      # pipeline service tests
pnpm test:integration                  # full end-to-end suite
```

## Scope and ethics baseline (non-negotiable, see build-spec section 2)

- Personas are **disclosed** as AI/virtual - a channel, not a disguise.
- **Own-channel engagement only** - no posing as independent users in other
  people's threads, no sockpuppets, no cross-persona coordinated messaging.
- **Human approval is mandatory** for every outgoing item.
- **Political content:** civic mechanics and specific-claim debunks only -
  never advocacy, never candidate/party/election persuasion. Debunks target
  claims, not people, and require a citable primary source.
- WhatsApp is opted-in broadcast/replies only; cold outreach is a permanent
  non-goal.
