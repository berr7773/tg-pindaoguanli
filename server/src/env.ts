import type { Env } from '../../core/src/index.ts';
import { config } from './config.js';
import { database } from './db.js';
import { PostgresQueue } from './queue.js';
import { createAssets, probeMediaStore } from './storage.js';

export const env: Env = {
  DB: database,
  ENVIRONMENT: config.environment,
  ASSETS: createAssets(database),
  probeMediaStore,
  DELIVERY_QUEUE: new PostgresQueue(),
  publicBaseUrl: config.publicBaseUrl,
};
