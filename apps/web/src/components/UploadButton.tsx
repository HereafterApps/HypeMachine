// Copyright (c) 2026 Raahil Kulshreshtha

import { useRef, useState } from 'react';
import { api, type UploadFolder, type UploadResult } from '../api';
import { formatBytes } from '../lib/format';
import { errorMessage } from './util';

/**
 * File picker that uploads the chosen file to storage (POST /uploads) and
 * hands the stored URL to `onUploaded`, which attaches it to a record.
 */
export function UploadButton({
  folder,
  label = 'Upload file',
  accept,
  disabled,
  className = 'secondary',
  onUploaded,
}: {
  folder: UploadFolder;
  label?: string;
  accept?: string;
  disabled?: boolean;
  className?: string;
  onUploaded: (result: UploadResult, file: File) => void | Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handle = async (file: File) => {
    setBusy(`Uploading ${file.name} (${formatBytes(file.size)})...`);
    setError(null);
    try {
      const result = await api.upload(file, folder);
      // The attach step can fail on its own (validation, missing record).
      await onUploaded(result, file);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <span className="upload">
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset so picking the same file again still fires a change event.
          e.target.value = '';
          if (file) void handle(file);
        }}
      />
      <button
        type="button"
        className={className}
        disabled={disabled || busy !== null}
        onClick={() => input.current?.click()}
      >
        {busy ? 'Uploading...' : label}
      </button>
      {busy && (
        <span className="muted small" role="status">
          {busy}
        </span>
      )}
      {error && (
        <span className="inline-error" role="alert">
          Upload failed: {error}
        </span>
      )}
    </span>
  );
}
