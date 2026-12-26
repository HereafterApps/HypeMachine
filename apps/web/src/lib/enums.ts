// Copyright (c) 2026 Raahil Kulshreshtha
//
// Enum values the control panel offers in forms and filters. They mirror
// packages/core/src/enums.ts; the web app has no dependency on that package,
// so keep both in sync when a value is added.

export const PERSONA_TYPES = [
  'VIRTUAL_INFLUENCER',
  'BRAND_MASCOT',
  'CARTOON',
  'PUPPET',
  'EXPERT',
  'PROFESSOR',
  'FOUNDER_AVATAR',
  'FACELESS_CHANNEL',
  'SATIRICAL_CHARACTER',
  'CUSTOM',
] as const;

export const MEMORY_TYPES = [
  'BACKSTORY',
  'OPINION',
  'HABIT',
  'RECURRING_JOKE',
  'PAST_POST',
  'AUDIENCE_REACTION',
  'CAMPAIGN_LEARNING',
  'VISUAL_DETAIL',
  'BANNED_BEHAVIOR',
  'SUCCESSFUL_HOOK',
  'FAILED_HOOK',
] as const;

export const ASSET_TYPES = [
  'FACE_REFERENCE',
  'AVATAR_LOOK',
  'VOICE_SAMPLE',
  'ROOM_BACKGROUND',
  'OUTFIT',
  'INTRO',
  'OUTRO',
  'MUSIC',
  'CAPTION_STYLE',
  'LOGO',
  'BROLL',
  'SCREEN_RECORDING',
  'THUMBNAIL_STYLE',
] as const;

export const CAMERA_STYLES = [
  'WEBCAM_DESK',
  'PHONE_SELFIE',
  'PODCAST_SETUP',
  'OUTDOOR_WALKING',
  'STUDIO',
  'GREENSCREEN',
  'CUSTOM',
] as const;

/** The first four are the canonical types; the rest are legacy values the API still accepts. */
export const CAMPAIGN_TYPES = [
  'PRODUCT_HYPE',
  'EDUCATION',
  'DEBUNK',
  'CIVIC_MECHANICS',
  'APP_PROMOTION',
  'BRAND_AWARENESS',
  'PRODUCT_LAUNCH',
  'TREND_PROMOTION',
  'MEDIA_LITERACY',
  'EXPLAINER',
  'COMMUNITY_BUILDING',
  'CUSTOM',
] as const;

/** Mission types must not optimize for raw reach / engagement (build-spec section 2.7). */
export const MISSION_CAMPAIGN_TYPES: readonly string[] = ['DEBUNK', 'CIVIC_MECHANICS', 'MEDIA_LITERACY'];
export const MISSION_OPTIMIZATION_TARGETS = ['CLARITY', 'COMPLETION'] as const;
export const OPTIMIZATION_TARGETS = ['REACH', 'ENGAGEMENT', 'CLICKS', 'CLARITY', 'COMPLETION'] as const;

export const DIRECTNESS_LEVELS = ['VERY_SUBTLE', 'SUBTLE', 'CASUAL', 'DIRECT', 'HARD_CTA'] as const;

export const PLUG_FREQUENCIES = [
  'EVERY_POST',
  'MOST_POSTS',
  'HALF_POSTS',
  'WHEN_NATURAL',
  'OCCASIONAL',
  'RARE',
  'CUSTOM_PERCENTAGE',
] as const;

export const SOURCE_TYPES = [
  'PRODUCT_DOC',
  'BRAND_GUIDELINES',
  'WEBSITE_COPY',
  'APP_SCREENSHOT',
  'APP_VIDEO',
  'USER_NOTE',
  'COMPETITOR',
  'CLAIM_BANK',
  'FAQ',
  'CUSTOM',
] as const;

export const AGGRESSION_LEVELS = ['SOFT', 'NORMAL', 'SPICY', 'CONTRARIAN', 'AGGRESSIVE_BUT_SAFE'] as const;

/** Every platform value the API knows (used by filters). */
export const PLATFORMS = [
  'YOUTUBE',
  'TIKTOK',
  'INSTAGRAM',
  'FACEBOOK',
  'X',
  'THREADS',
  'LINKEDIN',
  'WHATSAPP',
  'DISCORD',
  'TELEGRAM',
  'MANUAL_EXPORT',
] as const;

