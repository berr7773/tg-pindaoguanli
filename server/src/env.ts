import type { Env } from '../../worker/src/index.ts';
import { config } from './config.js';
import { database } from './db.js';
import { PostgresQueue } from './queue.js';
import { createAssets } from './storage.js';

export const env: Env = {
  DB: database as unknown as D1Database,
  ENVIRONMENT: config.environment,
  ASSETS: createAssets() as unknown as R2Bucket,
  DELIVERY_QUEUE: new PostgresQueue() as unknown as Queue,
};
