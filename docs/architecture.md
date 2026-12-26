# Architecture

Implementation companion to [`build-spec.md`](build-spec.md) (authoritative)
and [`product-plan.md`](product-plan.md) (detailed reference). The core loop
is fully wired:

```
Persona -> Campaign -> Generate -> Guardrails -> (Video) -> Approve -> Publish -> Measure -> Learn -> Generate better
```

## Hybrid stack (build-spec 4.1, decided)

The Python pipeline service (`apps/pipeline`, FastAPI) is the single source
of truth for the LLM-facing stages: plan, generate, guardrail-check, and the
learning loop. The TypeScript control plane (`apps/api`) owns everything
stateful: DB, approval workflow, video jobs, publishing, scheduling,
notifications. They talk over HTTP with a shared bearer token
(`PIPELINE_URL` / `PIPELINE_TOKEN`).

```
apps/web (React+Vite)  ->  apps/api (Fastify/Prisma/jobs)  ->  apps/pipeline (FastAPI)
                              |          |         |                  |
                          Postgres   storage   platform APIs    Anthropic Claude / stub
                                    (disk/S3)  (YouTube, X, LinkedIn)
```

## Monorepo layout

| Workspace | What it does |
|---|---|
| `apps/web` | React + Vite + TS control panel: dashboard, products, personas, accounts, campaigns, content queue, approvals, calendar, assets, analytics, settings |
| `apps/api` | Fastify API, services (orchestration), job system, single-user bearer auth |
| `apps/pipeline` | Python/FastAPI: prompt builders, Claude structured outputs + deterministic stub provider, guardrail engine (section 2 checks incl. political policy), learning-insight generation |
| `packages/core` | Shared enums, zod content schemas (reference), guardrail/analytics types, utilities |
| `packages/db` | Prisma schema, migrations, client singleton, idempotent seed (Professor Steve + GuidedGenius) |
| `packages/storage` | `StorageAdapter`: local-disk driver and S3 driver (AWS SDK loaded lazily). `keyFromUrl()` is the single gate that keeps file reads inside the storage root |
| `packages/publishing` | `PublishingProvider` interface; YouTube, X, LinkedIn, Telegram and Discord channel providers; manual-export provider; OAuth helpers (authorize URL, PKCE, code exchange, refresh, profile) |
| `packages/video` | `VideoPipeline`: voice, optional avatar, ffmpeg render with captions and disclosure label, thumbnail, subtitles |
| `packages/notifications` | `Notifier` interface: Discord webhook, SES email (lazy dep), console fallback, fan-out composite |

## Request flow

- **Routes** are thin: zod-validate, then call a service. Errors map to 400
  (validation), 404 (missing), 409 (domain-rule conflicts), 502 (a platform
  API or the pipeline failed), 500.
- **GenerationService**: loads persona, campaign, guardrails and sources;
  retrieves memory (importance + recency + keyword score); pulls recent
  content for duplicate avoidance; paces the product plug toward the
  campaign's target ratio; then calls the pipeline service, which builds the
  prompts, calls the LLM with a strict schema, runs the guardrail engine,
  and returns content + checklist in one response. The service saves
  `GeneratedContent`, opens an `Approval`, and for short videos stores the
  storyboard and queues a render.
- **VideoService** (product-plan 7.4, 9, 18.2): claims the `VideoAsset`
  atomically, copies the persona's and campaign's stored assets to a work
  folder, runs the video pipeline (stages VOICE, AVATAR, BROLL, RENDERING are
  written to the asset as they happen), uploads the MP4, thumbnail and .srt
  to storage, and sends the "ready for review" notification. An edit to the
  script or title re-queues the render; a render that finishes after such an
  edit discards its result instead of overwriting the newer request.
- **ApprovalService** (7.5, 11): approve / reject / edit / regenerate /
  schedule. Nothing publishes without approval. Content with guardrail
  blockers cannot be approved until edited (edits re-run guardrails). A
  short video cannot be approved while its final video is still rendering.
  Rejections write `FAILED_HOOK` memories. Quick actions archive the draft
  and regenerate with an instruction.
- **ProductService**: what a campaign inherits from its product, and the
  monthly budget check (sum of `JobLog.costUsd`) made before generating text
  or rendering a video.
- **AccountService**: picks the account a campaign posts to; only accounts its
  product is allowed to use (`ProductAccount`), or that the campaign picked
  (`CampaignAccount`), are considered. OAuth connect (the state parameter is an encrypted,
  expiring blob carrying the persona and the PKCE verifier, so the callback
  needs no session), manual token entry, and token refresh before use.
  Tokens are AES-256-GCM encrypted at rest and never appear in responses.
