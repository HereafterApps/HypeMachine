// Copyright (c) 2026 Raahil Kulshreshtha
//
// HeyGen talking-avatar provider. Written from the documented API shape
// (v2 generate, v1 status) and covered by mocked-fetch tests only.

import { fetchWithTimeout, isRetryableStatus, readErrorBody } from './http.js';
import {
  VideoPipelineError,
  type AspectRatio,
  type AvatarJobStatus,
  type AvatarProvider,
  type AvatarVideoRequest,
} from './types.js';

const HEYGEN_GENERATE_URL = 'https://api.heygen.com/v2/video/generate';
const HEYGEN_STATUS_URL = 'https://api.heygen.com/v1/video_status.get';

export type HeyGenResolution = 720 | 1080;

const DIMENSIONS: Record<HeyGenResolution, Record<AspectRatio, { width: number; height: number }>> = {
  720: {
    '9:16': { width: 720, height: 1280 },
    '16:9': { width: 1280, height: 720 },
    '1:1': { width: 720, height: 720 },
  },
  1080: {
    '9:16': { width: 1080, height: 1920 },
    '16:9': { width: 1920, height: 1080 },
    '1:1': { width: 1080, height: 1080 },
  },
};

export interface HeyGenOptions {
  apiKey?: string;
  defaultAvatarId?: string;
  defaultVoiceId?: string;
  fetchImpl?: typeof fetch;
  /**
   * Short side of the requested video. Default 720, which every HeyGen plan
   * accepts; 1080 needs a plan that allows it. The renderer scales either
   * to the final canvas.
   */
  resolution?: HeyGenResolution;
  requestTimeoutMs?: number;
}

/** Maps a HeyGen video status onto the pipeline's job states. */
export function mapHeyGenStatus(status: unknown): AvatarJobStatus {
  switch (String(status).toLowerCase()) {
    case 'completed':
      return 'complete';
    case 'failed':
      return 'failed';
    case 'pending':
    case 'waiting':
      return 'queued';
    default:
      // Unknown states keep the job polling until the pipeline's own timeout.
      return 'processing';
  }
}

function describeHeyGenError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const fields = error as { message?: unknown; detail?: unknown; code?: unknown };
    const text = [fields.message, fields.detail].filter((part) => typeof part === 'string' && part.length > 0);
    if (text.length > 0) return [...new Set(text)].join(' - ');
    return JSON.stringify(error);
  }
  return String(error);
}

export class HeyGenAvatarProvider implements AvatarProvider {
  readonly name = 'heygen';
  // Approximate. HeyGen bills plan credits (about one per minute of video);
  // what a credit costs in USD depends on the plan.
  readonly costPerMinuteUsd = 1.0;
  readonly defaultAvatarId: string | undefined;
  private readonly apiKey: string;
  private readonly defaultVoiceId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly resolution: HeyGenResolution;
  private readonly requestTimeoutMs: number;

  constructor(options: HeyGenOptions = {}) {
    this.apiKey = options.apiKey?.trim() ?? '';
    this.defaultAvatarId = options.defaultAvatarId?.trim() || undefined;
    this.defaultVoiceId = options.defaultVoiceId?.trim() ?? '';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.resolution = options.resolution ?? 720;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): HeyGenAvatarProvider {
    return new HeyGenAvatarProvider({
      apiKey: env.HEYGEN_API_KEY,
      defaultAvatarId: env.HEYGEN_AVATAR_ID,
      defaultVoiceId: env.HEYGEN_VOICE_ID,
    });
  }

  /** Configured means a key is present; the key itself is only proven by a request. */
  async isAvailable(): Promise<boolean> {
    return this.apiKey.length > 0;
  }

