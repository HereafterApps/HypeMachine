// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type PersonaAsset } from '../api';
import { ASSET_TYPES } from '../lib/enums';
import { acceptForAssetType, folderForAssetType, formatDate, label } from '../lib/format';
import { AuthedMedia } from './AuthedMedia';
import { ConfirmButton } from './ConfirmButton';
import { Check, EnumSelect, Field } from './Field';
import { UploadButton } from './UploadButton';
import { EmptyState, ErrorBox, Loading, useAction, useLoad } from './util';

function AssetCard({
  asset,
  personaId,
  onChanged,
}: {
  asset: PersonaAsset;
  personaId: string;
  onChanged: () => void;
}) {
  const action = useAction();
  const isImageType = acceptForAssetType(asset.type) === 'image/*';

  // Making an asset the default clears the flag on the others of its type.
  const makeDefault = async () => {
    const result = await action.run(() =>
      api.patch<PersonaAsset>(`/personas/${personaId}/assets/${asset.id}`, { isDefault: true }),
    );
    if (result.ok) onChanged();
    return result;
  };

  return (
    <div className="asset-card">
      <AuthedMedia url={asset.url} alt={asset.name} autoLoad={isImageType} className="asset-media" />
      <div className="row">
        <strong className="grow ellipsis" title={asset.name}>
          {asset.name}
        </strong>
        {asset.isDefault && <span className="badge low">Default</span>}
      </div>
      <div className="muted small">Added {formatDate(asset.createdAt)}</div>
      <div className="row">
        {!asset.isDefault && (
          <button type="button" className="secondary" disabled={action.busy} onClick={makeDefault}>
            Make default
          </button>
        )}
        <ConfirmButton
          label="Delete"
          confirmLabel="Yes, delete"
          message="Remove this asset from the persona?"
          disabled={action.busy}
          onConfirm={async () => {
            const result = await action.run(() =>
              api.del<{ deleted: boolean }>(`/personas/${personaId}/assets/${asset.id}`),
            );
            if (result.ok) onChanged();
          }}
        />
      </div>
      <ErrorBox message={action.error} />
    </div>
  );
}

/**
 * Persona assets: upload by type, set the default per type, delete, preview.
 * `types` limits the panel to some asset types (wizard steps).
 */
export function PersonaAssetsPanel({
  personaId,
  types = ASSET_TYPES,
  onChanged,
}: {
  personaId: string;
  types?: readonly string[];
  /** Called after an upload, default change or delete (the parent may show counts or the face image). */
  onChanged?: () => void;
}) {
  const load = useLoad(() => api.get<PersonaAsset[]>(`/personas/${personaId}/assets`), [personaId]);
  const { data, error, loading } = load;
  const refresh = () => {
    load.refresh();
    onChanged?.();
  };
  const [type, setType] = useState(types[0] ?? 'FACE_REFERENCE');
  const [name, setName] = useState('');
  // null follows the rule "the first asset of a type becomes its default".
  const [makeDefault, setMakeDefault] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const assets = (data ?? []).filter((asset) => types.includes(asset.type));
  const hasDefault = assets.some((asset) => asset.type === type && asset.isDefault);
  const willBeDefault = makeDefault ?? !hasDefault;

  return (
    <div className="stack">
      <div className="card stack">
        <div className="card-title">Upload an asset</div>
        <div className="form-row">
          {types.length > 1 && (
            <Field label="Asset type" style={{ flex: 1 }}>
              <EnumSelect
                value={type}
                options={types}
                onChange={(next) => {
                  setType(next);
                  setMakeDefault(null);
                }}
              />
            </Field>
          )}
          <Field label="Name" hint="Optional. Defaults to the file name." style={{ flex: 2 }}>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Check checked={willBeDefault} onChange={setMakeDefault}>
          Use as the default {label(type).toLowerCase()} (the video pipeline picks the default of each type)
        </Check>
        <div>
          <UploadButton
            folder={folderForAssetType(type)}
            accept={acceptForAssetType(type)}
            label={`Choose ${label(type).toLowerCase()} file`}
            className=""
            onUploaded={async (result, file) => {
              setMessage(null);
              await api.post<PersonaAsset>(`/personas/${personaId}/assets`, {
                type,
                name: name.trim() || file.name,
                url: result.url,
                isDefault: willBeDefault,
                metadata: { size: result.size, contentType: result.contentType, originalName: file.name },
              });
              setName('');
              setMakeDefault(null);
              setMessage(`${file.name} uploaded as ${label(type).toLowerCase()}.`);
              refresh();
            }}
          />
        </div>
        {message && <div className="okbox">{message}</div>}
      </div>

      <ErrorBox message={error} />
      {loading && !data && <Loading />}
      {data && assets.length === 0 && (
        <EmptyState title="No assets yet">
          Upload a file above. A face reference and a room background are what the video pipeline looks
          for first; without them it renders on a plain background.
        </EmptyState>
      )}
      {types.map((assetType) => {
        const group = assets.filter((asset) => asset.type === assetType);
        if (group.length === 0) return null;
        return (
          <div key={assetType}>
            <h2>
              {label(assetType)} ({group.length})
            </h2>
            <div className="asset-grid">
              {group.map((asset) => (
                <AssetCard key={asset.id} asset={asset} personaId={personaId} onChanged={refresh} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
