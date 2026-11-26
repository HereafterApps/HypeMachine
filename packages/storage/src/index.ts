// Copyright (c) 2026 Raahil Kulshreshtha
//
// Storage adapters (product-plan 3.1): an S3-compatible interface with a
// local-disk driver for development. The S3 driver loads the AWS SDK lazily
// so local dev needs no cloud dependency.

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type StorageDriver = 'local' | 's3';
export type StorageBody = string | Uint8Array;

export interface PutResult {
  key: string;
  /** file:// URL for the local driver, s3:// URL for the S3 driver. */
  url: string;
}

export interface StorageAdapter {
  readonly driver: StorageDriver;
  put(key: string, body: StorageBody, contentType?: string): Promise<PutResult>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Keys under a prefix, sorted. */
  list(prefix: string): Promise<string[]>;
  /** The URL a key is (or would be) stored at. */
  url(key: string): string;
  /**
   * Reverse of url(): the key a stored URL points at, or null when the URL
   * does not belong to this storage. Callers use this to refuse reads of
   * anything outside the storage root.
   */
  keyFromUrl(url: string): string | null;
}

export class StorageKeyError extends Error {
  constructor(key: string) {
    super(`Invalid storage key: "${key}"`);
    this.name = 'StorageKeyError';
  }
}

/**
 * Normalizes a key to forward-slash form and rejects anything that could
 * escape the storage root (absolute paths, "..", drive letters).
 */
export function normalizeKey(key: string): string {
  const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleaned.split('/').filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => part === '..' || part === '.' || part.includes(':'))) {
    throw new StorageKeyError(key);
  }
  return parts.join('/');
}

const CONTENT_TYPES: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
};

/** Best-effort content type from a key's file extension. */
export function contentTypeForKey(key: string): string {
  const extension = key.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[extension] ?? 'application/octet-stream';
}

/** Local-disk driver: keys map to files under a root directory. */
export class LocalStorageAdapter implements StorageAdapter {
  readonly driver = 'local' as const;
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = resolve(rootDir);
  }

  private pathFor(key: string): string {
    return join(this.root, ...normalizeKey(key).split('/'));
  }

  async put(key: string, body: StorageBody): Promise<PutResult> {
    const normalized = normalizeKey(key);
    const path = this.pathFor(normalized);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    return { key: normalized, url: this.url(normalized) };
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.pathFor(key))).isFile();
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    const base = prefix ? this.pathFor(prefix) : this.root;
    const keys: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return; // missing prefix means no keys
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else keys.push(relative(this.root, full).split(sep).join('/'));
      }
    };
    await walk(base);
    return keys.sort();
  }

  url(key: string): string {
    return pathToFileURL(this.pathFor(key)).href;
  }

  keyFromUrl(url: string): string | null {
    if (!url.startsWith('file://')) return null;
    let path: string;
    try {
      path = fileURLToPath(url);
    } catch {
      return null;
    }
    const rel = relative(this.root, path);
    // Outside the root: relative() climbs ("..") or returns an absolute path
    // (different drive on Windows).
    if (!rel || rel.startsWith('..') || resolve(this.root, rel) !== resolve(path)) return null;
    try {
      return normalizeKey(rel);
    } catch {
      return null;
    }
  }

  /** Absolute filesystem path of a key, for tools that need a real file. */
  localPath(key: string): string {
    return this.pathFor(key);
  }
}

export interface S3Options {
  bucket: string;
  region: string;
  /** Optional key prefix inside the bucket. */
  prefix?: string;
}

/** Minimal slice of the AWS SDK surface the adapter uses (injectable in tests). */
export interface S3Sdk {
  S3Client: new (config: { region: string }) => { send(command: unknown): Promise<any> };
  PutObjectCommand: new (input: Record<string, unknown>) => unknown;
  GetObjectCommand: new (input: Record<string, unknown>) => unknown;
  HeadObjectCommand: new (input: Record<string, unknown>) => unknown;
  DeleteObjectCommand: new (input: Record<string, unknown>) => unknown;
  ListObjectsV2Command: new (input: Record<string, unknown>) => unknown;
}

