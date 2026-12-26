// Copyright (c) 2026 Raahil Kulshreshtha

/** Thin API client. Token + base URL configurable in Settings (localStorage). */

export function apiConfig() {
  return {
    baseUrl: (localStorage.getItem('hype.apiUrl') ?? '/api').replace(/\/+$/, ''),
    token: localStorage.getItem('hype.apiToken') ?? 'change-me',
  };
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

// ---------- auth status (drives the "wrong token" banner in the layout) ----------

type Listener = () => void;
let unauthorized = false;
const authListeners = new Set<Listener>();

function setUnauthorized(value: boolean) {
  if (unauthorized === value) return;
  unauthorized = value;
  for (const listener of authListeners) listener();
}

/** External store: true after the API answered 401, false again after any success. */
export const authStatus = {
  subscribe(listener: Listener): () => void {
    authListeners.add(listener);
    return () => {
      authListeners.delete(listener);
    };
  },
  isUnauthorized: () => unauthorized,
};

// ---------- transport ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Turns an API error body ({ error, issues?, failures? }) into one readable line. */
function describeError(data: unknown, response: Response): string {
  if (response.status === 401) {
    return 'The API rejected the token (401 Unauthorized). Update the API token in Settings.';
  }
  if (isRecord(data)) {
    const base = typeof data.error === 'string' ? data.error : typeof data.message === 'string' ? data.message : null;
    const details: string[] = [];
    if (Array.isArray(data.issues)) {
      for (const issue of data.issues) {
        if (!isRecord(issue)) continue;
        const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
        const message = typeof issue.message === 'string' ? issue.message : 'invalid';
        details.push(path ? `${path}: ${message}` : message);
      }
    }
    if (Array.isArray(data.failures)) {
      for (const failure of data.failures) {
        if (!isRecord(failure)) continue;
        const where = [failure.platform, failure.contentType].filter((v) => typeof v === 'string').join(' ');
        const message = typeof failure.error === 'string' ? failure.error : 'failed';
        details.push(where ? `${where}: ${message}` : message);
      }
    }
    if (base || details.length) {
      return [base, details.join('; ')].filter(Boolean).join(' - ');
    }
  }
  const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  return response.status >= 500
    ? `${status}. The API did not return a readable answer; check that it is running.`
    : status;
}

async function send(
  method: string,
  path: string,
  options: { body?: BodyInit; contentType?: string } = {},
): Promise<Response> {
  const { baseUrl, token } = apiConfig();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.contentType ? { 'content-type': options.contentType } : {}),
      },
      ...(options.body !== undefined ? { body: options.body } : {}),
    });
  } catch {
    // fetch only rejects when the request never got an answer (API down, bad URL, offline).
    throw new ApiError(
      `Cannot reach the API at ${baseUrl}. Check that it is running and that the API URL in Settings is right.`,
      0,
    );
  }
  if (response.status === 401) setUnauthorized(true);
  else if (response.ok) setUnauthorized(false);
  return response;
}

async function fail(response: Response): Promise<never> {
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON body (proxy error page etc.): fall through to the status message.
  }
  throw new ApiError(describeError(data, response), response.status);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await send(
    method,
    path,
    body !== undefined ? { body: JSON.stringify(body), contentType: 'application/json' } : {},
  );
  if (!response.ok) return fail(response);
  const text = await response.text();
  if (!text) return null as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(
      `The API answered ${method} ${path.split('?')[0]} with something that is not JSON. Check the API URL in Settings.`,
      response.status,
    );
  }
}

export type UploadFolder =
  | 'persona-assets'
  | 'campaign-assets'
  | 'broll'
  | 'screen-recordings'
  | 'music'
  | 'thumbnails'
  | 'logos'
  | 'misc';

export interface UploadResult {
  key: string;
  url: string;
  size: number;
  contentType: string;
}

/**
 * The API hands JSON and plain-text request bodies to its built-in parsers,
 * which turn them into objects / strings instead of the raw bytes the upload
 * route needs. Those two types are sent as generic binary instead; the server
 * derives the stored content type from the file extension either way.
 */
