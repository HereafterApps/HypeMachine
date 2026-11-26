// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type Approval, type ContentDetail, type ContentItem, type PublicAccount } from '../api';
import { ContentActions, type ActionOutcome } from '../components/ContentActions';
import { ExportBundle } from '../components/ExportBundle';
import { GuardrailBadge, GuardrailPanel } from '../components/GuardrailPanel';
import { VideoPanel, isVideoPending } from '../components/VideoPanel';
import {
  ErrorBox,
  Flash,
  KeyValues,
  Loading,
  PlatformBadge,
  RiskBadge,
  StatusBadge,
  useLoad,
  usePolling,
  type FlashMessage,
} from '../components/util';
import { MANUAL_ONLY_PLATFORMS, OAUTH_PLATFORMS } from '../lib/enums';
import {
  contentHeadline,
  formatDateTime,
  formatHandle,
  isHttpUrl,
  label,
  platformLabel,
  riskLevelOf,
} from '../lib/format';
import { asRecord, asString, readStoryboard, readWhyThisShouldWork } from '../lib/narrow';

/** Approval detail (product-plan section 6.9): the page notification links open. */
export function ApprovalDetailPage() {
  const { id } = useParams<{ id: string }>();
  // Remount per item so no form state leaks from one draft to its replacement.
  return <ApprovalDetail key={id} id={id ?? ''} />;
}

/** Where an approved item will go, in plain words. */
function destinationNote(item: ContentDetail, accounts: PublicAccount[] | null): string {
  const platform = platformLabel(item.platform);
  if (item.platform === 'MANUAL_EXPORT') {
    return 'Approval writes an export bundle that you upload by hand.';
  }
  const mine = accounts?.filter((account) => account.platform === item.platform) ?? [];
  if ((MANUAL_ONLY_PLATFORMS as readonly string[]).includes(item.platform)) {
    const handle = mine[0]?.handle;
    return `Automated posting to ${platform} is deliberately not supported. Approval writes an export bundle for you to upload by hand${handle ? ` to ${formatHandle(handle)}` : ''}.`;
  }
  if ((OAUTH_PLATFORMS as readonly string[]).includes(item.platform)) {
    if (accounts === null) return `Checking the persona's ${platform} connection...`;
    const connected = mine.find((account) => account.authStatus === 'CONNECTED');
    if (connected) return `Approval publishes through the ${platform} API to ${formatHandle(connected.handle)}.`;
    if (mine.some((account) => account.authStatus === 'EXPIRED')) {
      return `The ${platform} connection has expired. Until it is reconnected, approval writes an export bundle for manual upload.`;
    }
    return `No ${platform} account is connected for this persona, so approval writes an export bundle for manual upload.`;
  }
  return `${platform} has no publishing API here: approval writes an export bundle for manual upload.`;
}

function ApprovalHistory({ approvals }: { approvals: Approval[] }) {
  if (approvals.length === 0) {
    return <p className="muted small">No approval records yet.</p>;
  }
  return (
    <ol className="timeline">
      {approvals.map((approval) => (
        <li key={approval.id}>
          <div className="row">
            <span className={`badge approval-${approval.status}`}>{label(approval.status)}</span>
            {approval.action && <span className="small">{label(approval.action)}</span>}
            <span className="muted small">
              {formatDateTime(approval.approvedAt ?? approval.rejectedAt ?? approval.createdAt)}
            </span>
          </div>
          {approval.requestedVia && <div className="muted small">Requested via {approval.requestedVia}</div>}
          {approval.rejectionReason && <div className="small">Reason: {approval.rejectionReason}</div>}
          {approval.editInstruction && <div className="small">Instruction: {approval.editInstruction}</div>}
        </li>
      ))}
    </ol>
  );
}

function TextBlock({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <div>
      <div className="field-label">{title}</div>
      <pre className="body-preview">{text}</pre>
    </div>
  );
}

