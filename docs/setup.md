# Setup

Runs on Windows, macOS and Linux. No Docker and no Redis are needed for local
development.

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 20 or newer | |
| pnpm | 10 | `npm install -g pnpm` |
| Python | 3.11 or newer | |
| uv | any recent | `pip install uv` (the scripts also find it as `python -m uv`) |
| PostgreSQL | 16 or newer | Only the server binaries are needed; the dev script runs its own private cluster |
| ffmpeg | 6 or newer | Optional. Needed to render short videos; without it they stay storyboards |
| Redis | 7 | Optional. Only for `QUEUE_DRIVER=bullmq` (production) |

## Quick start

```bash
pnpm install
cd apps/pipeline && uv sync && cd ../..
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env

pnpm dev:infra                # private Postgres on :54329, state in .dev-infra/
pnpm db:deploy                # apply migrations
pnpm db:seed                  # Professor Steve + GuidedGenius starter data

# three terminals
pnpm dev:pipeline             # Python pipeline on :8300 (LLM_PROVIDER=stub needs no key)
pnpm dev:api                  # API + job workers on :3001
pnpm dev:web                  # control panel on http://localhost:3000
```

Open http://localhost:3000. The default API token is `change-me` (Settings
page). Then: Personas, Campaigns, Generate Now, Approvals.

`pnpm dev:infra` finds PostgreSQL in the usual install locations
(`C:\Program Files\PostgreSQL\<version>\bin` on Windows). If yours is
elsewhere, set `HYPE_PGBIN` to its `bin` folder. `pnpm dev:infra:stop` stops
it; `pnpm dev:infra:status` shows what is running.

## Tests

```bash
pnpm typecheck
pnpm test                               # unit tests, all packages
cd apps/pipeline && uv run pytest       # pipeline service tests
pnpm test:integration                   # full end-to-end suite
```

The integration suite needs only `pnpm dev:infra`. It creates and migrates
its own database (`hype_machine_test`), so it never touches development
data. It starts the pipeline service itself, renders real videos when ffmpeg
is installed, and replaces the X / YouTube APIs with a local fake, so it
needs no accounts or keys.

## Environment variables

`.env.example` lists everything with comments. The ones that matter most:

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `QUEUE_DRIVER` | `inline` (jobs run inside the API, no Redis) or `bullmq` (Redis, durable) |
| `API_TOKEN` | Single-user bearer token |
| `API_PUBLIC_URL` | Public URL of the API; OAuth redirect URIs are built from it |
| `PIPELINE_URL` / `PIPELINE_TOKEN` | Where the API reaches the Python pipeline, and their shared token |
| `LLM_PROVIDER` | `stub` (deterministic, keyless) or `anthropic` |
| `ANTHROPIC_API_KEY` | Needed for `LLM_PROVIDER=anthropic` |
| `STORAGE_DRIVER` | `local` (default, `./storage`) or `s3` |
| `VIDEO_RENDERER`, `VOICE_PROVIDER`, `AVATAR_PROVIDER` | Video pipeline providers (all default to `auto`) |
| `ELEVENLABS_API_KEY`, `HEYGEN_API_KEY` | Optional paid voice and avatar providers |
| `YOUTUBE_CLIENT_ID/SECRET`, `X_CLIENT_ID/SECRET`, `LINKEDIN_CLIENT_ID/SECRET` | OAuth apps for automatic publishing |
| `NOTIFY_CHANNELS` | Comma-separated: `console`, `discord`, `email` |
| `TOKEN_ENCRYPTION_KEY` | Encrypts platform tokens at rest. Change it before storing real tokens |

## Real content generation

```bash
# .env, then restart `pnpm dev:pipeline`
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```

## Video rendering

With ffmpeg installed, every short video is rendered automatically after
generation: 1080x1920, burned-in captions, the persona's AI disclosure label,
a thumbnail and an .srt file. The reviewer approves the finished video.

