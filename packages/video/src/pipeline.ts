// Copyright (c) 2026 Raahil Kulshreshtha
//
// VideoPipeline: script and storyboard in, finished MP4 out. Voice, avatar
// and render providers are injected so each can be swapped or faked.

import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { estimateSpeechSeconds, toSrt } from './captions.js';
import { createMediaProbe, type MediaInfo, type MediaProbe } from './media.js';
import {
  buildVideoTimeline,
  canvasFor,
  isImagePath,
  planBrollOverlays,
  speakerCuts,
  type DialogueTurn,
} from './timeline.js';
import {
  VideoPipelineError,
  type AspectRatio,
  type AvatarProvider,
  type ProduceDialogue,
  type ProduceInput,
  type ProduceResult,
  type RenderProvider,
  type TimelineBase,
  type VideoStage,
  type VoiceProvider,
  type VoiceRequest,
  type VoiceResult,
} from './types.js';
import { asPipelineError, collapseWhitespace, errorMessage, isFile, sleep } from './util.js';
import { SilentVoiceProvider } from './voice.js';

export interface VideoPipelineOptions {
  voice: VoiceProvider;
  avatar?: AvatarProvider | null;
  renderer: RenderProvider;
  /** Default 10 seconds. */
  avatarPollIntervalMs?: number;
  /** Default 10 minutes. */
  avatarTimeoutMs?: number;
  /** Used to download the finished avatar video. */
  fetchImpl?: typeof fetch;
  /** Inspects the downloaded avatar video. Defaults to ffprobe. */
  probe?: MediaProbe;
}

const SHORTS_MAX_SECONDS = 180;
// MP3 durations are estimates; a short tail keeps the last syllable from being clipped.
const VOICE_TAIL_SECONDS = 0.3;
/** Breath between two characters' turns. */
const TURN_GAP_SECONDS = 0.2;
const AVATAR_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const AVATAR_FILE = 'avatar.mp4';
const SUBTITLES_FILE = 'subtitles.srt';

interface AvatarOutcome {
  /** Local file, or null when no usable avatar video was obtained. */
  videoPath: string | null;
  info: MediaInfo | null;
  /** The provider finished the job, so it is billed even if the download failed. */
  completed: boolean;
}

const NO_AVATAR: AvatarOutcome = { videoPath: null, info: null, completed: false };

export class VideoPipeline {
  private readonly voice: VoiceProvider;
  private readonly avatar: AvatarProvider | null;
  private readonly renderer: RenderProvider;
  private readonly avatarPollIntervalMs: number;
  private readonly avatarTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly probe: MediaProbe;

  constructor(options: VideoPipelineOptions) {
    this.voice = options.voice;
    this.avatar = options.avatar ?? null;
    this.renderer = options.renderer;
    this.avatarPollIntervalMs = options.avatarPollIntervalMs ?? 10_000;
    this.avatarTimeoutMs = options.avatarTimeoutMs ?? 10 * 60 * 1000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.probe = options.probe ?? createMediaProbe();
  }

  /** True when the renderer can run; voice and avatar always have fallbacks. */
  isAvailable(): Promise<boolean> {
    return this.renderer.isAvailable();
  }