  /** Sends a JSON body with POST when one is given, otherwise a GET. */
  private async request(url: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.apiKey) {
      throw new VideoPipelineError('HeyGen is not configured: set HEYGEN_API_KEY.', 'AVATAR');
    }
    const headers: Record<string, string> = { 'X-Api-Key': this.apiKey, Accept: 'application/json' };
    const init: RequestInit = { method: 'GET', headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.method = 'POST';
      init.body = JSON.stringify(body);
    }
    const response = await fetchWithTimeout(this.fetchImpl, url, init, {
      timeoutMs: this.requestTimeoutMs,
      stage: 'AVATAR',
      label: 'HeyGen',
    });
    if (!response.ok) {
      throw new VideoPipelineError(
        `HeyGen returned HTTP ${response.status}: ${await readErrorBody(response)}`,
        'AVATAR',
        isRetryableStatus(response.status),
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new VideoPipelineError('HeyGen returned a response that is not JSON.', 'AVATAR', false, { cause: error });
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new VideoPipelineError('HeyGen returned an unexpected response shape.', 'AVATAR');
    }
    return payload as Record<string, unknown>;
  }

  async createVideo(input: AvatarVideoRequest): Promise<{ jobId: string; status: AvatarJobStatus }> {
    const avatarId = input.avatarId.trim() || this.defaultAvatarId;
    if (!avatarId) {
      throw new VideoPipelineError('No HeyGen avatar id: pass avatarId or set HEYGEN_AVATAR_ID.', 'AVATAR');
    }

    let voice: Record<string, unknown>;
    if (input.audioUrl) {
      voice = { type: 'audio', audio_url: input.audioUrl };
    } else if (input.script) {
      const voiceId = input.voiceId?.trim() || this.defaultVoiceId;
      if (!voiceId) {
        throw new VideoPipelineError('No HeyGen voice id for a text script: set HEYGEN_VOICE_ID.', 'AVATAR');
      }
      voice = { type: 'text', input_text: input.script, voice_id: voiceId };
    } else {
      throw new VideoPipelineError('HeyGen needs either a script or an audio URL.', 'AVATAR');
    }

    const videoInput: Record<string, unknown> = {
      character: { type: 'avatar', avatar_id: avatarId, avatar_style: 'normal' },
      voice,
    };
    // HeyGen takes a hex colour or a hosted image; anything else is left to its default.
    if (input.background && /^#[0-9a-f]{6}$/i.test(input.background)) {
      videoInput.background = { type: 'color', value: input.background };
    } else if (input.background && /^https?:\/\//i.test(input.background)) {
      videoInput.background = { type: 'image', url: input.background };
    }

    const body: Record<string, unknown> = {
      video_inputs: [videoInput],
      dimension: DIMENSIONS[this.resolution][input.aspectRatio],
    };
    if (input.callbackUrl) body.callback_url = input.callbackUrl;

    const payload = await this.request(HEYGEN_GENERATE_URL, body);
    if (payload.error) {
      throw new VideoPipelineError(`HeyGen rejected the video: ${describeHeyGenError(payload.error)}`, 'AVATAR');
    }
    const videoId = (payload.data as { video_id?: unknown } | null | undefined)?.video_id;
    if (typeof videoId !== 'string' || videoId.length === 0) {
      throw new VideoPipelineError('HeyGen did not return a video id.', 'AVATAR');
    }
    return { jobId: videoId, status: 'queued' };
  }

  async getVideo(jobId: string): Promise<{ status: AvatarJobStatus; videoUrl?: string; error?: string }> {
    const payload = await this.request(`${HEYGEN_STATUS_URL}?video_id=${encodeURIComponent(jobId)}`);
    const data = payload.data as { status?: unknown; video_url?: unknown; error?: unknown } | null | undefined;
    if (!data || data.status === undefined) {
      throw new VideoPipelineError(`HeyGen status response has no data: ${describeHeyGenError(payload)}`, 'AVATAR');
    }
    const status = mapHeyGenStatus(data.status);
    if (status === 'failed') {
      return { status, error: data.error ? describeHeyGenError(data.error) : 'HeyGen reported a failure without details' };
    }
    if (status === 'complete') {
      return typeof data.video_url === 'string' && data.video_url.length > 0
        ? { status, videoUrl: data.video_url }
        : { status };
    }
    return { status };
  }
}
