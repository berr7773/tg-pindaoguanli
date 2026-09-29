export interface DatabaseResult<T extends Record<string, unknown> = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta: {
    changes?: number;
    duration?: number;
  };
}

export interface PreparedStatement {
  bind(...values: unknown[]): PreparedStatement;
  first<T extends Record<string, unknown> = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<DatabaseResult<T>>;
  run<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<DatabaseResult<T>>;
  raw<T extends unknown[] = unknown[]>(): Promise<T[]>;
}

export interface Database {
  prepare(sql: string): PreparedStatement;
  batch<T extends Record<string, unknown> = Record<string, unknown>>(statements: PreparedStatement[]): Promise<DatabaseResult<T>[]>;
  exec(sql: string): Promise<{ count: number; duration: number }>;
}

export interface StoredObject {
  body: ArrayBuffer;
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
  };
}

export interface ObjectStorage {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<StoredObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface JobQueue {
  send(body: unknown, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: Array<{ body: unknown; delaySeconds?: number }>): Promise<void>;
}