  async produce(input: ProduceInput): Promise<ProduceResult> {
    let stage: VideoStage | 'SETUP' = 'SETUP';
    const enter = async (next: VideoStage): Promise<void> => {
      stage = next;
      await input.onStage?.(next);
    };

    try {
      const warnings: string[] = [];
      const { dialogue } = input;
      const script = collapseWhitespace(dialogue ? dialogue.lines.map((l) => l.text).join(' ') : (input.script ?? ''));
      if (!script) throw new VideoPipelineError('The script is empty.', 'SETUP');
      const disclosureText = collapseWhitespace(input.disclosureText ?? '');
      if (!disclosureText) {
        throw new VideoPipelineError(
          'disclosureText is required: every video carries an AI disclosure label.',
          'SETUP',
        );
      }
      const aspectRatio: AspectRatio = input.aspectRatio ?? '9:16';
      canvasFor(aspectRatio);
      const workDir = resolve(input.workDir);
      const workDirStat = await stat(workDir).catch(() => null);
      if (!workDirStat?.isDirectory()) {
        throw new VideoPipelineError(`workDir is not an existing directory: ${workDir}`, 'SETUP');
      }
      // Checked before any paid provider runs.
      if (!(await this.renderer.isAvailable())) {
        throw new VideoPipelineError(
          `Video renderer "${this.renderer.name}" is not available. Install ffmpeg (or set FFMPEG_PATH) and use VIDEO_RENDERER=ffmpeg.`,
          'SETUP',
        );
      }

      await enter('VOICE');
      const spoken = dialogue ? await this.generateDialogue(dialogue, workDir, warnings) : null;
      const voice = spoken?.voice ?? (await this.generateVoice({ text: script, voiceId: input.voiceId, outDir: workDir }, warnings));

      let avatarOutcome = NO_AVATAR;
      let avatarName: string | null = null;
      const avatar = this.avatar;
      if (avatar && dialogue) {
        warnings.push(`Two-character videos use each character's picture; the ${avatar.name} talking avatar was not used.`);
      } else if (avatar) {
        const avatarId = input.avatarId?.trim() || avatar.defaultAvatarId?.trim() || '';
        if (!(await avatar.isAvailable())) {
          warnings.push(`Avatar provider "${avatar.name}" is not available; used a still image instead.`);
        } else if (!avatarId) {
          warnings.push(`Avatar provider "${avatar.name}" has no avatar id to use; used a still image instead.`);
        } else {
          await enter('AVATAR');
          avatarOutcome = await this.produceAvatar(avatar, avatarId, script, aspectRatio, workDir, warnings);
        }
      }

      await enter('BROLL');
      const assets = input.assets ?? {};
      // An asset that is missing or unreadable is dropped with a warning here,
      // so one bad upload cannot fail the whole render later.
      const usable = async (
        path: string | undefined,
        label: string,
        needs: 'picture' | 'sound',
      ): Promise<string | null> => {
        if (!path) return null;
        const absolute = resolve(path);
        if (!(await isFile(absolute))) {
          warnings.push(`${label} not found and ignored: ${absolute}`);
          return null;
        }
        let info: MediaInfo | null;
        try {
          info = await this.probe(absolute);
        } catch (error) {
          warnings.push(`${label} is not readable media and was ignored: ${errorMessage(error)}`);
          return null;
        }
        // Without ffprobe (null) the file is passed on and the renderer decides.
        if (info && !(needs === 'picture' ? info.hasVideo : info.hasAudio)) {
          warnings.push(`${label} has no ${needs} in it and was ignored: ${absolute}`);
          return null;
        }
        return absolute;
      };
      const hostImage = await usable(dialogue?.speakers[0].imagePath, `Picture of ${dialogue?.speakers[0].name}`, 'picture');
      const guestImage = await usable(dialogue?.speakers[1].imagePath, `Picture of ${dialogue?.speakers[1].name}`, 'picture');
      // Both or neither: one face must not stay on screen while the other talks.
      const bothPictured = hostImage !== null && guestImage !== null;
      if (dialogue && !bothPictured) {
        warnings.push('Both characters need a face picture to be shown talking; the video uses a plain background instead.');
      }
      const faceImage = dialogue
        ? bothPictured
          ? hostImage
          : null
        : await usable(assets.faceImagePath, 'Face image', 'picture');
      const backgroundImage = await usable(assets.backgroundImagePath, 'Background image', 'picture');
      const stillImage = faceImage ?? backgroundImage;
      const musicPath = await usable(assets.musicPath, 'Music track', 'sound');
      const logoPath = await usable(assets.logoPath, 'Logo', 'picture');
      const brollFiles: string[] = [];
      // Callers match brollUsed against the exact strings they passed in.
      const callerPath = new Map<string, string>();
      for (const path of assets.brollPaths ?? []) {
        const found = await usable(path, 'B-roll file', 'picture');
        if (found) {
          brollFiles.push(found);
          callerPath.set(found, path);
        }
      }

      // Decide the base layer, the audio source and the length they imply.
      let base: TimelineBase = { kind: 'background' };
      let useBaseAudio = false;
      let speechSec = voice.durationSec;
      let durationSec = voice.audioPath || spoken?.turns.some((turn) => turn.audioPath) ? voice.durationSec + VOICE_TAIL_SECONDS : voice.durationSec;
      if (avatarOutcome.videoPath && avatar) {
        avatarName = avatar.name;
        if (avatarOutcome.info?.hasAudio) {
          // The avatar's lips follow the audio the avatar provider generated,
          // so that track has to be the voiceover or the mouth drifts.
          base = { kind: 'video', path: avatarOutcome.videoPath, loop: false };
          useBaseAudio = true;
          speechSec = avatarOutcome.info.durationSec ?? speechSec;
          durationSec = speechSec;
          if (voice.audioPath) {
            warnings.push(
              `The ${avatar.name} video carries its own lip-synced voice, which is used as the voiceover; the ${voice.provider} track was not used.`,
            );
          }
        } else {
          base = { kind: 'video', path: avatarOutcome.videoPath, loop: true };
          warnings.push(
            avatarOutcome.info
              ? `The ${avatar.name} video has no audio track; the ${voice.provider} voiceover plays over it and lip sync is not guaranteed.`
              : `ffprobe was not found, so the ${avatar.name} video could not be inspected; the ${voice.provider} voiceover plays over it and lip sync is not guaranteed.`,
          );
        }
      } else if (stillImage) {
        // A persona "look" may be a short clip rather than a photo: play it on a loop.
        base = isImagePath(stillImage)
          ? { kind: 'image', path: stillImage }
          : { kind: 'video', path: stillImage, loop: true };
      }

      const broll = planBrollOverlays(input.storyboard?.brollPlan, brollFiles, durationSec);
      warnings.push(...broll.warnings);

      await enter('RENDERING');
      const timeline = buildVideoTimeline({
        aspectRatio,
        durationSec,
        speechDurationSec: speechSec,
        script,
        disclosureText,
        base,
        turns: spoken?.turns,
        // Product footage goes on top of whoever is talking.
        overlays: [
          ...(spoken && bothPictured && guestImage ? speakerCuts(spoken.turns, guestImage, durationSec) : []),
          ...broll.overlays,
        ],
        voicePath: voice.audioPath,
        useBaseAudio,
        musicPath,
        logoPath,
      });
      const subtitlesPath = join(workDir, SUBTITLES_FILE);
      await writeFile(subtitlesPath, toSrt(timeline.captions), 'utf8');
      const thumbnailTitle = collapseWhitespace(input.title ?? '') || collapseWhitespace(input.hook ?? '') || undefined;
      const render = await this.renderer.render({ timeline, outDir: workDir, thumbnailTitle });
      warnings.push(...render.warnings);

      if (render.durationSec > SHORTS_MAX_SECONDS) {
        warnings.push(
          `The video is ${render.durationSec.toFixed(1)}s long; YouTube Shorts accepts at most ${SHORTS_MAX_SECONDS}s.`,
        );
      }

      const avatarSeconds = avatarOutcome.info?.durationSec ?? render.durationSec;
      const avatarUsd = avatar && avatarOutcome.completed ? (avatarSeconds / 60) * avatar.costPerMinuteUsd : 0;
      return {
        videoPath: render.videoPath,
        thumbnailPath: render.thumbnailPath,
        subtitlesPath,
        voicePath: voice.audioPath,
        avatarVideoPath: avatarOutcome.videoPath,
        brollUsed: broll.used.map((path) => callerPath.get(path) ?? path),
        durationSec: render.durationSec,
        width: render.width,
        height: render.height,
        providers: { voice: voice.provider, avatar: avatarName, renderer: this.renderer.name },
        costs: {
          voiceUsd: voice.costUsd,
          avatarUsd,
          renderUsd: render.costUsd,
          totalUsd: voice.costUsd + avatarUsd + render.costUsd,
        },
        warnings,
      };
    } catch (error) {
      throw asPipelineError(error, stage);
    }
  }

