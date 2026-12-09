import './network.js';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { executeProductionJob, failProductionJob, type ProductionJob } from '../../core/src/index.ts';
import { config } from './config.js';
import { env } from './env.js';
import { claimJob, completeJob, releaseBusyJob } from './queue.js';
import { installShutdown, sleep } from './runtime.js';

const controller = new AbortController();
const workerId = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

async function runSlot(slot: number) {
  while (!controller.signal.aborted) {
    const stored = await claimJob(`${workerId}:${slot}`, config.jobLeaseSeconds).catch(async (error) => {
      console.error(JSON.stringify({ event: 'job_claim_failed', slot, message: error instanceof Error ? error.message : String(error) }));
      await sleep(2_000, controller.signal);
      return null;
    });
    if (!stored) {
      await sleep(config.workerPollMs, controller.signal);
      continue;
    }
    const job = stored.payload as ProductionJob;
    try {
      const result = await executeProductionJob(env, job);
      if (result === 'busy') await releaseBusyJob(stored.id, config.busyDelaySeconds);
      else await completeJob(stored.id);
    } catch (error) {
      try {
        await failProductionJob(env, job, error);
      } finally {
        await completeJob(stored.id);
      }
    }
  }
}

const slots = Array.from({ length: config.workerConcurrency }, (_, index) => runSlot(index + 1));
console.log(JSON.stringify({ event: 'ai_worker_started', workerId, concurrency: config.workerConcurrency }));

installShutdown(async () => {
  controller.abort();
  await Promise.allSettled(slots);
});
