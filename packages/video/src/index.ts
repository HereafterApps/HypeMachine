// Copyright (c) 2026 Raahil Kulshreshtha
//
// @hype/video: turns a script and storyboard into a finished vertical MP4
// with voiceover, optional talking avatar, b-roll, burned-in captions and a
// persistent AI disclosure label.

export * from './types.js';
export { buildCaptionCues, estimateSpeechSeconds, parseTimestampRange, toSrt, type CaptionOptions } from './captions.js';
export {
  buildVideoTimeline,
  canvasFor,
  isImagePath,
  planBrollOverlays,
  speakerCuts,
  VIDEO_FPS,
  type BrollPlan,
  type DialogueTurn,
  type TimelineInput,
} from './timeline.js';
export {
  createMediaProbe,
  probeMedia,
  resolveFfmpegPath,
  resolveFfprobePath,
  type MediaInfo,
  type MediaProbe,
} from './media.js';
export {
  ElevenLabsVoiceProvider,
  FallbackVoiceProvider,
  SilentVoiceProvider,
  SystemTtsVoiceProvider,
  type ElevenLabsOptions,
  type SystemTtsOptions,
} from './voice.js';
export { HeyGenAvatarProvider, mapHeyGenStatus, type HeyGenOptions, type HeyGenResolution } from './avatar.js';
export {
  buildRenderPlan,
  FfmpegRenderer,
  THUMBNAIL_FILE,
  VIDEO_FILE,
  type FfmpegRendererOptions,
  type RenderPlan,
  type RenderPlanOptions,
} from './ffmpeg-renderer.js';
export { VideoPipeline, type VideoPipelineOptions } from './pipeline.js';
export {
  createVideoPipeline,
  describeVideoProviders,
  DisabledRenderer,
  selectVideoProviders,
  type VideoProviders,
} from './factory.js';