  /**
   * An unavailable voice provider degrades to a silent video with a warning.
   * A provider that is available but fails stops the run: the caller either
   * retries (transient) or has a configuration problem to fix.
   */
  private async generateVoice(request: VoiceRequest, warnings: string[]): Promise<VoiceResult> {
    let provider = this.voice;
    if (!(await provider.isAvailable())) {
      warnings.push(`Voice provider "${provider.name}" is not available; the video was produced without a voiceover.`);
      provider = new SilentVoiceProvider();
    }
    const result = await provider.generate(request);
    warnings.push(...(result.warnings ?? []));

    if (result.audioPath !== null && !(await isFile(result.audioPath))) {
      throw new VideoPipelineError(
        `Voice provider "${result.provider}" reported an audio file that does not exist: ${result.audioPath}`,
        'VOICE',
      );
    }
    if (!Number.isFinite(result.durationSec) || result.durationSec <= 0) {
      const estimated = estimateSpeechSeconds(request.text);
      warnings.push(
        `Voice provider "${result.provider}" reported no usable duration; estimated ${estimated}s from the script.`,
      );
      return { ...result, durationSec: estimated };
    }
    return result;
  }

  /** Speaks a two-character script turn by turn and places the turns one after another. */
  private async generateDialogue(
    dialogue: ProduceDialogue,
    workDir: string,
    warnings: string[],
  ): Promise<{ voice: VoiceResult; turns: DialogueTurn[] }> {
    const [host, guest] = dialogue.speakers;
    const turns: DialogueTurn[] = [];
    const notes = new Set<string>();
    const providers = new Set<string>();
    let costUsd = 0;
    let clock = 0;
    for (const [position, line] of dialogue.lines.entries()) {
      // Providers use fixed file names, so each turn gets its own folder.
      const outDir = join(workDir, `turn-${position + 1}`);
      await mkdir(outDir, { recursive: true });
      const speaker = dialogue.speakers[line.speaker];
      const lineNotes: string[] = [];
      const result = await this.generateVoice(
        { text: line.text, voiceId: speaker.voiceId, alternate: line.speaker === 1, outDir },
        lineNotes,
      );
      // The same note would otherwise repeat for every turn.
      for (const note of lineNotes) notes.add(note);
      providers.add(result.provider);
      costUsd += result.costUsd;
      turns.push({
        speaker: line.speaker,
        name: speaker.name,
        text: line.text,
        startSec: clock,
        endSec: clock + result.durationSec,
        audioPath: result.audioPath,
      });
      clock += result.durationSec + TURN_GAP_SECONDS;
    }
    if (providers.has('elevenlabs') && (host.voiceId ?? '') === (guest.voiceId ?? '')) {
      notes.add(`${host.name} and ${guest.name} have the same voice; set a voice id on each character.`);
    }
    warnings.push(...notes);
    return {
      voice: {
        audioPath: null,
        durationSec: turns[turns.length - 1]?.endSec ?? 0,
        provider: [...providers].join('+'),
        costUsd,
      },
      turns,
    };
  }

