// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, fileUrl } from '../api';
import { isStoredUrl } from '../lib/format';
import { asRecord, asStringArray } from '../lib/narrow';
import { DownloadButton } from './AuthedMedia';
import { useAction } from './util';

/**
 * Manual-export bundle of a published item. The API stores the bundle's
 * manifest (metadata.json) as the post URL; the other files (post text,
 * video, thumbnail, subtitles) sit next to it and are listed in the manifest.
 */
export function ExportBundle({ manifestUrl }: { manifestUrl: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();

  if (!isStoredUrl(manifestUrl)) {
    return <span className="mono small">{manifestUrl}</span>;
  }
  const folder = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);

  const listFiles = () =>
    action.run(async () => {
      const manifest: unknown = JSON.parse(await (await api.blob(fileUrl(manifestUrl))).text());
      const listed = asStringArray(asRecord(manifest)?.files);
      setFiles(listed.length > 0 ? listed : ['metadata.json']);
    });

  const copyPostText = () =>
    action.run(async () => {
      const text = await (await api.blob(fileUrl(`${folder}post.txt`))).text();
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    });

  return (
    <div className="stack export-bundle">
      <p className="small muted">
        This item was exported for manual upload. Download the files and post them by hand, including
        the disclosure text in the bundle.
      </p>
      <div className="row">
        <button type="button" className="secondary" disabled={action.busy} onClick={copyPostText}>
          {copied ? 'Copied' : 'Copy post text'}
        </button>
        {files === null ? (
          <button type="button" className="secondary" disabled={action.busy} onClick={listFiles}>
            Show bundle files
          </button>
        ) : (
          files.map((name) => <DownloadButton key={name} url={`${folder}${name}`} filename={name} />)
        )}
      </div>
      {action.error && (
        <div className="errbox" role="alert">
          {action.error}
        </div>
      )}
    </div>
  );
}