/** Platforms with an automatic (OAuth + API) connection. */
export const OAUTH_PLATFORMS = ['YOUTUBE', 'INSTAGRAM', 'X', 'LINKEDIN'] as const;
/** Own channels that post through a bot token (Telegram) or a webhook (Discord). */
export const CHANNEL_PLATFORMS = ['TELEGRAM', 'DISCORD'] as const;
/** Everything that can post on its own once an account is linked. */
export const AUTO_PLATFORMS = [...OAUTH_PLATFORMS, ...CHANNEL_PLATFORMS] as const;
/** Platforms that are deliberately manual-export only. */
export const MANUAL_ONLY_PLATFORMS = ['TIKTOK', 'FACEBOOK', 'THREADS', 'WHATSAPP'] as const;
/** Destinations a schedule or one-off generation can target. */
export const TARGET_PLATFORMS = [...AUTO_PLATFORMS, ...MANUAL_ONLY_PLATFORMS, 'MANUAL_EXPORT'] as const;

export const CONTENT_TYPES = [
  'SHORT_VIDEO',
  'TEXT_POST',
  'THREAD',
  'IMAGE_CAROUSEL',
  'REPLY',
  'DM_REPLY',
  'WHATSAPP_MESSAGE',
] as const;

/** IMAGE_CAROUSEL is left out: the API rejects it (no image provider is configured). */
export const GENERATE_CONTENT_TYPES = [
  'SHORT_VIDEO',
  'TEXT_POST',
  'THREAD',
  'REPLY',
  'DM_REPLY',
  'WHATSAPP_MESSAGE',
] as const;
/** Replies need a comment to answer, so they cannot run on a cadence. */
export const SCHEDULE_CONTENT_TYPES = ['SHORT_VIDEO', 'TEXT_POST', 'THREAD', 'WHATSAPP_MESSAGE'] as const;
export const REPLY_CONTENT_TYPES: readonly string[] = ['REPLY', 'DM_REPLY', 'WHATSAPP_MESSAGE'];

/** Kinds of post a campaign takes turns between. */
export const CAMPAIGN_FORMATS = ['CHARACTER_SHOW', 'EXPLAINER', 'QA', 'STORY', 'DEBATE', 'SKIT'] as const;
/** Two characters in one short video. */
export const DUO_FORMATS: readonly string[] = ['DEBATE', 'SKIT'];
/** The countdown planner picks the last two by itself. */
export const CONTENT_FORMATS = [...CAMPAIGN_FORMATS, 'TEASER', 'LAUNCH'] as const;
export const COUNTDOWN_CONTENT_TYPES = ['SHORT_VIDEO', 'TEXT_POST', 'THREAD'] as const;

export const CONTENT_STATUSES = [
  'DRAFT_GENERATED',
  'PENDING_APPROVAL',
  'NEEDS_EDIT',
  'APPROVED',
  'SCHEDULED',
  'PUBLISHING',
  'PUBLISHED',
  'FAILED',
  'REJECTED',
  'ARCHIVED',
] as const;

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;

/** Regenerate quick actions the approval workflow accepts (product-plan section 11.5). */
export const REGENERATE_ACTIONS = [
  { action: 'REGENERATE', label: 'Regenerate' },
  { action: 'MAKE_FUNNIER', label: 'Make funnier' },
  { action: 'MAKE_SHORTER', label: 'Make shorter' },
  { action: 'MAKE_MORE_SUBTLE', label: 'Make more subtle' },
  { action: 'MAKE_MORE_DIRECT', label: 'Make more direct' },
  { action: 'CHANGE_HOOK', label: 'Change hook' },
  { action: 'CHANGE_CTA', label: 'Change CTA' },
  { action: 'CHANGE_VISUAL_STYLE', label: 'Change visual style' },
] as const;

/** Queued or rendering: approval has to wait for the final video. */
export const VIDEO_PENDING_STATUSES: readonly string[] = ['PENDING', 'VOICE', 'AVATAR', 'BROLL', 'RENDERING'];

export const VIDEO_STAGES = [
  { status: 'PENDING', label: 'Queued' },
  { status: 'VOICE', label: 'Voice' },
  { status: 'AVATAR', label: 'Avatar' },
  { status: 'BROLL', label: 'B-roll' },
  { status: 'RENDERING', label: 'Rendering' },
] as const;

export const UPLOAD_FOLDERS = [
  'persona-assets',
  'campaign-assets',
  'broll',
  'screen-recordings',
  'music',
  'thumbnails',
  'logos',
  'misc',
] as const;