  /**
   * Runs the avatar job to a local file. Nothing in here is fatal: every
   * failure becomes a warning and the caller falls back to a still image.
   */
  private async produceAvatar(
    provider: AvatarProvider,
    avatarId: string,
    script: string,
    aspectRatio: AspectRatio,
    workDir: string,
    warnings: string[],
  ): Promise<AvatarOutcome> {
    const giveUp = (reason: string, completed = false): AvatarOutcome => {
      warnings.push(`Avatar video from "${provider.name}" was not used: ${reason}. A still image was used instead.`);
      return { ...NO_AVATAR, completed };
    };

    // The voice id is deliberately not forwarded: ids belong to the voice
    // provider's namespace, and the avatar provider has its own default voice.
    let jobId: string;
    try {
      const job = await provider.createVideo({ avatarId, script, aspectRatio });
      if (job.status === 'failed') return giveUp('the job failed as soon as it was created');
      jobId = job.jobId;
    } catch (error) {
      return giveUp(`the job could not be created (${errorMessage(error)})`);
    }

    const deadline = Date.now() + this.avatarTimeoutMs;
    let videoUrl: string | undefined;
    let lastPollError = '';
    for (;;) {
      try {
        const state = await provider.getVideo(jobId);
        if (state.status === 'failed') return giveUp(`the job failed (${state.error ?? 'no reason given'})`);
        if (state.status === 'complete') {
          if (!state.videoUrl) return giveUp('the job completed without a video URL', true);
          videoUrl = state.videoUrl;
          break;
        }
      } catch (error) {
        // A transient status error is worth another poll; anything else is not.
        if (!(error instanceof VideoPipelineError && error.retryable)) {
          return giveUp(`its status could not be read (${errorMessage(error)})`);
        }
        lastPollError = errorMessage(error);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return giveUp(
          `job ${jobId} did not finish within ${this.avatarTimeoutMs} ms` +
            (lastPollError ? ` (last status error: ${lastPollError})` : '') +
            '; it may still complete and be billed by the provider',
        );
      }
      await sleep(Math.min(this.avatarPollIntervalMs, remaining));
    }

    const videoPath = join(workDir, AVATAR_FILE);
    try {
      const protocol = new URL(videoUrl).protocol;
      if (protocol !== 'https:' && protocol !== 'http:') {
        return giveUp(`the video URL uses an unsupported scheme (${protocol})`, true);
      }
      const fetchImpl = this.fetchImpl;
      const response = await fetchImpl(videoUrl, { signal: AbortSignal.timeout(AVATAR_DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) return giveUp(`downloading it returned HTTP ${response.status}`, true);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) return giveUp('the downloaded file was empty', true);
      await writeFile(videoPath, bytes);
    } catch (error) {
      return giveUp(`it could not be downloaded (${errorMessage(error)})`, true);
    }

    let info: MediaInfo | null;
    try {
      info = await this.probe(videoPath);
    } catch (error) {
      return giveUp(`the downloaded file is not a readable video (${errorMessage(error)})`, true);
    }
    if (info && !info.hasVideo) return giveUp('the downloaded file has no video stream', true);
    return { videoPath, info, completed: true };
  }
}