/** S3 driver. Requires: pnpm add @aws-sdk/client-s3 --filter @hype/storage */
export class S3StorageAdapter implements StorageAdapter {
  readonly driver = 's3' as const;
  private sdkPromise: Promise<S3Sdk> | undefined;
  private client: { send(command: unknown): Promise<any> } | undefined;

  constructor(
    private readonly options: S3Options,
    sdk?: S3Sdk,
  ) {
    if (!options.bucket || !options.region) {
      throw new Error('S3 storage requires S3_BUCKET and S3_REGION.');
    }
    if (sdk) this.sdkPromise = Promise.resolve(sdk);
  }

  private async sdk(): Promise<S3Sdk> {
    this.sdkPromise ??= (import('@aws-sdk/client-s3' as string) as Promise<S3Sdk>).catch(() => {
      throw new Error(
        'STORAGE_DRIVER=s3 selected but @aws-sdk/client-s3 is not installed. Run: pnpm add @aws-sdk/client-s3 --filter @hype/storage',
      );
    });
    return this.sdkPromise;
  }

  private async send(build: (sdk: S3Sdk) => unknown): Promise<any> {
    const sdk = await this.sdk();
    this.client ??= new sdk.S3Client({ region: this.options.region });
    return this.client.send(build(sdk));
  }

  private objectKey(key: string): string {
    const normalized = normalizeKey(key);
    return this.options.prefix ? `${normalizeKey(this.options.prefix)}/${normalized}` : normalized;
  }

  async put(key: string, body: StorageBody, contentType?: string): Promise<PutResult> {
    const normalized = normalizeKey(key);
    await this.send(
      (sdk) =>
        new sdk.PutObjectCommand({
          Bucket: this.options.bucket,
          Key: this.objectKey(normalized),
          Body: body,
          ContentType: contentType ?? contentTypeForKey(normalized),
        }),
    );
    return { key: normalized, url: this.url(normalized) };
  }

  async get(key: string): Promise<Buffer> {
    const response = await this.send(
      (sdk) => new sdk.GetObjectCommand({ Bucket: this.options.bucket, Key: this.objectKey(key) }),
    );
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.send(
        (sdk) => new sdk.HeadObjectCommand({ Bucket: this.options.bucket, Key: this.objectKey(key) }),
      );
      return true;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (error as { name?: string }).name;
      if (status === 404 || name === 'NotFound' || name === 'NoSuchKey') return false;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.send(
      (sdk) => new sdk.DeleteObjectCommand({ Bucket: this.options.bucket, Key: this.objectKey(key) }),
    );
  }

  async list(prefix: string): Promise<string[]> {
    const base = this.options.prefix ? `${normalizeKey(this.options.prefix)}/` : '';
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const response = await this.send(
        (sdk) =>
          new sdk.ListObjectsV2Command({
            Bucket: this.options.bucket,
            Prefix: prefix ? this.objectKey(prefix) : base,
            ContinuationToken: token,
          }),
      );
      for (const object of response.Contents ?? []) {
        if (object.Key) keys.push(String(object.Key).slice(base.length));
      }
      token = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
  }

  url(key: string): string {
    return `s3://${this.options.bucket}/${this.objectKey(key)}`;
  }

  keyFromUrl(url: string): string | null {
    const base = `s3://${this.options.bucket}/${
      this.options.prefix ? `${normalizeKey(this.options.prefix)}/` : ''
    }`;
    if (!url.startsWith(base)) return null;
    try {
      return normalizeKey(url.slice(base.length));
    } catch {
      return null;
    }
  }
}

/** Builds the adapter selected by STORAGE_DRIVER (default: local ./storage). */
export function createStorageAdapter(
  driver: StorageDriver = 'local',
  env: NodeJS.ProcessEnv = process.env,
): StorageAdapter {
  if (driver === 's3') {
    return new S3StorageAdapter({
      bucket: env.S3_BUCKET ?? '',
      region: env.S3_REGION ?? '',
      prefix: env.S3_PREFIX || undefined,
    });
  }
  return new LocalStorageAdapter(env.STORAGE_LOCAL_DIR ?? './storage');
}
