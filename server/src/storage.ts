import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from './config.js';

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

  constructor() {
    const { endpoint, region, bucket, accessKeyId, secretAccessKey } = config.s3;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('STORAGE_DRIVER=s3 时必须配置 S3_ENDPOINT、S3_BUCKET、S3_ACCESS_KEY_ID 和 S3_SECRET_ACCESS_KEY');
    }
    this.bucket = bucket;
    this.client = new S3Client({
      endpoint,
      region,
      forcePathStyle: config.s3.forcePathStyle,
      credentials: { accessKeyId, secretAccessKey },
    });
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

export function createAssets() {
  return config.storageDriver === 's3' ? new S3Assets() : new LocalAssets();
}