function uploadContentType(file: File): string {
  const type = file.type.toLowerCase();
  if (!type || type.startsWith('application/json') || type.startsWith('text/plain')) {
    return 'application/octet-stream';
  }
  return file.type;
}

/** Path (relative to the API base) that serves a stored file; needs the bearer token. */
export function fileUrl(storedUrl: string): string {
  return `/files?url=${encodeURIComponent(storedUrl)}`;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
  /** Authenticated binary download (stored media cannot be linked directly). */
  blob: async (path: string): Promise<Blob> => {
    const response = await send('GET', path);
    if (!response.ok) return fail(response);
    return response.blob();
  },
  /** Raw-body upload: the request body is the file itself. */
  upload: async (file: File, folder: UploadFolder): Promise<UploadResult> => {
    const query = `filename=${encodeURIComponent(file.name)}&folder=${encodeURIComponent(folder)}`;
    const response = await send('POST', `/uploads?${query}`, {
      body: file,
      contentType: uploadContentType(file),
    });
    if (!response.ok) return fail(response);
    return (await response.json()) as UploadResult;
  },
};

// ---------- shapes (mirror the API responses we consume) ----------

export interface Persona {
  id: string;
  name: string;
  slug: string;
  status: string;
  personaType: string;
  description: string;
  backstory: string;
  worldview: string;
  speakingStyle: string;
  tone: string;
  humorStyle: string;
  disclosureText: string;
  defaultLanguage: string;
  memoryEnabled: boolean;
  voiceId: string | null;
  avatarId: string | null;
  cameraStyle: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /personas */
export interface PersonaListItem extends Persona {
  campaigns: { id: string; name: string; status: string }[];
  platformAccounts: { platform: string; handle: string; authStatus: string }[];
  assets: { id: string; type: string; url: string; isDefault: boolean }[];
  _count: { generatedContent: number; memories: number };
}

/** GET /personas/:id */
export interface PersonaDetail extends Persona {
  campaigns: Campaign[];
  platformAccounts: {
    id: string;
    platform: string;
    handle: string;
    authStatus: string;
    lastError: string | null;
  }[];
  assets: PersonaAsset[];
  memories: PersonaMemory[];
}

export interface PersonaAsset {
  id: string;
  personaId: string;
  type: string;
  name: string;
  url: string;
  s3Key: string | null;
  /** Untyped JSON column. */
  metadata: unknown;
  isDefault: boolean;
  createdAt: string;
}

export interface PersonaMemory {
  id: string;
  personaId: string;
  type: string;
  title: string;
  content: string;
  importance: number;
  source: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A platform account as the API returns it: never the token material. */
export interface PublicAccount {
  id: string;
  personaId: string;
  platform: string;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  authStatus: string;
  externalId: string | null;
  tokenExpiresAt: string | null;
  lastError: string | null;
  hasToken: boolean;
  canRefresh: boolean;
  createdAt: string;
  personaName: string;
  /** Products allowed to post through this account. */
  products: ProductRef[];
}

export interface ProductRef {
  id: string;
  name: string;
}

export interface Product {
  id: string;
  name: string;
  slug: string;
  status: string;
  description: string;
  url: string | null;
  targetAudience: string | null;
  mainMessage: string | null;
  brandVoice: string | null;
  facts: string[];
  bannedClaims: string[];
  bannedTopics: string[];
  /** Null means no limit. */
  monthlyBudgetUsd: number | null;
  waitlistEnabled: boolean;
  waitlistHeadline: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /products */
export interface ProductListItem extends Product {
  waitlistUrl: string;
  spentThisMonthUsd: number;
  campaignCount: number;
  activeCampaignCount: number;
  pendingApprovals: number;
  accountCount: number;
  signupCount: number;
}

/** GET /products/:id */
export interface ProductDetail extends Product {
  waitlistUrl: string;
  spentThisMonthUsd: number;
  signupCount: number;
  campaigns: CampaignListItem[];
  accounts: PublicAccount[];
}

export interface WaitlistSignup {
  id: string;
  email: string;
  consentText: string;
  createdAt: string;
}

/** GET /content/:id/destination */
export interface Destination {
  product: string | null;
  /** Null: approval writes an export bundle. */
  account: { handle: string; authStatus: string } | null;
  /** An account exists, but this product or campaign may not use it. */
  accountNotAllowed: boolean;
}

/** GET /oauth/platforms and settings.publishing.oauth */
export interface OAuthPlatformInfo {
  platform: string;
  configured: boolean;
  redirectUri: string;
}

export interface Campaign {
  id: string;
  personaId: string;
  productId: string | null;
  /** Kinds of post the campaign takes turns between; empty means no fixed kind. */
  formats: string[];
  /** Second character for debates and skits. */
  guestPersonaId: string | null;
  name: string;
  slug: string;
  status: string;
  campaignType: string;
  objective: string;
  subject: string | null;
  optimizationTarget: string;
  targetAudience: string | null;
  productName: string | null;
  productDescription: string | null;
  productUrl: string | null;
  directnessLevel: string;
  plugFrequency: string;
  plugPercentage: number | null;
  mainMessage: string | null;
  productLine: string | null;
  primaryKpi: string | null;
  secondaryKpis: string[];
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /campaigns */
export interface CampaignListItem extends Campaign {
  persona: { name: string; slug: string };
  /** Left out when the list already belongs to one product. */
  product?: ProductRef | null;
  schedules: Schedule[];
  _count: { generatedContent: number };
  /** Only items waiting on the operator (PENDING_APPROVAL / NEEDS_EDIT). */
  generatedContent: { id: string }[];
}

/** GET /campaigns/:id */
export interface CampaignDetail extends Campaign {
  persona: Persona;
  product: Product | null;
  /** Accounts picked for this campaign; empty means any its product may use. */
  accounts: { accountId: string }[];
  guardrailConfig: GuardrailConfig | null;
  sources: CampaignSource[];
  schedules: Schedule[];
}

export interface GuardrailConfig {
  id: string;
  campaignId: string;
  allowedTopics: string[];
  bannedTopics: string[];
  allowedClaims: string[];
  bannedClaims: string[];
  requiredDisclosures: string[];
  wordsToAvoid: string[];
  /** Untyped JSON column: { allowCompetitorMentions, names }. */
  competitorRules: unknown;
  aggressionLevel: string;
}

export interface CampaignSource {
  id: string;
  campaignId: string;
  type: string;
  title: string;
  content: string | null;
  url: string | null;
  fileUrl: string | null;
  createdAt: string;
}

export interface Schedule {
  id: string;
  campaignId: string;
  platform: string;
  contentType: string;
  cadenceType: string;
  intervalMinutes: number | null;
  cronExpression: string | null;
  timezone: string;
  isActive: boolean;
  maxDailyCount: number | null;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  nextRunAt: string | null;
}

export interface ChecklistItem {
  label: string;
  passed: boolean;
  detail?: string | null;
}

export interface GuardrailResult {
  passed: boolean;
  riskScore: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  warnings: string[];
  blockers: string[];
  requiredEdits: string[];
  checklist: ChecklistItem[];
}

export interface VideoAsset {
  id: string;
  generatedContentId: string;
  status: string;
  /** Untyped JSON: the storyboard captured at generation time. */
  storyboardJson: unknown;
  voiceUrl: string | null;
  avatarVideoUrl: string | null;
  brollUrls: string[];
  finalVideoUrl: string | null;
  thumbnailUrl: string | null;
  subtitlesUrl: string | null;
  provider: string | null;
  error: string | null;
  durationSec: number | null;
  costUsd: number | null;
  /** Untyped JSON: providers used, per-stage costs, render warnings. */
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: string;
  generatedContentId: string;
  status: string;
  requestedVia: string | null;
  approvedByUserId: string | null;
  action: string | null;
  rejectionReason: string | null;
  editInstruction: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  createdAt: string;
}

export interface PublishedPostRow {
  id: string;
  generatedContentId: string;
  platform: string;
  platformPostId: string;
  platformUrl: string | null;
  publishedAt: string;
  status: string;
}

export interface ContentItem {
  id: string;
  personaId: string;
  campaignId: string;
  platform: string;
  contentType: string;
  format: string | null;
  status: string;
  title: string | null;
  hook: string | null;
  script: string | null;
  caption: string | null;
  bodyText: string | null;
  hashtags: string[];
  cta: string | null;
  /** Untyped JSON from the generation pipeline (whyThisShouldWork etc.). */
  generationMetadata: unknown;
  sourceCitations: string[];
  riskScore: number | null;
  guardrailResult: GuardrailResult | null;
  scheduledFor: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  persona?: { name: string };
  /** Second character, in debates and skits only. */
  guestPersona?: { id: string; name: string; disclosureText?: string } | null;
  campaign?: { name: string; product?: ProductRef | null };
  videoAsset?: VideoAsset | null;
  approvals?: Approval[];
  publishedPost?: PublishedPostRow | null;
}

/** GET /approvals/:id */
export interface ContentDetail extends ContentItem {
  /** The AI label exactly as it is published, covering both characters if there are two. */
  disclosureText: string;
  persona: Persona;
  campaign: Campaign & { guardrailConfig: GuardrailConfig | null };
  videoAsset: VideoAsset | null;
  approvals: Approval[];
}

/** POST /generation/run/:campaignId and POST /approvals/:id/regenerate */
export interface GenerationResult {
  content: ContentItem;
  guardrails: GuardrailResult;
}

/** POST /publish/:contentId */
export interface PublishResult {
  published: PublishedPostRow;
  provider: string;
}

export interface MetricsSnapshot {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  engagementRate: number;
  missionMetric: number | null;
  capturedAt: string;
}

export interface Insight {
  id: string;
  personaId: string;
  campaignId: string | null;
  insight: string;
  evidence: string;
  confidence: number;
  actionRecommendation: string;
  createdAt: string;
  campaign?: { name: string } | null;
  persona?: { name: string };
}

/** GET /campaigns/:id/analytics */
export interface CampaignAnalytics {
  totals: { views: number; likes: number; comments: number; shares: number };
  posts: (PublishedPostRow & {
    snapshots: MetricsSnapshot[];
    generatedContent: { contentType: string; hook: string | null; title: string | null };
  })[];
  insights: Insight[];
}

export interface Totals {
  posts: number;
  withMetrics: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  engagementRate: number;
}

export interface BreakdownRow extends Totals {
  key: string;
  label: string;
}

export interface PostSummary {
  id: string;
  contentId: string;
  hook: string;
  platform: string;
  publishedVia: string;
  platformUrl: string | null;
  contentType: string;
  persona: string;
  campaign: string;
  publishedAt: string;
  views: number;
  engagementRate: number;
  missionMetric: number | null;
}

export interface QueueCounts {
  waiting: number;
  active: number;
  failed: number;
}

export interface QueueStatus {
  driver: string;
  counts: Record<string, QueueCounts> | null;
}

export interface JobLog {
  id: string;
  jobName: string;
  jobId: string | null;
  personaId: string | null;
  campaignId: string | null;
  contentId: string | null;
  provider: string | null;
  status: string;
  durationMs: number | null;
  costUsd: number | null;
  error: string | null;
  createdAt: string;
}

/** GET /dashboard */
export interface DashboardData {
  counts: {
    pendingApprovals: number;
    needsEdit: number;
    scheduledToday: number;
    videosGenerated: number;
    postsPublished: number;
    activePersonas: number;
    activeCampaigns: number;
    failedJobs24h: number;
    failedPublishes: number;
  };
  totals: Totals;
  topPlatform: string | null;
  bestHook: PostSummary | null;
  activePersonas: { id: string; name: string; personaType: string }[];
  nextGenerations: {
    id: string;
    campaignId: string;
    campaign: string;
    persona: string;
    platform: string;
    contentType: string;
    nextRunAt: string | null;
  }[];
  recentPublished: PostSummary[];
  topContent: PostSummary[];
  latestInsights: Insight[];
  failedJobs: JobLog[];
  queue: QueueStatus | null;
}

/** GET /analytics/overview */
export interface AnalyticsOverview {
  totals: Totals;
  byPlatform: BreakdownRow[];
  byCampaign: BreakdownRow[];
  byContentType: BreakdownRow[];
  bestHooks: PostSummary[];
  worstHooks: PostSummary[];
  bestPostingHours: (Totals & { hourUtc: number })[];
  topVideos: PostSummary[];
  topTextPosts: PostSummary[];
  insights: Insight[];
}

/** GET /analytics/costs */
export interface CostReport {
  totalUsd: number;
  categories: Record<string, number>;
  byJob: { jobName: string; costUsd: number }[];
  byCampaign: { id: string; name: string; costUsd: number }[];
  byPersona: { id: string; name: string; costUsd: number }[];
  publishedPosts: number;
  costPerPublishedPostUsd: number | null;
  totalViews: number;
  costPer1kViewsUsd: number | null;
}

/** POST /analytics/ingest */
export interface IngestResult {
  fetched: number;
  failed: number;
  skipped: number;
  scanned: number;
}

export type CalendarEventType =
  | 'GENERATION'
  | 'SCHEDULED_POST'
  | 'PUBLISHED'
  | 'FAILED_JOB'
  | 'CAMPAIGN_START'
  | 'CAMPAIGN_END';

export interface CalendarEvent {
  id: string;
  type: CalendarEventType;
  at: string;
  title: string;
  platform?: string;
  status?: string;
  contentId?: string;
  campaignId?: string;
  campaign?: string;
  persona?: string;
}

/** GET /calendar */
export interface CalendarData {
  from: string;
  to: string;
  events: CalendarEvent[];
}

/** GET /assets */
export interface LibraryAsset {
  id: string;
  kind: 'PERSONA_ASSET' | 'CAMPAIGN_SOURCE' | 'GENERATED_VIDEO';
  folder: string;
  type: string;
  name: string;
  url: string;
  thumbnailUrl?: string | null;
  owner: string;
  ownerId: string;
  isDefault: boolean;
  previewable: boolean;
  createdAt: string;
}

export interface VideoProviderStatus {
  name: string;
  available: boolean;
}

/** GET /settings/providers */
export interface ProviderHealth {
  pipeline: { reachable: boolean; provider: string; url: string };
  storage: { driver: string };
  notifications: { channels: string[] };
  queue: QueueStatus;
  /** Null when the API could not inspect the video providers. */
  video: {
    renderer: VideoProviderStatus;
    voice: VideoProviderStatus;
    /** Null when no avatar provider is configured. */
    avatar: VideoProviderStatus | null;
  } | null;
  publishing: {
    implemented: string[];
    manualOnly: string[];
    oauth: OAuthPlatformInfo[];
  };
}

export interface PersonaTemplate {
  key: string;
  label: string;
  summary: string;
  values: {
    name: string;
    personaType: string;
    description: string;
    backstory: string;
    worldview: string;
    speakingStyle: string;
    tone: string;
    humorStyle: string;
    disclosureText: string;
    cameraStyle: string;
  };
  memories: { type: string; title: string; content: string; importance: number }[];
}

export interface CampaignTemplate {
  key: string;
  label: string;
  summary: string;
  values: {
    name: string;
    campaignType: string;
    objective: string;
    subject: string;
    targetAudience: string;
    productName: string;
    productDescription: string;
    productUrl: string;
    directnessLevel: string;
    plugFrequency: string;
    plugPercentage?: number;
    mainMessage: string;
    productLine: string;
    optimizationTarget?: string;
  };
  guardrails: {
    allowedTopics: string[];
    bannedTopics: string[];
    allowedClaims: string[];
    bannedClaims: string[];
    wordsToAvoid: string[];
  };
  schedules: {
    platform: string;
    contentType: string;
    cadenceType: 'CRON' | 'INTERVAL';
    cronExpression?: string;
    intervalMinutes?: number;
    maxDailyCount?: number;
  }[];
}

/** GET /templates */
export interface Templates {
  personas: PersonaTemplate[];
  campaigns: CampaignTemplate[];
}
