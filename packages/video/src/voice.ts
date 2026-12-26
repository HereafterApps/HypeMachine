// Copyright (c) 2026 Raahil Kulshreshtha
//
// Voice providers: ElevenLabs (paid, best quality), the operating system's
// speech synthesizer (free, offline), and a silent placeholder that supplies
// timing only. FallbackVoiceProvider chains them for keyless development.

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { estimateSpeechSeconds } from './captions.js';
import { fetchWithTimeout, isRetryableStatus, readErrorBody } from './http.js';
import { createMediaProbe, wavDurationSec, type MediaInfo, type MediaProbe } from './media.js';
import { runProcess, tailLines } from './process.js';
import { VideoPipelineError, type VoiceProvider, type VoiceRequest, type VoiceResult } from './types.js';
import { clamp, errorMessage, isMissingBinary } from './util.js';

/**
 * Length of a generated audio file: ffprobe when installed, then the WAV
 * header, then an estimate from the text.
 */
async function measureAudioSeconds(
  audioPath: string,
  probe: MediaProbe,
  request: VoiceRequest,
  providerName: string,
): Promise<number> {
  let info: MediaInfo | null;
  try {
    info = await probe(audioPath);
  } catch (error) {
    // The renderer could not read this file either; fail here with a clear cause.
    throw new VideoPipelineError(
      `${providerName} produced audio that cannot be read: ${errorMessage(error)}`,
      'VOICE',
      true,
      { cause: error },
    );
  }
  if (info?.durationSec) return info.durationSec;
  if (audioPath.toLowerCase().endsWith('.wav')) {
    const fromHeader = await wavDurationSec(audioPath);
    if (fromHeader && fromHeader > 0) return fromHeader;
  }
  return estimateSpeechSeconds(request.text, request.speed);
}

// --------------------------------------------------------------- silent

/** No audio at all: reports how long the script would take to speak. */
export class SilentVoiceProvider implements VoiceProvider {
  readonly name = 'silent';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async generate(input: VoiceRequest): Promise<VoiceResult> {
    return {
      audioPath: null,
      durationSec: estimateSpeechSeconds(input.text, input.speed),
      provider: this.name,
      costUsd: 0,
    };
  }
}

// ----------------------------------------------------------- system TTS

export interface SystemTtsOptions {
  /** Defaults to the current platform. */
  platform?: NodeJS.Platform;
  /** Installed OS voice to use instead of the system default. */
  voiceName?: string;
  probe?: MediaProbe;
  timeoutMs?: number;
}

const POWERSHELL = 'powershell.exe';
const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

// Fixed scripts: the text and every path travel through environment
// variables and a UTF-8 file, so nothing user-supplied is parsed as code.
const WINDOWS_PROBE_SCRIPT =
  "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Speech; " +
  '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' +
  'try { if (@($synth.GetInstalledVoices() | Where-Object { $_.Enabled }).Count -lt 1) { exit 3 } } ' +
  'finally { $synth.Dispose() }';

const WINDOWS_SPEAK_SCRIPT =
  "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Speech; " +
  '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' +
  'try { ' +
  'if ($env:HYPE_TTS_VOICE) { $synth.SelectVoice($env:HYPE_TTS_VOICE) }; ' +
  // The second character of a dialogue takes any other installed voice.
  "if ($env:HYPE_TTS_ALTERNATE -eq '1') { $first = $synth.Voice.Name; " +
  '$other = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Name -ne $first })[0]; ' +
  "if ($other) { $synth.SelectVoice($other.VoiceInfo.Name) } else { Write-Output 'only-one-voice' } }; " +
  '$synth.Rate = [int]$env:HYPE_TTS_RATE; ' +
  '$synth.SetOutputToWaveFile($env:HYPE_TTS_OUT); ' +
  '$synth.Speak([System.IO.File]::ReadAllText($env:HYPE_TTS_TEXT, [System.Text.Encoding]::UTF8)) ' +
  '} finally { $synth.Dispose() }';

const DEFAULT_WORDS_PER_MINUTE = 175;

interface TtsCommand {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  audioFile: string;
}

/**
 * Free offline speech through the OS: System.Speech on Windows, `say` on
 * macOS, espeak-ng or espeak on Linux. Voice ids from other providers mean
 * nothing here, so `voiceId` is ignored in favour of `voiceName`.
 */
export class SystemTtsVoiceProvider implements VoiceProvider {
  readonly name = 'system-tts';
  private readonly platform: NodeJS.Platform;
  private readonly voiceName: string | undefined;
  private readonly probe: MediaProbe;
  private readonly timeoutMs: number;
  /** Resolved engine binary, or null when none works. Probed once. */
  private engine: Promise<string | null> | undefined;

