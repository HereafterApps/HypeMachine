// Copyright (c) 2026 Raahil Kulshreshtha

import { stat } from 'node:fs/promises';
import { VideoPipelineError, type VideoStage } from './types.js';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

/** True when a spawn failed because the executable does not exist. */
export function isMissingBinary(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

/** False for a missing path; any other filesystem failure is rethrown. */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Passes pipeline errors through and tags anything else with the stage it happened in. */
export function asPipelineError(error: unknown, stage: VideoStage | 'SETUP'): VideoPipelineError {
  if (error instanceof VideoPipelineError) return error;
  return new VideoPipelineError(errorMessage(error), stage, false, { cause: error });
}
