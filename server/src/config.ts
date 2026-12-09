import 'dotenv/config';

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

export const config = {
  environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  host: process.env.API_HOST?.trim() || '0.0.0.0',
  port: positiveInteger(process.env.API_PORT, 8787),
  databaseUrl: required('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  databasePoolSize: Math.min(positiveInteger(process.env.DATABASE_POOL_SIZE, 20), 100),
  workerConcurrency: Math.min(positiveInteger(process.env.AI_WORKER_CONCURRENCY, 20), 200),
  workerPollMs: positiveInteger(process.env.AI_WORKER_POLL_MS, 500),
  jobLeaseSeconds: Math.max(positiveInteger(process.env.AI_JOB_LEASE_SECONDS, 900), 900),
  busyDelaySeconds: positiveInteger(process.env.AI_BUSY_DELAY_SECONDS, 5),
  schedulerIntervalSeconds: Math.max(positiveInteger(process.env.SCHEDULER_INTERVAL_SECONDS, 120), 15),
  publicBaseUrl: process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  storageDriver: process.env.STORAGE_DRIVER === 's3' ? 's3' as const : 'local' as const,
  localStoragePath: process.env.LOCAL_STORAGE_PATH?.trim() || './data/media',
  s3: {
    endpoint: process.env.S3_ENDPOINT?.trim(),
    region: process.env.S3_REGION?.trim() || 'auto',
    bucket: process.env.S3_BUCKET?.trim(),
    accessKeyId: process.env.S3_ACCESS_KEY_ID?.trim(),
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY?.trim(),
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  },
};
