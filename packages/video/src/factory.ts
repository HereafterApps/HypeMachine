// Copyright (c) 2026 Raahil Kulshreshtha
//
// Provider selection from environment variables.

import { HeyGenAvatarProvider } from './avatar.js';
import { FfmpegRenderer } from './ffmpeg-renderer.js';
import { createMediaProbe, resolveFfprobePath } from './media.js';
import { VideoPipeline } from './pipeline.js';
import {
  VideoPipelineError,
  type AvatarProvider,
  type RenderProvider,
  type RenderResult,
  type VoiceProvider,
} from './types.js';
import {
  ElevenLabsVoiceProvider,
  FallbackVoiceProvider,
  SilentVoiceProvider,
  SystemTtsVoiceProvider,
} from './voice.js';

/** Stand-in for VIDEO_RENDERER=none: video production is switched off. */
export class DisabledRenderer implements RenderProvider {
  readonly name = 'none';

  async isAvailable(): Promise<boolean> {
    return false;
  }

  async render(): Promise<RenderResult> {
    throw new VideoPipelineError('Video rendering is disabled (VIDEO_RENDERER=none).', 'SETUP');
  }
}

export interface VideoProviders {
  voice: VoiceProvider;
  avatar: AvatarProvider | null;
  renderer: RenderProvider;
}

function setting(env: NodeJS.ProcessEnv, key: string): string {
  return env[key]?.trim().toLowerCase() || 'auto';
}

function unknownSetting(key: string, value: string, allowed: string): VideoPipelineError {
  return new VideoPipelineError(`Unknown ${key} "${value}" (expected ${allowed}).`, 'SETUP');
}

/** Resolves VIDEO_RENDERER, VOICE_PROVIDER and AVATAR_PROVIDER into provider instances. */
export function selectVideoProviders(env: NodeJS.ProcessEnv = process.env): VideoProviders {
  const probe = createMediaProbe(resolveFfprobePath(env));

  const rendererSetting = setting(env, 'VIDEO_RENDERER');
  let renderer: RenderProvider;
  if (rendererSetting === 'auto' || rendererSetting === 'ffmpeg') renderer = new FfmpegRenderer({ env });
  else if (rendererSetting === 'none') renderer = new DisabledRenderer();
  else throw unknownSetting('VIDEO_RENDERER', rendererSetting, 'auto, ffmpeg or none');

  const elevenLabs = (): VoiceProvider =>
    new ElevenLabsVoiceProvider({
      apiKey: env.ELEVENLABS_API_KEY,
      defaultVoiceId: env.ELEVENLABS_VOICE_ID,
      modelId: env.ELEVENLABS_MODEL_ID,
      probe,
    });
  const voiceSetting = setting(env, 'VOICE_PROVIDER');
  let voice: VoiceProvider;
  if (voiceSetting === 'auto') {
    voice = env.ELEVENLABS_API_KEY?.trim()
      ? elevenLabs()
      : new FallbackVoiceProvider([new SystemTtsVoiceProvider({ probe }), new SilentVoiceProvider()]);
  } else if (voiceSetting === 'elevenlabs') voice = elevenLabs();
  else if (voiceSetting === 'system') voice = new SystemTtsVoiceProvider({ probe });
  else if (voiceSetting === 'silent') voice = new SilentVoiceProvider();
  else throw unknownSetting('VOICE_PROVIDER', voiceSetting, 'auto, elevenlabs, system or silent');

  const avatarSetting = setting(env, 'AVATAR_PROVIDER');
  let avatar: AvatarProvider | null;
  if (avatarSetting === 'auto') avatar = env.HEYGEN_API_KEY?.trim() ? HeyGenAvatarProvider.fromEnv(env) : null;
  else if (avatarSetting === 'heygen') avatar = HeyGenAvatarProvider.fromEnv(env);
  else if (avatarSetting === 'none') avatar = null;
  else throw unknownSetting('AVATAR_PROVIDER', avatarSetting, 'auto, heygen or none');

  return { voice, avatar, renderer };
}

export function createVideoPipeline(env: NodeJS.ProcessEnv = process.env): VideoPipeline {
  return new VideoPipeline({
    ...selectVideoProviders(env),
    probe: createMediaProbe(resolveFfprobePath(env)),
  });
}

/** Which providers the environment selects and whether each can run right now. */
export async function describeVideoProviders(env: NodeJS.ProcessEnv = process.env): Promise<{
  renderer: { name: string; available: boolean };
  voice: { name: string; available: boolean };
  avatar: { name: string; available: boolean } | null;
}> {
  const { voice, avatar, renderer } = selectVideoProviders(env);
  // The auto chain reports the provider it would actually use.
  const activeVoice = voice instanceof FallbackVoiceProvider ? await voice.firstAvailable() : voice;
  return {
    renderer: { name: renderer.name, available: await renderer.isAvailable() },
    voice: activeVoice
      ? { name: activeVoice.name, available: await activeVoice.isAvailable() }
      : { name: voice.name, available: false },
    avatar: avatar ? { name: avatar.name, available: await avatar.isAvailable() } : null,
  };
}
