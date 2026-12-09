import { pool } from './db.js';

export type StoredJob = {
  id: string;
  payload: unknown;
};

export class PostgresQueue {
  async send(body: unknown, options?: { delaySeconds?: number }) {
    const delaySeconds = Math.max(Number(options?.delaySeconds ?? 0), 0);
    await pool.query(
      `INSERT INTO production_jobs (payload, status, available_at, created_at, updated_at)
       VALUES ($1::jsonb, 'QUEUED', NOW() + make_interval(secs => $2), NOW(), NOW())`,
      [JSON.stringify(body), delaySeconds],
    );
  }

  async sendBatch(messages: Array<{ body: unknown; delaySeconds?: number }>) {
    await Promise.all(messages.map((message) => this.send(message.body, { delaySeconds: message.delaySeconds })));
  }
}

export async function claimJob(workerId: string, leaseSeconds: number): Promise<StoredJob | null> {
  const result = await pool.query<StoredJob>(
    `WITH candidate AS (
       SELECT id
       FROM production_jobs
       WHERE (
         (status = 'QUEUED' AND available_at <= NOW())
         OR (status = 'RUNNING' AND locked_at < NOW() - make_interval(secs => $2))
       )
       AND (
         payload->>'type' IN ('titles', 'thumbnail-poll')
         OR (
           payload->>'type' IN ('title', 'article')
           AND EXISTS (
             SELECT 1 FROM ai_api_keys candidate_key
             WHERE candidate_key.tenant_id = payload->>'tenantId'
               AND candidate_key.status = 'ACTIVE'
               AND candidate_key.kind = 'TEXT'
               AND candidate_key.text_api_key <> '' AND candidate_key.text_api_url <> ''
               AND candidate_key.text_model <> '' AND candidate_key.text_protocol <> ''
               AND candidate_key.running_count < candidate_key.max_concurrency
           )
         )
         OR (
           payload->>'type' = 'thumbnail'
           AND EXISTS (
             SELECT 1 FROM ai_api_keys candidate_key
             WHERE candidate_key.tenant_id = payload->>'tenantId'
               AND candidate_key.status = 'ACTIVE'
               AND candidate_key.kind = 'IMAGE'
               AND candidate_key.image_api_key <> '' AND candidate_key.image_api_url <> ''
               AND candidate_key.image_model <> '' AND candidate_key.image_protocol <> ''
               AND candidate_key.running_count < candidate_key.max_concurrency
           )
         )
       )
       ORDER BY available_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE production_jobs job
     SET status = 'RUNNING', locked_by = $1, locked_at = NOW(), attempts = attempts + 1, updated_at = NOW()
     FROM candidate
     WHERE job.id = candidate.id
     RETURNING job.id::text, job.payload`,
    [workerId, leaseSeconds],
  );
  return result.rows[0] ?? null;
}

export async function completeJob(id: string) {
  await pool.query('DELETE FROM production_jobs WHERE id = $1', [id]);
}

export async function releaseBusyJob(id: string, delaySeconds: number) {
  await pool.query(
    `UPDATE production_jobs
     SET status = 'QUEUED', available_at = NOW() + make_interval(secs => $2), locked_by = NULL, locked_at = NULL, updated_at = NOW()
     WHERE id = $1`,
    [id, delaySeconds],
  );
}
