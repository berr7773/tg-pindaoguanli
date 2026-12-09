import './network.js';
import { runServerScheduledTasks } from '../../core/src/index.ts';
import { config } from './config.js';
import { pool } from './db.js';
import { env } from './env.js';
import { installShutdown, sleep } from './runtime.js';

const controller = new AbortController();
const lockId = 1_734_221_907;

async function runOnce() {
  const client = await pool.connect();
  try {
    const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [lockId]);
    if (!lock.rows[0]?.locked) return;
    try {
      await runServerScheduledTasks(env);
      console.log(JSON.stringify({ event: 'scheduler_completed', at: new Date().toISOString() }));
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [lockId]);
    }
  } finally {
    client.release();
  }
}

async function loop() {
  while (!controller.signal.aborted) {
    try {
      await runOnce();
    } catch (error) {
      console.error(JSON.stringify({ event: 'scheduler_failed', message: error instanceof Error ? error.message : String(error) }));
    }
    await sleep(config.schedulerIntervalSeconds * 1_000, controller.signal);
  }
}

const running = loop();
console.log(JSON.stringify({ event: 'scheduler_started', intervalSeconds: config.schedulerIntervalSeconds }));

installShutdown(async () => {
  controller.abort();
  await running;
});