  constructor(options: SystemTtsOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.voiceName = options.voiceName?.trim() || undefined;
    this.probe = options.probe ?? createMediaProbe();
    this.timeoutMs = options.timeoutMs ?? 120_000;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.resolveEngine()) !== null;
  }

  private resolveEngine(): Promise<string | null> {
    this.engine ??= this.probeEngine();
    return this.engine;
  }

  private async probeEngine(): Promise<string | null> {
    const candidates: Array<{ command: string; args: string[] }> =
      this.platform === 'win32'
        ? [{ command: POWERSHELL, args: [...POWERSHELL_ARGS, WINDOWS_PROBE_SCRIPT] }]
        : this.platform === 'darwin'
          ? [{ command: 'say', args: ['-v', '?'] }]
          : this.platform === 'linux'
            ? [
                { command: 'espeak-ng', args: ['--version'] },
                { command: 'espeak', args: ['--version'] },
              ]
            : [];
    for (const candidate of candidates) {
      try {
        const result = await runProcess(candidate.command, candidate.args, { timeoutMs: 20_000 });
        if (result.code === 0) return candidate.command;
      } catch (error) {
        // A missing binary just means this engine is not installed.
        if (!isMissingBinary(error)) throw error;
      }
    }
    return null;
  }

  private buildCommand(
    engine: string,
    textFile: string,
    outDir: string,
    speed: number,
    alternate: boolean,
  ): TtsCommand {
    const wordsPerMinute = String(Math.round(DEFAULT_WORDS_PER_MINUTE * speed));
    if (this.platform === 'win32') {
      const audioFile = join(outDir, 'voice.wav');
      // SAPI rate runs from -10 to 10 on a log scale where 10 is about triple speed.
      const rate = clamp(Math.round((10 * Math.log(speed)) / Math.log(3)), -10, 10);
      return {
        command: engine,
        args: [...POWERSHELL_ARGS, WINDOWS_SPEAK_SCRIPT],
        env: {
          ...process.env,
          HYPE_TTS_TEXT: textFile,
          HYPE_TTS_OUT: audioFile,
          HYPE_TTS_RATE: String(rate),
          HYPE_TTS_VOICE: this.voiceName ?? '',
          HYPE_TTS_ALTERNATE: alternate ? '1' : '',
        },
        audioFile,
      };
    }
    if (this.platform === 'darwin') {
      const audioFile = join(outDir, 'voice.aiff');
      const args = ['-o', audioFile, '-f', textFile, '-r', wordsPerMinute];
      if (this.voiceName) args.push('-v', this.voiceName);
      return { command: engine, args, audioFile };
    }
    const audioFile = join(outDir, 'voice.wav');
    const args = ['-w', audioFile, '-f', textFile, '-s', wordsPerMinute];
    // "+f3" is one of espeak's built-in voice variants.
    if (alternate) args.push('-v', `${this.voiceName ?? 'en'}+f3`);
    else if (this.voiceName) args.push('-v', this.voiceName);
    return { command: engine, args, audioFile };
  }

  async generate(input: VoiceRequest): Promise<VoiceResult> {
    const engine = await this.resolveEngine();
    if (engine === null) {
      throw new VideoPipelineError(`No system speech engine is available on ${this.platform}.`, 'VOICE');
    }
    const speed = input.speed && input.speed > 0 ? input.speed : 1;
    // Kept in the work dir as an intermediate; the engine reads the script from it.
    const textFile = join(input.outDir, 'voice-input.txt');
    await writeFile(textFile, input.text, 'utf8');
    const plan = this.buildCommand(engine, textFile, input.outDir, speed, input.alternate ?? false);

    let result;
    try {
      result = await runProcess(plan.command, plan.args, { env: plan.env, timeoutMs: this.timeoutMs });
    } catch (error) {
      throw new VideoPipelineError(
        `System speech engine could not be started: ${errorMessage(error)}`,
        'VOICE',
        false,
        { cause: error },
      );
    }
    if (result.timedOut) {
      throw new VideoPipelineError(`System speech engine timed out after ${this.timeoutMs} ms.`, 'VOICE', true);
    }
    if (result.code !== 0) {
      throw new VideoPipelineError(
        `System speech engine exited with code ${result.code}: ${tailLines(result.stderr, 6) || 'no error output'}`,
        'VOICE',
      );
    }
    return {
      audioPath: plan.audioFile,
      durationSec: await measureAudioSeconds(plan.audioFile, this.probe, input, this.name),
      provider: this.name,
      costUsd: 0,
      // `say` has no fixed second voice to pick, so macOS is reported as well.
      ...(input.alternate && (this.platform === 'darwin' || result.stdout.includes('only-one-voice'))
        ? { warnings: ['Both characters use the same computer voice; install another one or set up ElevenLabs voices.'] }
        : {}),
    };
  }
}

// ----------------------------------------------------------- ElevenLabs

const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
const ELEVENLABS_DEFAULT_MODEL = 'eleven_multilingual_v2';
// Approximate list price; the real figure depends on the plan and model.
const ELEVENLABS_USD_PER_CHARACTER = 0.00003;

