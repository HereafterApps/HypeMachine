# HypeMachine - Technical Guidelines

Stack (hybrid, decided per build-spec 4.1 / 7.3):

- Frontend: React + Vite + TypeScript (`apps/web`) - dashboard, personas
  (wizard and detail), campaigns (wizard and detail), content queue,
  approvals (queue and detail with video preview), calendar, assets,
  analytics and costs, settings (provider health, jobs).
- Control plane: TypeScript + Fastify (`apps/api`) - Postgres/Prisma state,
  approval workflow, publishing, scheduling, video jobs, notifications,
  uploads, OAuth account connections, AES-256-GCM token encryption.
  Single-user bearer auth in v1.
- AI pipeline: Python 3.11+ + FastAPI (`apps/pipeline`, uv-managed) - the
  single source of truth for prompts, Claude structured-outputs generation
  (stub provider for keyless dev), the guardrail engine, and learning
  insights. Called by the API over HTTP with a shared bearer token.
- DB: PostgreSQL 16+ (Prisma migrations).
- Job queue: two drivers behind one interface (`apps/api/src/jobs/driver.ts`):
  `bullmq` (Redis, durable, for production) and `inline` (in-process, no
  Redis, for local development on any OS). Selected with `QUEUE_DRIVER`.
- Shared TS packages:
  - `core` - enums, shared types, utilities.
  - `db` - Prisma schema, migrations, seed.
  - `storage` - local disk and S3 adapters.
  - `publishing` - adapter pattern. Real API transports: YouTube (resumable
    upload, synthetic-media flag), X (posts and threads), LinkedIn (text
    posts). Manual export for everything else. OAuth helpers for the three
    API platforms.
  - `video` - script to finished vertical MP4: voice (ElevenLabs, system
    text-to-speech, or silent), avatar (HeyGen, optional), render (ffmpeg),
    captions, disclosure label, thumbnail, subtitles.
  - `notifications` - Discord webhook, SES email, console.

Local dev: `pnpm dev:infra` (`scripts/dev-infra.mjs`, cross-platform, no
Docker) or `docker-compose.yml`. Setup and commands: `docs/setup.md`.
Architecture detail: `docs/architecture.md`. Environment settings:
`docs/credentials.md`.

Testing: vitest unit suites per package (platform APIs are exercised
through an injectable fetch, never the network), pytest for the pipeline,
and an end-to-end suite (`apps/api/test/e2e.test.ts`) that boots the
pipeline and runs the full loop against live Postgres, including real ffmpeg
renders when ffmpeg is installed.

Conventions:

- Every external capability sits behind an interface with a working keyless
  default, so the whole loop runs offline.
- Guardrails are enforced in code (see `docs/architecture.md`), never only
  in documentation.
- Platform tokens are stored encrypted and never returned by the API.
- Plain ASCII in all written text (see AGENTS.md).
