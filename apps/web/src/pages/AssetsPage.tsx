// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type CampaignListItem, type LibraryAsset, type PersonaListItem } from '../api';
import { AuthedMedia, DownloadButton } from '../components/AuthedMedia';
import { Check, EnumSelect, Field } from '../components/Field';
import { Tabs } from '../components/Tabs';
import { UploadButton } from '../components/UploadButton';
import { EmptyState, ErrorBox, Loading, useLoad } from '../components/util';
import { ASSET_TYPES, SOURCE_TYPES } from '../lib/enums';
import { acceptForAssetType, fileNameOf, folderForAssetType, formatDate, label } from '../lib/format';

/** Library folders in display order, with how a file ends up in each. */
const FOLDERS: { name: string; hint: string }[] = [
  { name: 'Persona Assets', hint: 'Upload with a persona asset type such as face reference, room background or voice sample.' },
  { name: 'Campaign Assets', hint: 'Attach a file to a campaign as source material.' },
  { name: 'B-roll', hint: 'Upload to a persona with the asset type B-roll.' },
  { name: 'Screen Recordings', hint: 'Upload to a persona with the asset type Screen recording.' },
  { name: 'Music', hint: 'Upload to a persona with the asset type Music.' },
  { name: 'Thumbnails', hint: 'Upload to a persona with the asset type Thumbnail style.' },
  { name: 'Captions', hint: 'Upload to a persona with the asset type Caption style.' },
  { name: 'Logos', hint: 'Upload to a persona with the asset type Logo.' },
  { name: 'Generated Videos', hint: 'Finished video renders appear here on their own.' },
];

const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

function ownerLink(asset: LibraryAsset): string {
  if (asset.kind === 'PERSONA_ASSET') return `/personas/${asset.ownerId}?tab=assets`;
  if (asset.kind === 'CAMPAIGN_SOURCE') return `/campaigns/${asset.ownerId}?tab=sources`;
  // Generated videos carry the content id as their owner id.
  return `/approvals/${asset.ownerId}`;
}

function AssetTile({ asset }: { asset: LibraryAsset }) {
  const isVideo = asset.kind === 'GENERATED_VIDEO';
  return (
    <div className="asset-card">
      {isVideo && asset.thumbnailUrl && (
        <AuthedMedia
          url={asset.thumbnailUrl}
          kind="image"
          // The thumbnail is stored next to the video, so it is only reachable when the video is.
          previewable={asset.previewable}
          alt={`${asset.name} thumbnail`}
          className="asset-media"
        />
      )}
      <AuthedMedia
        url={asset.url}
        previewable={asset.previewable}
        alt={asset.name}
        // Images load right away; video and audio wait for a click so the page stays light.
        autoLoad={IMAGE_FILE.test(fileNameOf(asset.url))}
        loadLabel={isVideo ? 'Load video' : 'Load preview'}
        className="asset-media"
      />
      <div className="row">
        <strong className="grow ellipsis" title={asset.name}>
          {asset.name}
        </strong>
        {asset.isDefault && <span className="badge low">Default</span>}
      </div>
      <div className="small muted">
        {label(asset.type)} - {formatDate(asset.createdAt)}
      </div>
      <div className="small">
        <Link to={ownerLink(asset)}>{asset.owner}</Link>
      </div>
      {asset.previewable && (
        <div>
          <DownloadButton url={asset.url} label="Download" className="link-button small" />
        </div>
      )}
    </div>
  );
}