function ApprovalDetail({ id }: { id: string }) {
  const navigate = useNavigate();
  const { data: item, error, loading, refresh } = useLoad(() => api.get<ContentDetail>(`/approvals/${id}`), [id]);
  const [flash, setFlash] = useState<FlashMessage | null>(null);

  // While the video is queued or rendering, check again every 5 seconds.
  usePolling(Boolean(item && isVideoPending(item)), refresh, 5000);

  const personaId = item?.personaId;
  const accounts = useLoad<PublicAccount[] | null>(
    () => (personaId ? api.get<PublicAccount[]>(`/personas/${personaId}/accounts`) : Promise.resolve(null)),
    [personaId],
  );
  // The published post (link or export bundle) only exists once the item is live.
  const isPublished = item?.status === 'PUBLISHED';
  const published = useLoad<ContentItem | null>(
    () => (isPublished ? api.get<ContentItem>(`/content/${id}`) : Promise.resolve(null)),
    [id, isPublished],
  );

  const onDone = (outcome: ActionOutcome) => {
    setFlash(outcome);
    if (outcome.replacementId) {
      // The old draft is archived; continue the review on its replacement.
      navigate(`/approvals/${outcome.replacementId}`);
      return;
    }
    refresh();
  };

  if (!item) {
    return (
      <>
        <div className="page-head">
          <h1>Approval detail</h1>
          <Link to="/approvals">Back to approvals</Link>
        </div>
        {loading && <Loading />}
        <ErrorBox message={error === 'Not found' ? 'This content item does not exist.' : error}>
          {error && (
            <div className="small" style={{ marginTop: 6 }}>
              The item may have been removed. <Link to="/content">Open the content queue</Link> to find it.
            </div>
          )}
        </ErrorBox>
      </>
    );
  }

  const isVideo = item.contentType === 'SHORT_VIDEO';
  const storyboard = isVideo ? readStoryboard(item) : null;
  const why = readWhyThisShouldWork(item);
  const plugType = asString(asRecord(item.generationMetadata)?.plugType);
  const post = published.data?.publishedPost ?? null;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/approvals">Approvals</Link> / <Link to="/content">Content Queue</Link>
          </div>
          <h1>{contentHeadline(item)}</h1>
          <div className="row" style={{ marginTop: 8 }}>
            <PlatformBadge platform={item.platform} />
            <span className="badge">{label(item.contentType)}</span>
            <StatusBadge status={item.status} />
            <RiskBadge level={riskLevelOf(item)} />
            <GuardrailBadge result={item.guardrailResult} />
            <span className="small">
              <Link to={`/personas/${item.personaId}`}>{item.persona.name}</Link> /{' '}
              <Link to={`/campaigns/${item.campaignId}`}>{item.campaign.name}</Link>
            </span>
          </div>
        </div>
        <button type="button" className="secondary" onClick={refresh}>
          Refresh
        </button>
      </div>

      <ErrorBox message={error} />

      <div className="split">
        <div className="split-main">
          {isVideo && (
            <section className="card">
              <div className="card-title">Video</div>
              {item.videoAsset ? (
                <VideoPanel item={item} onChanged={refresh} />
              ) : (
                <p className="muted small">This draft has no video record. Regenerate it to create one.</p>
              )}
            </section>
          )}

          <section className="card stack">
            <div className="card-title">{isVideo ? 'Script and caption' : 'Post'}</div>
            {item.hook && (
              <div>
                <div className="field-label">Hook</div>
                <div>"{item.hook}"</div>
              </div>
            )}
            <TextBlock title="Body" text={item.bodyText} />
            <TextBlock title="Script" text={item.script} />
            <TextBlock title="Caption" text={item.caption} />
            <div>
              <div className="field-label">Hashtags</div>
              {item.hashtags.length > 0 ? (
                <div className="row">
                  {item.hashtags.map((tag) => (
                    <span key={tag} className="chip">
                      {tag}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="muted small">None</span>
              )}
            </div>
            <div>
              <div className="field-label">Call to action</div>
              {item.cta ? <div>{item.cta}</div> : <span className="muted small">None</span>}
            </div>
            <div>
              <div className="field-label">Source citations</div>
              {item.sourceCitations.length > 0 ? (
                <ul className="plain-list small">
                  {item.sourceCitations.map((citation, i) => (
                    <li key={i} className="mono">
                      {isHttpUrl(citation) ? (
                        <a href={citation} target="_blank" rel="noreferrer">
                          {citation}
                        </a>
                      ) : (
                        citation
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted small">
                  None{item.campaign.campaignType === 'DEBUNK' ? '. Debunk content needs a primary source before approval.' : ''}
                </span>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-title">Decision</div>
            {['PUBLISHED', 'PUBLISHING', 'ARCHIVED'].includes(item.status) && (
              <p className="muted small" style={{ margin: 0 }}>
                This item is {label(item.status)}; there is nothing left to decide here.
              </p>
            )}
            <ContentActions item={item} onDone={onDone} showRegenerate />
          </section>

          {storyboard && (
            <section className="card stack">
              <div className="card-title">Storyboard</div>
              <KeyValues
                rows={[
                  ...(storyboard.visualDirection
                    ? [{ label: 'Visual direction', value: storyboard.visualDirection }]
                    : []),
                  ...(storyboard.cameraStyle ? [{ label: 'Camera style', value: label(storyboard.cameraStyle) }] : []),
                  ...(storyboard.outfitSuggestion ? [{ label: 'Outfit', value: storyboard.outfitSuggestion }] : []),
                  ...(storyboard.thumbnailIdea ? [{ label: 'Thumbnail idea', value: storyboard.thumbnailIdea }] : []),
                ]}
              />
              <div>
                <div className="field-label">B-roll plan</div>
                {storyboard.brollPlan.length > 0 ? (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Shot</th>
                        <th>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {storyboard.brollPlan.map((shot, i) => (
                        <tr key={i}>
                          <td className="mono nowrap">{shot.timestamp || '-'}</td>
                          <td>{shot.description}</td>
                          <td>{shot.source ? label(shot.source) : '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <span className="muted small">No b-roll planned.</span>
                )}
              </div>
            </section>
          )}

          <section className="card">
            <div className="card-title">Why this should work</div>
            {plugType && (
              <p className="small" style={{ marginTop: 0 }}>
                <span className="muted">Campaign plug in this draft:</span> {label(plugType)}
              </p>
            )}
            {why ? (
              <p className="small" style={{ margin: 0 }}>
                {why}
              </p>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                The generator did not record a rationale for this item.
              </p>
            )}
          </section>
        </div>

        <aside className="split-side">
          <section className="card stack">
            <div className="card-title">Destination and timing</div>
            <KeyValues
              rows={[
                { label: 'Platform', value: platformLabel(item.platform) },
                {
                  label: 'Publish time',
                  value: item.scheduledFor
                    ? formatDateTime(item.scheduledFor)
                    : 'Not scheduled: publishes as soon as it is approved',
                },
                { label: 'Created', value: formatDateTime(item.createdAt) },
                { label: 'Disclosure', value: item.persona.disclosureText },
              ]}
            />
            <p className="note">{destinationNote(item, accounts.data)}</p>
            {accounts.error && <p className="note">Could not check the account connection: {accounts.error}</p>}
            <Link className="small" to={`/personas/${item.personaId}?tab=accounts`}>
              Manage this persona's accounts
            </Link>
          </section>

          {isPublished && (
            <section className="card stack">
              <div className="card-title">Published</div>
              {published.loading && <Loading />}
              <ErrorBox message={published.error} />
              {post && (
                <>
                  <KeyValues
                    rows={[
                      { label: 'Published via', value: platformLabel(post.platform) },
                      { label: 'Published at', value: formatDateTime(post.publishedAt) },
                      { label: 'Post id', value: <span className="mono">{post.platformPostId}</span> },
                    ]}
                  />
                  {post.platform === 'MANUAL_EXPORT' && post.platformUrl ? (
                    <ExportBundle manifestUrl={post.platformUrl} />
                  ) : isHttpUrl(post.platformUrl) ? (
                    <a href={post.platformUrl ?? undefined} target="_blank" rel="noreferrer">
                      Open the live post
                    </a>
                  ) : null}
                </>
              )}
            </section>
          )}

          <section className="card">
            <div className="card-title">Guardrail checklist</div>
            <GuardrailPanel result={item.guardrailResult} />
          </section>

          <section className="card">
            <div className="card-title">Approval history</div>
            <ApprovalHistory approvals={item.approvals} />
          </section>

          <Link className="small" to={`/content?campaignId=${encodeURIComponent(item.campaignId)}`}>
            See other content from this campaign
          </Link>
        </aside>
      </div>

      <Flash flash={flash} onClose={() => setFlash(null)} />
    </>
  );
}
