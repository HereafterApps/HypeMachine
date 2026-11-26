// Copyright (c) 2026 Raahil Kulshreshtha

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalStorageAdapter,
  S3StorageAdapter,
  StorageKeyError,
  contentTypeForKey,
  createStorageAdapter,
  normalizeKey,
  type S3Sdk,
} from '../src/index.js';

const tempRoot = () => mkdtempSync(join(tmpdir(), 'hype-storage-test-'));

describe('normalizeKey', () => {
  it('normalizes separators and leading slashes', () => {
    expect(normalizeKey('\\exports\\a/b.txt')).toBe('exports/a/b.txt');
    expect(normalizeKey('/a//b')).toBe('a/b');
  });

  it('rejects keys that could escape the storage root', () => {
    for (const bad of ['', '..', 'a/../../b', './a', 'C:/Windows/x', 'a/..']) {
      expect(() => normalizeKey(bad)).toThrow(StorageKeyError);
    }
  });
});

describe('LocalStorageAdapter', () => {
  it('round-trips text and binary bodies', async () => {
    const storage = new LocalStorageAdapter(tempRoot());
    const text = await storage.put('exports/p/c/post.txt', 'hello');
    expect(text.key).toBe('exports/p/c/post.txt');
    expect(text.url).toMatch(/^file:\/\//);
    expect((await storage.get('exports/p/c/post.txt')).toString('utf8')).toBe('hello');

    const bytes = new Uint8Array([1, 2, 3, 250]);
    await storage.put('videos/a.mp4', bytes);
    expect([...(await storage.get('videos/a.mp4'))]).toEqual([1, 2, 3, 250]);
  });

  it('reports existence, lists by prefix, and deletes', async () => {
    const storage = new LocalStorageAdapter(tempRoot());
    await storage.put('a/1.txt', '1');
    await storage.put('a/b/2.txt', '2');
    await storage.put('c/3.txt', '3');

    expect(await storage.exists('a/1.txt')).toBe(true);
    expect(await storage.exists('a/missing.txt')).toBe(false);
    expect(await storage.list('a')).toEqual(['a/1.txt', 'a/b/2.txt']);
    expect(await storage.list('nope')).toEqual([]);

    await storage.delete('a/1.txt');
    expect(await storage.exists('a/1.txt')).toBe(false);
    // Deleting a missing key is not an error.
    await storage.delete('a/1.txt');
  });

  it('maps URLs back to keys and refuses URLs outside the root', async () => {
    const root = tempRoot();
    const storage = new LocalStorageAdapter(root);
    const { url } = await storage.put('videos/final.mp4', 'x');
    expect(storage.keyFromUrl(url)).toBe('videos/final.mp4');

    const outside = new LocalStorageAdapter(tempRoot());
    const other = await outside.put('videos/final.mp4', 'x');
    expect(storage.keyFromUrl(other.url)).toBeNull();
    expect(storage.keyFromUrl('https://example.com/a.mp4')).toBeNull();
    expect(storage.keyFromUrl('file:///')).toBeNull();
  });
});

describe('S3StorageAdapter', () => {
  function fakeSdk() {
    const objects = new Map<string, Uint8Array | string>();
    const command = (type: string) =>
      class {
        readonly type = type;
        constructor(readonly input: Record<string, any>) {}
      };
    const sdk = {
      S3Client: class {
        async send(cmd: { type: string; input: Record<string, any> }) {
          const key = cmd.input.Key as string;
          switch (cmd.type) {
            case 'put':
              objects.set(key, cmd.input.Body);
              return {};
            case 'get': {
              const body = objects.get(key);
              if (body === undefined) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
              return { Body: { transformToByteArray: async () => Buffer.from(body) } };
            }
            case 'head':
              if (!objects.has(key)) throw Object.assign(new Error('missing'), { name: 'NotFound' });
              return {};
            case 'delete':
              objects.delete(key);
              return {};
            case 'list':
              return {
                Contents: [...objects.keys()]
                  .filter((k) => k.startsWith(cmd.input.Prefix))
                  .map((Key) => ({ Key })),
                IsTruncated: false,
              };
            default:
              throw new Error(`unexpected command ${cmd.type}`);
          }
        }
      },
      PutObjectCommand: command('put'),
      GetObjectCommand: command('get'),
      HeadObjectCommand: command('head'),
      DeleteObjectCommand: command('delete'),
      ListObjectsV2Command: command('list'),
    } as unknown as S3Sdk;
    return { sdk, objects };
  }

  it('stores objects under the configured prefix', async () => {
    const { sdk, objects } = fakeSdk();
    const storage = new S3StorageAdapter({ bucket: 'b', region: 'r', prefix: 'hype' }, sdk);

    const result = await storage.put('exports/post.txt', 'hi');
    expect(result.url).toBe('s3://b/hype/exports/post.txt');
    expect(objects.has('hype/exports/post.txt')).toBe(true);
    expect((await storage.get('exports/post.txt')).toString('utf8')).toBe('hi');
    expect(await storage.exists('exports/post.txt')).toBe(true);
    expect(await storage.exists('exports/nope.txt')).toBe(false);
    expect(await storage.list('exports')).toEqual(['exports/post.txt']);
    expect(storage.keyFromUrl(result.url)).toBe('exports/post.txt');
    expect(storage.keyFromUrl('s3://other/hype/exports/post.txt')).toBeNull();

    await storage.delete('exports/post.txt');
    expect(await storage.exists('exports/post.txt')).toBe(false);
  });

  it('requires a bucket and region', () => {
    expect(() => new S3StorageAdapter({ bucket: '', region: '' })).toThrow(/S3_BUCKET/);
  });
});

describe('createStorageAdapter', () => {
  it('defaults to the local driver', () => {
    const storage = createStorageAdapter('local', { STORAGE_LOCAL_DIR: tempRoot() });
    expect(storage.driver).toBe('local');
  });
});

describe('contentTypeForKey', () => {
  it('maps known extensions and falls back to octet-stream', () => {
    expect(contentTypeForKey('a/b/final.MP4')).toBe('video/mp4');
    expect(contentTypeForKey('a/thumb.png')).toBe('image/png');
    expect(contentTypeForKey('a/blob')).toBe('application/octet-stream');
  });
});