- **PublishingService** (7.6): resolves the platform provider, falling back
  to manual export when no account is connected or the provider cannot take
  this content; records `PublishedPost`; notifies success or failure. A
  failed platform publish leaves the item FAILED with the reason, retryable,
  with a "export manually instead" way out. A 401 from the platform marks
  the account EXPIRED.
- **AnalyticsService** (7.8, 12): pulls metrics from YouTube and X with the
  persona's account token (every 6 hours and on demand), manual metric entry
  otherwise; the learning loop compares posts, asks the LLM for one
  actionable insight, stores it as `LearningInsight` and as
  `CAMPAIGN_LEARNING` persona memory, so future prompts include it.

## Job system (product-plan 18)

One `QueueDriver` interface, two drivers:

| Driver | When | Durability |
|---|---|---|
| `bullmq` | Production (needs Redis) | Queued jobs survive restarts |
| `inline` | Local development, any OS, no Redis | In-memory; the scheduler re-derives due work from the database on every tick |

Both give 3 attempts with exponential backoff and de-duplicate by job id.
Every job logs to `JobLog` with duration, cost and the detail a retry needs.

- `scheduler` tick (every minute): due `ContentSchedule` rows (cron via
  cron-parser, or interval) enqueue generation, honoring campaign and
  persona status, end dates, quiet hours, max-daily counts, and an approval
  backlog limit; due `SCHEDULED` content enqueues publishing.
- `generate`, `video`, `publish`: call the services above.
- `analytics` (every 6h): pull metrics, regenerate insights.

## Provider abstraction

| Capability | Works with no keys | With keys / setup |
|---|---|---|
| LLM | Deterministic stub | Anthropic Claude (structured outputs) |
| Voice | Operating-system speech, or silent captions-only | ElevenLabs |
| Avatar | Still image of the persona's face reference | HeyGen |
| Render | ffmpeg (local) | - |
| Publishing | Manual export bundles (text, video, thumbnail, subtitles, metadata) | YouTube Shorts, X posts and threads, LinkedIn text posts, Instagram Reels, own Telegram and Discord channels |
| Metrics | Manual entry | YouTube, X and Instagram |
| Storage | Local disk | S3 |
| Notifications | Console | Discord webhook, SES email |
| Queue | Inline | BullMQ + Redis |

TikTok, Facebook, Threads and WhatsApp are manual export by design (build-spec
section 3: ban risk; WhatsApp is opted-in broadcast only). Instagram posts
finished short videos as Reels through Meta's API; the rest is exported.

In a two-character video (DEBATE, SKIT) the script has one `Name: words` line
per turn (`packages/core/src/dialogue.ts`). Each turn is voiced separately and
the picture cuts to whoever is talking.

## Guardrails (build-spec section 2) - enforced in code, not just docs

1. **Disclosure** - mandatory on personas, injected into every system prompt,
   burned into every rendered video as an on-screen label, appended to
   published text, and YouTube and Instagram uploads set the platform's own
   AI-content flag. Two-character videos disclose both characters.
2. **Mandatory human approval** - a hard status gate: `PENDING_APPROVAL` to
   `APPROVED` happens only through the approval endpoints; no auto-publish
   path exists. Retries and re-schedules only act on already-approved items.
3. **Own-channel only** - no forum-style content type exists; replies are
   generated only for the persona's own posts/DMs. Providers post only to
   the persona's connected account.
4. **No sockpuppet coordination** - campaign creation, reactivation and
   generation all reject an ACTIVE campaign on the same subject under a
   different persona (409 with explanation).
5. **WhatsApp opted-in only** - manual export only; no bulk-outreach surface.
6. **Political content policy** - for DEBUNK / CIVIC_MECHANICS /
   MEDIA_LITERACY campaigns the guardrail engine blocks advocacy phrasing,
   DEBUNK content is unapprovable without a primary-source citation, and
   every political item carries a standing reviewer warning to apply tests A
   and B.
7. **Learning-loop constraint** - mission campaign types are locked to
   CLARITY/COMPLETION optimization targets; the insight prompt forbids
   recommending engagement maximization for them.

**Section 7.1 conservative default:** DEBUNK campaigns cannot have automated
schedules and every generation requires a human-supplied `claimToDebunk`.

## Security notes

- File serving and the video pipeline only read URLs that resolve inside the
  storage root (`StorageAdapter.keyFromUrl`); operator-pasted external links
  are never fetched server-side.
- The OAuth callback is the only unauthenticated route besides `/health`; it
  is authenticated by its encrypted state parameter.
- Upload filenames are reduced to a safe character set and stored under a
  random prefix.
