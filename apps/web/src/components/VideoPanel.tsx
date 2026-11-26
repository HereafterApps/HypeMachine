// Copyright (c) 2026 Raahil Kulshreshtha

import { api, type ContentItem } from '../api';
import { VIDEO_PENDING_STATUSES, VIDEO_STAGES } from '../lib/enums';
import { formatSeconds, formatUsd, label } from '../lib/format';
import { readRenderFacts } from '../lib/narrow';
import { AuthedMedia } from './AuthedMedia';
import { KeyValues, useAction } from './util';

/** Content statuses in which the API still allows a (re)render. */
const RENDERABLE: readonly string[] = ['DRAFT_GENERATED', 'PENDING_APPROVAL', 'NEEDS_EDIT'];

export function isVideoPending(item: ContentItem): boolean {
  return item.videoAsset != null && VIDEO_PENDING_STATUSES.includes(item.videoAsset.status);
}

/** Step indicator naming the stage a render is in. */
function RenderProgress({ status }: { status: string }) {
  const currentIndex = VIDEO_STAGES.findIndex((stage) => stage.status === status);
  return (
    <div className="render-progress" role="status">
      <div className="row">
        <span className="spinner" aria-hidden="true" />
        <strong>
          {status === 'PENDING'
            ? 'Video render is queued'
            : `Rendering video: ${VIDEO_STAGES[currentIndex]?.label ?? label(status)} stage`}
        </strong>
      </div>
      <ol className="stages">
        {VIDEO_STAGES.map((stage, index) => (
          <li
            key={stage.status}
            className={index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'todo'}
          >
            {stage.label}
          </li>
        ))}
      </ol>
      <div className="indeterminate" aria-hidden="true" />
      <p className="small muted">
        Approve stays disabled until the final video is ready. This view checks again every 5 seconds.
      </p>
    </div>
  );
}

/**
 * Everything about an item's video: player, thumbnail, render state, and the
 * retry / re-render controls. `compact` is the list version (lazy player, no
 * render facts).
 */
export function VideoPanel({
  item,
  onChanged,
  compact = false,
}: {
  item: ContentItem;
  onChanged: () => void;
  compact?: boolean;
}) {
  const action = useAction();
  const video = item.videoAsset;
  if (!video) return null;

  const canRender = RENDERABLE.includes(item.status);
  const render = (success: string) =>
    action
      .run(() => api.post<{ queued: boolean }>(`/content/${item.id}/video/render`), success)
      .then((result) => {
        if (result.ok) onChanged();
      });

  const feedback = (
    <>
      {action.error && (
        <div className="errbox" role="alert">
          {action.error}
        </div>
      )}
      {action.ok && <div className="okbox">{action.ok}</div>}
    </>
  );

  if (VIDEO_PENDING_STATUSES.includes(video.status)) {
    return (
      <div className="video-panel">
        <RenderProgress status={video.status} />
        {feedback}
      </div>
    );
  }

  if (video.status === 'FAILED') {
    return (
      <div className="video-panel">
        <div className="errbox" role="alert">
          <div className="box-title">Video render failed</div>
          {video.error ?? 'The renderer did not report a reason.'}
        </div>
        {canRender ? (
          <div className="row">
            <button type="button" disabled={action.busy} onClick={() => render('Render queued again.')}>
              {action.busy ? 'Queueing...' : 'Retry render'}
            </button>
            <span className="note">
              The storyboard is still available; approving now exports it for manual production.
            </span>
          </div>
        ) : (
          <p className="note">This item is {label(item.status)}, so its video can no longer be re-rendered.</p>
        )}
        {feedback}
      </div>
    );
  }

  if (video.status === 'STORYBOARD') {
    return (
      <div className="video-panel">
        <div className="infobox">
          <div className="box-title">Only the storyboard exists</div>
          No video renderer was available when this draft was generated, so there is no final video.
          Approving it exports the script and storyboard for manual production.
        </div>
        {canRender && (
          <div className="row">
            <button type="button" className="secondary" disabled={action.busy} onClick={() => render('Render queued.')}>
              {action.busy ? 'Queueing...' : 'Try rendering now'}
            </button>
            <span className="note">Works once ffmpeg is installed on the API host.</span>
          </div>
        )}
        {feedback}
      </div>
    );
  }

  // COMPLETE
  const facts = readRenderFacts(video);
  return (
    <div className="video-panel">
      {video.finalVideoUrl ? (
        <div className={compact ? 'media-pair compact' : 'media-pair'}>
          <div>
            {!compact && <div className="field-label">Final video</div>}
            <AuthedMedia
              url={video.finalVideoUrl}
              kind="video"
              className="media-video"
              autoLoad={!compact}
              loadLabel="Load video preview"
            />
          </div>
          {video.thumbnailUrl && (
            <div>
              {!compact && <div className="field-label">Thumbnail</div>}
              <AuthedMedia url={video.thumbnailUrl} kind="image" className="media-thumb" alt="Video thumbnail" />
            </div>
          )}
        </div>
      ) : (
        <div className="warnbox">The render finished but did not record a video file.</div>
      )}
      {!compact && (
        <>
          <KeyValues
            rows={[
              { label: 'Duration', value: formatSeconds(video.durationSec) },
              ...(facts.width && facts.height ? [{ label: 'Size', value: `${facts.width} x ${facts.height}` }] : []),
              ...facts.providers.map((p) => ({ label: `${p.label} provider`, value: p.value })),
              ...(facts.providers.length === 0 && video.provider
                ? [{ label: 'Provider', value: video.provider }]
                : []),
              { label: 'Render cost (approx.)', value: formatUsd(video.costUsd) },
              ...facts.costs
                .filter((c) => c.value > 0)
                .map((c) => ({ label: `${c.label} cost`, value: formatUsd(c.value) })),
            ]}
          />
          {facts.warnings.length > 0 && (
            <div className="warnbox">
              <div className="box-title">Render warnings</div>
              <ul className="plain-list">
                {facts.warnings.map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
          {canRender && (
            <div className="row">
              <button
                type="button"
                className="secondary"
                disabled={action.busy}
                onClick={() => render('Re-render queued.')}
              >
                {action.busy ? 'Queueing...' : 'Re-render video'}
              </button>
              <span className="note">Use after uploading new persona assets or b-roll.</span>
            </div>
          )}
        </>
      )}
      {feedback}
    </div>
  );
}