- Voice: with no keys set, the operating system's built-in speech is used
  (Windows speech, macOS `say`, Linux `espeak-ng`), else the video is
  captions-only. Set `ELEVENLABS_API_KEY` (and a voice id on the persona or in
  `ELEVENLABS_VOICE_ID`) for a real voice.
- Avatar: set `HEYGEN_API_KEY` (and an avatar id on the persona or in
  `HEYGEN_AVATAR_ID`) for a talking avatar. Without it the base layer is the
  persona's face reference image.
- B-roll: upload screen recordings or images to the campaign (sources) or
  the persona (assets); they are cut in at the storyboard's timestamps.

## Automatic publishing (YouTube, X, LinkedIn, Instagram)

Without any setup, approved content is written to an export bundle under
`storage/exports/` for you to upload by hand. To publish automatically:

1. Create an OAuth app on the platform and register the redirect URI shown on
   the Settings page (`<API_PUBLIC_URL>/oauth/<platform>/callback`).
   - YouTube: Google Cloud project, YouTube Data API v3 enabled, OAuth client
     of type "Web application".
   - X: developer project with OAuth 2.0 enabled, type "Web App"
     (confidential client), read and write permission.
   - LinkedIn: app with the "Share on LinkedIn" product.
   - Instagram: see below.
2. Put the client id and secret in `.env` and restart the API.
3. On the Accounts page, press Connect and approve access, then tick the
   products that may post to the account.

### Instagram Reels

1. Make the Instagram account a business or creator account and link it to a
   Facebook Page you manage.
2. At developers.facebook.com create a business app and add Facebook Login for
   Business. Create a login configuration with a User access token and these
   permissions: `instagram_basic`, `instagram_content_publish`,
   `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement`.
3. Set `INSTAGRAM_CLIENT_ID` (App ID), `INSTAGRAM_CLIENT_SECRET` (App Secret)
   and `INSTAGRAM_LOGIN_CONFIG_ID` (the configuration's id).
4. Connect on the Accounts page and tick only the Page and Instagram account
   of that character.

Meta's docs require an HTTPS redirect address and mention no exception for
localhost, so connecting may only work once the API has an HTTPS address in
`API_PUBLIC_URL`. None of this has been tried with a real account yet.

### Telegram and Discord

They need no OAuth app, only a channel you own:

- Telegram: create a bot with @BotFather, add it to your channel as an admin,
  and paste the bot token and the channel name on the Accounts page.
- Discord: channel settings, Integrations, create a webhook, paste its URL.
  This is separate from `DISCORD_WEBHOOK_URL`, which only sends you alerts.

Neither reports view counts, so enter those by hand.

TikTok, Facebook, Threads and WhatsApp always use manual export:
automated posting there risks account bans, and WhatsApp is opted-in
broadcast only.

## Two-character videos

Tick Debate or Skit on a campaign and choose the second character. Give each
character a face picture, and for ElevenLabs a voice id each. Without
ElevenLabs the second character uses another voice installed on the computer.

## Waitlist page

Each product can show a sign-up page at `<API_PUBLIC_URL>/w/<product>`. It is
off by default and only reachable by others once the API is hosted.

## Upgrading an existing database

Back up first (`pg_dump -Fc`), then run `pnpm db:deploy`. The products
migration makes one product per product name found on existing campaigns and
clears campaign values that are identical, so they are inherited instead.

## Production notes

- Use `QUEUE_DRIVER=bullmq` with Redis so queued jobs survive restarts.
- Use `STORAGE_DRIVER=s3` (`pnpm add @aws-sdk/client-s3 --filter @hype/storage`).
- Email notifications need `pnpm add @aws-sdk/client-ses --filter @hype/notifications`.
- Set strong values for `API_TOKEN`, `PIPELINE_TOKEN` and `TOKEN_ENCRYPTION_KEY`.
- Apply migrations with `pnpm db:deploy`.
