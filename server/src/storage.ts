import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Database, ObjectStorage } from '../../core/src/platform.ts';
import { config } from './config.js';

type S3Settings = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
};

function s3Client(settings: S3Settings) {
  return new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: settings.forcePathStyle,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
  });
}

function requireS3(settings: { endpoint?: string; region: string; bucket?: string; accessKeyId?: string; secretAccessKey?: string; forcePathStyle: boolean }): S3Settings {
  const { endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle } = settings;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('STORAGE_DRIVER=s3 时必须配置 S3_ENDPOINT、S3_BUCKET、S3_ACCESS_KEY_ID 和 S3_SECRET_ACCESS_KEY');
  }
  return { endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle };
}

function mediaStoreErrorMessage(error: unknown) {
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : '';
  if (name === 'NoSuchBucket' || name === 'NotFound') return '存储桶不存在';
  if (name === 'InvalidAccessKeyId' || name === 'SignatureDoesNotMatch') return 'Access Key 或 Secret 不正确';
  if (name === 'AccessDenied') return '没有访问这个存储桶的权限';
  if (name === 'NetworkingError' || name === 'TimeoutError') return '无法连接 R2 接口';
  return '无法连接图库，请检查接口地址、存储桶和密钥';
}

type PutOptions = { httpMetadata?: { contentType?: string; cacheControl?: string } };

function localFile(key: string) {
  const root = path.resolve(config.localStoragePath);
  const file = path.resolve(root, key);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) throw new Error('非法存储路径');
  return file;
}

class LocalAssets {
  async put(key: string, value: ArrayBuffer | ArrayBufferView, _options?: PutOptions) {
    const file = localFile(key);
    await mkdir(path.dirname(file), { recursive: true });
    const bytes = value instanceof ArrayBuffer
      ? Buffer.from(value)
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    await writeFile(file, bytes);
    return null;
  }

  async get(key: string) {
    try {
      const body = await readFile(localFile(key));
      const arrayBuffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
      return {
        body: arrayBuffer,
        arrayBuffer: async () => arrayBuffer,
        httpMetadata: { contentType: 'image/png', cacheControl: 'private, max-age=3600' },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(keys: string | string[]) {
    await Promise.all((Array.isArray(keys) ? keys : [keys]).map((key) => rm(localFile(key), { force: true })));
  }

  async list(options?: { prefix?: string }) {
    const prefix = options?.prefix ?? '';
    const directory = localFile(prefix);
    const objects: Array<{ key: string }> = [];
    const walk = async (currentDirectory: string, currentPrefix: string): Promise<void> => {
      const entries = await readdir(currentDirectory, { withFileTypes: true });
      for (const entry of entries) {
        const key = `${currentPrefix}${entry.name}`;
        if (entry.isDirectory()) await walk(path.join(currentDirectory, entry.name), `${key}/`);
        else objects.push({ key });
      }
    };
    try {
      await walk(directory, prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return { objects, truncated: false };
  }
}

class S3Assets {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(settings: S3Settings) {
    this.bucket = settings.bucket;
    this.client = s3Client(settings);
  }

  async put(key: string, value: ArrayBuffer | ArrayBufferView, options?: PutOptions) {
    const body = value instanceof ArrayBuffer
      ? Buffer.from(value)
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: body,
      ContentType: options?.httpMetadata?.contentType,
      CacheControl: options?.httpMetadata?.cacheControl,
    }));
    return null;
  }

  async get(key: string) {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!response.Body) return null;
      const body = Buffer.from(await response.Body.transformToByteArray());
      const arrayBuffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
      return {
        body: arrayBuffer,
        arrayBuffer: async () => arrayBuffer,
        httpMetadata: { contentType: response.ContentType, cacheControl: response.CacheControl },
      };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw error;
    }
  }

  async delete(keys: string | string[]) {
    const values = Array.isArray(keys) ? keys : [keys];
    if (!values.length) return;
    await this.client.send(new DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: { Objects: values.map((Key) => ({ Key })), Quiet: true },
    }));
  }

  async list(options?: { prefix?: string; cursor?: string }) {
    const response = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket,
      Prefix: options?.prefix,
      ContinuationToken: options?.cursor,
    }));
    return {
      objects: (response.Contents ?? []).flatMap((object) => object.Key ? [{ key: object.Key }] : []),
      truncated: Boolean(response.IsTruncated),
      cursor: response.NextContinuationToken,
    };
  }
}

type MediaLibraryRow = {
  enabled: number | string;
  endpoint: string;
  region: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
  force_path_style: number | string;
  updated_at: string;
};

class DynamicAssets implements ObjectStorage {
  private cached: { checkedAt: number; stamp: string; storage: S3Assets | null } | null = null;

  constructor(private readonly db: Database, private readonly fallback: ObjectStorage) {}

  private async current() {
    if (this.cached && Date.now() - this.cached.checkedAt < 5_000) return this.cached.storage ?? this.fallback;
    let row: MediaLibraryRow | null = null;
    try {
      row = await this.db.prepare(`SELECT enabled, endpoint, region, bucket, access_key_id, secret_access_key, force_path_style, updated_at
        FROM app_media_settings WHERE id = 'default' LIMIT 1`).first<MediaLibraryRow>();
    } catch {
      row = null;
    }
    const usable = Boolean(row && Number(row.enabled) === 1 && row.endpoint && row.bucket && row.access_key_id && row.secret_access_key);
    if (!row || !usable) {
      this.cached = { checkedAt: Date.now(), stamp: '', storage: null };
      return this.fallback;
    }
    const stamp = `${row.updated_at}|${row.endpoint}|${row.bucket}|${row.access_key_id}|${row.force_path_style}`;
    if (this.cached?.storage && this.cached.stamp === stamp) {
      this.cached.checkedAt = Date.now();
      return this.cached.storage;
    }
    const storage = new S3Assets({
      endpoint: row.endpoint,
      region: row.region || 'auto',
      bucket: row.bucket,
      accessKeyId: row.access_key_id,
      secretAccessKey: row.secret_access_key,
      forcePathStyle: Number(row.force_path_style) === 1,
    });
    this.cached = { checkedAt: Date.now(), stamp, storage };
    return storage;
  }

  async put(...args: Parameters<ObjectStorage['put']>) {
    return (await this.current()).put(...args);
  }

  async get(key: string) {
    return (await this.current()).get(key);
  }

  async delete(keys: string | string[]) {
    return (await this.current()).delete(keys);
  }

  async list(options?: { prefix?: string; cursor?: string }) {
    return (await this.current()).list(options);
  }
}

function createStaticAssets() {
  return config.storageDriver === 's3' ? new S3Assets(requireS3(config.s3)) : new LocalAssets();
}

export function createAssets(db: Database) {
  return new DynamicAssets(db, createStaticAssets());
}

export async function probeMediaStore(settings: S3Settings) {
  const client = s3Client(settings);
  try {
    await client.send(new ListObjectsV2Command({ Bucket: settings.bucket, MaxKeys: 1 }));
  } catch (error) {
    throw new Error(mediaStoreErrorMessage(error));
  } finally {
    client.destroy();
  }
}
