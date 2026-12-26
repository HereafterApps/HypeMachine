# HypeMachine - Credentials and Environment Settings

Everything the system reads from the environment. Values live in the root
`.env` file (not committed); `.env.example` holds the same list with
comments. The values below are the local-development defaults. No real
third-party credentials are stored in this repository yet: every provider
key is blank, which makes the system fall back to its keyless behavior.

## Local development defaults

| Setting | Value |
|---|---|
| `DATABASE_URL` | `postgresql://hype@127.0.0.1:54329/hype_machine` (private cluster from `pnpm dev:infra`, trust auth, no password) |
| `QUEUE_DRIVER` | `inline` |
| `REDIS_URL` | `redis://127.0.0.1:63790` (only used with `QUEUE_DRIVER=bullmq`) |
| `API_PORT` | `3001` |
| `API_TOKEN` | `change-me` |
| `API_PUBLIC_URL` | `http://localhost:3001` |
| `PIPELINE_URL` | `http://127.0.0.1:8300` |
| `PIPELINE_TOKEN` | `dev-pipeline-token` |
| `LLM_PROVIDER` | `stub` |
| `STORAGE_DRIVER` | `local` |
| `STORAGE_LOCAL_DIR` | `./storage` |
| `NOTIFY_CHANNELS` | `console` |
| `DASHBOARD_BASE_URL` | `http://localhost:3000` |
| `TOKEN_ENCRYPTION_KEY` | `dev-only-encryption-key-change-me` |
| Control panel API token (browser, Settings page) | `change-me` |

## Provider credentials (all currently unset)

| Setting | Used for | Where to get it |
|---|---|---|
| `ANTHROPIC_API_KEY` | Real content generation (`LLM_PROVIDER=anthropic`) | console.anthropic.com |
| `ANTHROPIC_MODEL` | Model id (default `claude-opus-4-8`) | - |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | Voice for rendered videos | elevenlabs.io |
| `HEYGEN_API_KEY`, `HEYGEN_AVATAR_ID`, `HEYGEN_VOICE_ID` | Talking avatar for rendered videos | heygen.com |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | Automatic YouTube Shorts upload and metrics | Google Cloud console, OAuth client (Web application), YouTube Data API v3 enabled |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | Automatic X posts and metrics | developer.x.com, OAuth 2.0 Web App |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Automatic LinkedIn text posts | linkedin.com/developers, "Share on LinkedIn" product |
| `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET`, `INSTAGRAM_LOGIN_CONFIG_ID` | Automatic Instagram Reels and metrics | developers.facebook.com, business app with Facebook Login for Business (steps in `setup.md`) |
| `DISCORD_WEBHOOK_URL` | Approval notifications in Discord | Discord channel settings, Integrations, Webhooks |
| `SES_REGION`, `NOTIFY_EMAIL_FROM`, `NOTIFY_EMAIL_TO` | Approval notifications by email | AWS SES |
| `S3_BUCKET`, `S3_REGION`, `S3_PREFIX`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `STORAGE_DRIVER=s3` | AWS |

## OAuth redirect URIs to register

Built from `API_PUBLIC_URL`; the Settings page shows the exact values.

- `<API_PUBLIC_URL>/oauth/youtube/callback`
- `<API_PUBLIC_URL>/oauth/x/callback`
- `<API_PUBLIC_URL>/oauth/linkedin/callback`
- `<API_PUBLIC_URL>/oauth/instagram/callback`

## Where platform tokens live

Access and refresh tokens obtained through OAuth (or pasted on the Accounts
page), Telegram bot tokens and Discord channel webhook URLs are stored in the `PlatformAccount` table, encrypted with
AES-256-GCM using `TOKEN_ENCRYPTION_KEY`. Changing that key makes existing
stored tokens unreadable: accounts must then be reconnected.

## Before any non-local use

Replace `API_TOKEN`, `PIPELINE_TOKEN` and `TOKEN_ENCRYPTION_KEY` with strong
random values, and switch to `QUEUE_DRIVER=bullmq`.
