import './network.js';
import { serve } from '@hono/node-server';
import { app } from '../../core/src/index.ts';
import { config } from './config.js';
import { env } from './env.js';
import { installShutdown } from './runtime.js';

const pending = new Set<Promise<unknown>>();
const executionContext = {
  waitUntil(promise: Promise<unknown>) {
    pending.add(promise);
    void promise.finally(() => pending.delete(promise));
  },
  passThroughOnException() {},
  props: {},
};

const server = serve({
  fetch: (request) => app.fetch(request, env, executionContext),
  hostname: config.host,
  port: config.port,
});

console.log(JSON.stringify({ event: 'api_started', host: config.host, port: config.port }));

installShutdown(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await Promise.allSettled([...pending]);
});