export interface ElevenLabsOptions {
  apiKey?: string;
  defaultVoiceId?: string;
  modelId?: string;
  fetchImpl?: typeof fetch;
  probe?: MediaProbe;
  requestTimeoutMs?: number;
}

export class ElevenLabsVoiceProvider implements VoiceProvider {
  readonly name = 'elevenlabs';
  private readonly apiKey: string;
  private readonly defaultVoiceId: string;
  private readonly modelId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly probe: MediaProbe;
  private readonly requestTimeoutMs: number;

  constructor(options: ElevenLabsOptions = {}) {
    this.apiKey = options.apiKey?.trim() ?? '';
    this.defaultVoiceId = options.defaultVoiceId?.trim() ?? '';
    this.modelId = options.modelId?.trim() || ELEVENLABS_DEFAULT_MODEL;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.probe = options.probe ?? createMediaProbe();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): ElevenLabsVoiceProvider {
    return new ElevenLabsVoiceProvider({
      apiKey: env.ELEVENLABS_API_KEY,
      defaultVoiceId: env.ELEVENLABS_VOICE_ID,
      modelId: env.ELEVENLABS_MODEL_ID,
    });
  }

  /** Configured means a key is present; the key itself is only proven by a request. */
  async isAvailable(): Promise<boolean> {
    return this.apiKey.length > 0;
  }

  async generate(input: VoiceRequest): Promise<VoiceResult> {
    if (!this.apiKey) {
      throw new VideoPipelineError('ElevenLabs is not configured: set ELEVENLABS_API_KEY.', 'VOICE');
    }
    const voiceId = input.voiceId?.trim() || this.defaultVoiceId;
    if (!voiceId) {
      throw new VideoPipelineError('No ElevenLabs voice id: pass voiceId or set ELEVENLABS_VOICE_ID.', 'VOICE');
    }

    // `style` is free text in our contract and ElevenLabs has no matching
    // input, so it is not sent. Other voice settings stay as stored on the voice.
    const body: Record<string, unknown> = { text: input.text, model_id: this.modelId };
    if (input.speed !== undefined && input.speed !== 1) {
      body.voice_settings = { speed: clamp(input.speed, 0.7, 1.2) };
    }

    const response = await fetchWithTimeout(
      this.fetchImpl,
      `${ELEVENLABS_URL}/${encodeURIComponent(voiceId)}`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': this.apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: this.requestTimeoutMs, stage: 'VOICE', label: 'ElevenLabs' },
    );
    if (!response.ok) {
      throw new VideoPipelineError(
        `ElevenLabs returned HTTP ${response.status}: ${await readErrorBody(response)}`,
        'VOICE',
        isRetryableStatus(response.status),
      );
    }

    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length === 0) {
      throw new VideoPipelineError('ElevenLabs returned an empty audio body.', 'VOICE', true);
    }
    const audioPath = join(input.outDir, 'voice.mp3');
    await writeFile(audioPath, audio);

    return {
      audioPath,
      durationSec: await measureAudioSeconds(audioPath, this.probe, input, this.name),
      provider: this.name,
      costUsd: input.text.length * ELEVENLABS_USD_PER_CHARACTER,
    };
  }
}

// ------------------------------------------------------------- fallback

/**
 * Tries providers in order and uses the first one that works. Why an earlier
 * provider was passed over is reported in the result's warnings.
 */
export class FallbackVoiceProvider implements VoiceProvider {
  readonly name = 'auto';

  constructor(private readonly providers: readonly VoiceProvider[]) {}

  /** The provider that would be used right now, or null when none is usable. */
  async firstAvailable(): Promise<VoiceProvider | null> {
    for (const provider of this.providers) {
      if (await provider.isAvailable()) return provider;
    }
    return null;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.firstAvailable()) !== null;
  }

  async generate(input: VoiceRequest): Promise<VoiceResult> {
    const skipped: string[] = [];
    for (const [position, provider] of this.providers.entries()) {
      if (!(await provider.isAvailable())) {
        skipped.push(`${provider.name} is not available`);
        continue;
      }
      try {
        const result = await provider.generate(input);
        const warnings = [...(result.warnings ?? [])];
        if (skipped.length > 0) warnings.unshift(`Voice fell back to "${provider.name}": ${skipped.join('; ')}.`);
        return warnings.length > 0 ? { ...result, warnings } : result;
      } catch (error) {
        const isLast = position === this.providers.length - 1;
        // A transient failure should be retried on the same provider, not papered over.
        if (isLast || (error instanceof VideoPipelineError && error.retryable)) throw error;
        skipped.push(`${provider.name} failed (${errorMessage(error)})`);
      }
    }
    throw new VideoPipelineError(
      `No voice provider is available: ${skipped.join('; ') || 'none configured'}.`,
      'VOICE',
    );
  }
}
