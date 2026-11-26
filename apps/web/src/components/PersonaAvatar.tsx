// Copyright (c) 2026 Raahil Kulshreshtha

import { initialsOf, isStoredUrl } from '../lib/format';
import { AuthedMedia } from './AuthedMedia';

/**
 * The image that represents a persona: its default face reference, else any
 * face reference, else an avatar look. Only files in storage can be shown.
 */
export function faceUrlOf(assets: { type: string; url: string; isDefault: boolean }[]): string | null {
  const stored = assets.filter((asset) => isStoredUrl(asset.url));
  const pick = (type: string) => {
    const ofType = stored.filter((asset) => asset.type === type);
    return ofType.find((asset) => asset.isDefault) ?? ofType[0];
  };
  return (pick('FACE_REFERENCE') ?? pick('AVATAR_LOOK'))?.url ?? null;
}

/** Round persona picture; falls back to initials when there is no image (or it fails to load). */
export function PersonaAvatar({ name, url, large = false }: { name: string; url: string | null; large?: boolean }) {
  const initials = (
    <div className={`avatar${large ? ' avatar-lg' : ''}`} aria-hidden="true">
      {initialsOf(name)}
    </div>
  );
  if (!url) return initials;
  return (
    <AuthedMedia
      url={url}
      kind="image"
      alt={`${name} face reference`}
      className={`avatar avatar-img${large ? ' avatar-lg' : ''}`}
      fallback={initials}
    />
  );
}
