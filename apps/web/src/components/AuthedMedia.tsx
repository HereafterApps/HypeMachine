// Copyright (c) 2026 Raahil Kulshreshtha
//
// Stored media is served by GET /files and needs the bearer token, so a plain
// <video src> / <img src> cannot load it. These components fetch the file
// with the authorization header and hand the browser a blob object URL.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, fileUrl } from '../api';
import { fileNameOf, isHttpUrl, isStoredUrl } from '../lib/format';
import { errorMessage, useAction } from './util';

export type MediaKind = 'video' | 'image' | 'audio';

function kindFromMime(mime: string): MediaKind | null {
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  return null;
}

const KIND_BY_EXTENSION: Record<string, MediaKind> = {
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
};

function kindFromUrl(url: string): MediaKind | null {
  const extension = fileNameOf(url).split('.').pop()?.toLowerCase() ?? '';
  return KIND_BY_EXTENSION[extension] ?? null;
}

type MediaState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; objectUrl: string; kind: MediaKind | null }
  | { status: 'error'; message: string };

export function AuthedMedia({
  url,
  kind,
  previewable,
  alt = '',
  className,
  autoLoad = true,
  loadLabel = 'Load preview',
  fallback,
}: {
  /** Shown instead of the loading / error / no-preview notes (small avatars have no room for text). */
  fallback?: ReactNode;
  /** Stored URL (file: or s3:) as the API returned it. */
  url: string | null | undefined;
  /** Force a renderer; otherwise it follows the file's content type. */
  kind?: MediaKind;
  /** The API's own verdict, when it gives one (GET /assets). */
  previewable?: boolean;
  alt?: string;
  className?: string;
  /** False shows a button first, so long lists do not download every video. */
  autoLoad?: boolean;
  loadLabel?: string;
}) {
  // Only files inside HypeMachine storage can be fetched through GET /files.
  const canPreview = Boolean(url) && (previewable ?? isStoredUrl(url));
  const [wanted, setWanted] = useState(autoLoad);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<MediaState>({ status: 'idle' });

  // Long lists (content queue, asset library) hold many previews: a file is
  // only fetched once its placeholder is on screen, or close to it.
  const holder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined' || fallback !== undefined);
  useEffect(() => {
    if (visible) return;
    const element = holder.current;
    if (!element) {
      // No placeholder is rendered in this state, so there is nothing to wait for.
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!url || !canPreview || !wanted || !visible) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ status: 'loading' });
    api
      .blob(fileUrl(url))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({
          status: 'ready',
          objectUrl,
          kind: kind ?? kindFromMime(blob.type) ?? kindFromUrl(url),
        });
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ status: 'error', message: errorMessage(e) });
      });
    return () => {
      // Runs on unmount and whenever the URL changes: free the blob.
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, canPreview, wanted, visible, kind, attempt]);

  const frame = `media${className ? ` ${className}` : ''}`;

  if (!url) return fallback ? <>{fallback}</> : null;
  if (fallback !== undefined && state.status !== 'ready') return <>{fallback}</>;

  if (!canPreview) {
    return (
      <div className={`${frame} media-note`}>
        <span>No preview: this file is not in HypeMachine storage.</span>
        {isHttpUrl(url) ? (
          <a href={url} target="_blank" rel="noreferrer">
            Open link
          </a>
        ) : (
          <span className="mono small">{url}</span>
        )}
      </div>
    );
  }

  if (!wanted) {
    return (
      <div className={`${frame} media-note`}>
        <button type="button" className="secondary" onClick={() => setWanted(true)}>
          {loadLabel}
        </button>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className={`${frame} media-note media-error`} role="alert">
        <span>Could not load the file: {state.message}</span>
        <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }

  if (state.status !== 'ready') {
    return (
      <div ref={holder} className={`${frame} media-note`} role="status">
        <span className="spinner" aria-hidden="true" />
        Loading preview...
      </div>
    );
  }

  if (state.kind === 'video') {
    return (
      <div className={frame}>
        <video controls preload="metadata" src={state.objectUrl} />
      </div>
    );
  }
  if (state.kind === 'image') {
    return (
      <div className={frame}>
        <img src={state.objectUrl} alt={alt} />
      </div>
    );
  }
  if (state.kind === 'audio') {
    return (
      <div className={`${frame} media-audio`}>
        <audio controls preload="metadata" src={state.objectUrl} />
      </div>
    );
  }
  return (
    <div className={`${frame} media-note`}>
      <span>This file type has no inline preview.</span>
      <a href={state.objectUrl} download={fileNameOf(url)}>
        Download {fileNameOf(url)}
      </a>
    </div>
  );
}

/** Saves a blob under a file name through a temporary link. */
function saveBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before freeing the blob.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

/** Downloads a stored file (authenticated) when clicked. */
export function DownloadButton({
  url,
  label,
  filename,
  className = 'secondary',
}: {
  url: string;
  label?: string;
  filename?: string;
  className?: string;
}) {
  const action = useAction();
  const name = filename ?? fileNameOf(url);

  if (!isStoredUrl(url)) {
    return isHttpUrl(url) ? (
      <a href={url} target="_blank" rel="noreferrer">
        {label ?? 'Open link'}
      </a>
    ) : (
      <span className="mono small">{url}</span>
    );
  }
  return (
    <span className="download">
      <button
        type="button"
        className={className}
        disabled={action.busy}
        onClick={() =>
          action.run(async () => {
            saveBlob(await api.blob(fileUrl(url)), name);
          })
        }
      >
        {action.busy ? 'Downloading...' : (label ?? `Download ${name}`)}
      </button>
      {action.error && <span className="inline-error">{action.error}</span>}
    </span>
  );
}
