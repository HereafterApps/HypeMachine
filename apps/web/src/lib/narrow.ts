// Copyright (c) 2026 Raahil Kulshreshtha
//
// Narrowing helpers for the few API fields that are untyped JSON columns
// (generation metadata, storyboards, render metadata, competitor rules).

import type { ContentItem, GuardrailConfig, VideoAsset } from '../api';

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export interface StoryboardView {
  visualDirection: string | null;
  cameraStyle: string | null;
  outfitSuggestion: string | null;
  thumbnailIdea: string | null;
  brollPlan: { timestamp: string; description: string; source: string }[];
}

/** The storyboard lives on the video asset; older items only carry it in the generation metadata. */
export function readStoryboard(item: ContentItem): StoryboardView | null {
  const source = asRecord(item.videoAsset?.storyboardJson) ?? asRecord(item.generationMetadata);
  if (!source) return null;
  const brollPlan = (Array.isArray(source.brollPlan) ? source.brollPlan : [])
    .map((shot) => asRecord(shot))
    .filter((shot): shot is Record<string, unknown> => shot !== null)
    .map((shot) => ({
      timestamp: asString(shot.timestamp) ?? '',
      description: asString(shot.description) ?? '',
      source: asString(shot.source) ?? '',
    }))
    .filter((shot) => shot.description !== '');
  const view: StoryboardView = {
    visualDirection: asString(source.visualDirection),
    cameraStyle: asString(source.cameraStyle),
    outfitSuggestion: asString(source.outfitSuggestion),
    thumbnailIdea: asString(source.thumbnailIdea),
    brollPlan,
  };
  const empty =
    !view.visualDirection && !view.cameraStyle && !view.outfitSuggestion && !view.thumbnailIdea && brollPlan.length === 0;
  return empty ? null : view;
}

export function readWhyThisShouldWork(item: ContentItem): string | null {
  return asString(asRecord(item.generationMetadata)?.whyThisShouldWork);
}

export interface RenderFacts {
  providers: { label: string; value: string }[];
  costs: { label: string; value: number }[];
  warnings: string[];
  width: number | null;
  height: number | null;
}

export function readRenderFacts(video: VideoAsset): RenderFacts {
  const meta = asRecord(video.metadata);
  const providers = asRecord(meta?.providers);
  const costs = asRecord(meta?.costs);
  const providerRows: { label: string; value: string }[] = [];
  for (const [key, name] of [
    ['renderer', 'Renderer'],
    ['voice', 'Voice'],
    ['avatar', 'Avatar'],
  ] as const) {
    const value = asString(providers?.[key]);
    if (value) providerRows.push({ label: name, value });
  }
  const costRows: { label: string; value: number }[] = [];
  for (const [key, name] of [
    ['voiceUsd', 'Voice'],
    ['avatarUsd', 'Avatar'],
    ['renderUsd', 'Render'],
  ] as const) {
    const value = asNumber(costs?.[key]);
    if (value != null) costRows.push({ label: name, value });
  }
  return {
    providers: providerRows,
    costs: costRows,
    warnings: asStringArray(meta?.warnings),
    width: asNumber(meta?.width),
    height: asNumber(meta?.height),
  };
}

export function readCompetitorRules(config: GuardrailConfig | null | undefined): {
  allowCompetitorMentions: boolean;
  names: string[];
} {
  const rules = asRecord(config?.competitorRules);
  return {
    allowCompetitorMentions: rules?.allowCompetitorMentions === true,
    names: asStringArray(rules?.names),
  };
}