/** Upload flow: pick what the file belongs to, then choose the file. */
function UploadCard({ onUploaded }: { onUploaded: () => void }) {
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const campaigns = useLoad(() => api.get<CampaignListItem[]>('/campaigns'));
  const [target, setTarget] = useState<'persona' | 'campaign'>('persona');
  const [personaId, setPersonaId] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [assetType, setAssetType] = useState('BROLL');
  const [sourceType, setSourceType] = useState('APP_SCREENSHOT');
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const ready = target === 'persona' ? personaId !== '' : campaignId !== '';
  const activePersonas = personas.data?.filter((persona) => persona.status !== 'ARCHIVED') ?? [];
  const activeCampaigns = campaigns.data?.filter((campaign) => campaign.status !== 'ARCHIVED') ?? [];

  return (
    <div className="card stack">
      <div className="card-title">Upload a file</div>
      <ErrorBox message={personas.error ?? campaigns.error} />
      <div className="form-row">
        <Field label="Attach to" style={{ flex: 1 }}>
          <select value={target} onChange={(e) => setTarget(e.target.value === 'campaign' ? 'campaign' : 'persona')}>
            <option value="persona">A persona (asset)</option>
            <option value="campaign">A campaign (source material)</option>
          </select>
        </Field>
        {target === 'persona' ? (
          <>
            <Field label="Persona" required style={{ flex: 1 }}>
              <select value={personaId} onChange={(e) => setPersonaId(e.target.value)}>
                <option value="">Select a persona</option>
                {activePersonas.map((persona) => (
                  <option key={persona.id} value={persona.id}>
                    {persona.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Asset type" style={{ flex: 1 }}>
              <EnumSelect value={assetType} options={ASSET_TYPES} onChange={setAssetType} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Campaign" required style={{ flex: 1 }}>
              <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                <option value="">Select a campaign</option>
                {activeCampaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.persona.name} / {campaign.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Source type" style={{ flex: 1 }}>
              <EnumSelect value={sourceType} options={SOURCE_TYPES} onChange={setSourceType} />
            </Field>
          </>
        )}
        <Field label="Name" hint="Optional. Defaults to the file name." style={{ flex: 1 }}>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      {target === 'persona' && (
        <Check checked={isDefault} onChange={setIsDefault}>
          Make it the persona's default {label(assetType).toLowerCase()}
        </Check>
      )}
      <div className="row">
        <UploadButton
          folder={target === 'persona' ? folderForAssetType(assetType) : 'campaign-assets'}
          accept={target === 'persona' ? acceptForAssetType(assetType) : undefined}
          label="Choose file and upload"
          className=""
          disabled={!ready}
          onUploaded={async (result, file) => {
            setMessage(null);
            const title = name.trim() || file.name;
            if (target === 'persona') {
              await api.post(`/personas/${personaId}/assets`, {
                type: assetType,
                name: title,
                url: result.url,
                isDefault,
                metadata: { size: result.size, contentType: result.contentType, originalName: file.name },
              });
            } else {
              await api.post(`/campaigns/${campaignId}/sources`, { type: sourceType, title, fileUrl: result.url });
            }
            setName('');
            setMessage(`${file.name} uploaded and attached.`);
            onUploaded();
          }}
        />
        {!ready && <span className="note">Pick the {target} first.</span>}
      </div>
      {message && <div className="okbox">{message}</div>}
      {personas.data?.length === 0 && (
        <p className="note">
          There is no persona yet. <Link to="/personas/new">Create one</Link> before uploading assets.
        </p>
      )}
    </div>
  );
}

/** Asset library (product-plan section 6.11): everything uploaded or generated, by folder. */
export function AssetsPage() {
  const { data, error, loading, reload, refresh } = useLoad(() => api.get<LibraryAsset[]>('/assets'));
  const [params, setParams] = useSearchParams();
  const requested = params.get('folder') ?? '';
  const known = FOLDERS.map((folder) => folder.name);
  const active = known.includes(requested) ? requested : 'All';

  const assets = data ?? [];
  // Anything the API files under a folder name this page does not know still gets shown.
  const extraFolders = [...new Set(assets.map((asset) => asset.folder))].filter((name) => !known.includes(name));
  const folders = [...FOLDERS, ...extraFolders.map((name) => ({ name, hint: '' }))];
  const inFolder = (name: string) => assets.filter((asset) => asset.folder === name);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Assets</h1>
          <p className="page-sub">Everything uploaded or generated: faces, backgrounds, b-roll, music and finished videos.</p>
        </div>
        <button type="button" className="secondary" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>

      <UploadCard onUploaded={refresh} />
      <ErrorBox message={error} />
      {loading && !data && <Loading />}

      {data && (
        <>
          <Tabs
            tabs={[
              { key: 'All', label: 'All', count: assets.length },
              ...folders.map((folder) => ({ key: folder.name, label: folder.name, count: inFolder(folder.name).length })),
            ]}
            active={active}
            onChange={(key) => setParams(key === 'All' ? {} : { folder: key }, { replace: true })}
          />
          {assets.length === 0 && (
            <EmptyState title="The library is empty">
              Upload a file above and attach it to a persona or a campaign. Finished video renders are added here
              automatically.
            </EmptyState>
          )}
          {folders
            .filter((folder) => active === 'All' || folder.name === active)
            .map((folder) => {
              const items = inFolder(folder.name);
              // In the "All" view, empty folders are only listed once the library has something in it.
              if (items.length === 0 && active === 'All' && assets.length === 0) return null;
              return (
                <section key={folder.name}>
                  <h2>
                    {folder.name} ({items.length})
                  </h2>
                  {items.length === 0 ? (
                    <p className="muted small">Nothing here yet. {folder.hint}</p>
                  ) : (
                    <div className="asset-grid">
                      {items.map((asset) => (
                        <AssetTile key={`${asset.kind}-${asset.id}`} asset={asset} />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
        </>
      )}
    </>
  );
}
