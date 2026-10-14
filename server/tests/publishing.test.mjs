import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { app, runServerScheduledTasks } from '../../core/src/index.ts';

function databaseAdapter(sqlite) {
  function prepare(sql, values = []) {
    return {
      sql,
      bind: (...next) => prepare(sql, next),
      async first(column) {
        const row = sqlite.prepare(sql).get(...values) ?? null;
        return column && row ? row[column] : row;
      },
      async all() {
        return { success: true, results: sqlite.prepare(sql).all(...values), meta: { changes: 0 } };
      },
      async run() {
        const result = sqlite.prepare(sql).run(...values);
        return { success: true, results: [], meta: { changes: Number(result.changes) } };
      },
    };
  }
  return {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          results.push(await (/^\s*(SELECT|WITH)\b/i.test(statement.sql) ? statement.all() : statement.run()));
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  // Publishing tables use portable SQL; the later job queue and seed use PostgreSQL functions.
  const schema = readFileSync(new URL('../sql/0001_schema.sql', import.meta.url), 'utf8');
  sqlite.exec(schema.split('CREATE TABLE IF NOT EXISTS production_jobs')[0]);
  sqlite.exec('ALTER TABLE categories ADD COLUMN ad_interval_hours INTEGER NOT NULL DEFAULT 8');
  sqlite.exec(readFileSync(new URL('../sql/0006_ad_rotation.sql', import.meta.url), 'utf8')
    .replaceAll('ADD COLUMN IF NOT EXISTS', 'ADD COLUMN'));
  const timestamp = '2026-01-01T00:00:00.000Z';
  sqlite.prepare("INSERT INTO tenants (id, name, slug, created_at) VALUES ('default', 'Test', 'test', ?)").run(timestamp);
  sqlite.prepare("INSERT INTO categories (id, tenant_id, name, created_at, updated_at) VALUES ('parent', 'default', 'Parent', ?, ?)").run(timestamp, timestamp);
  sqlite.prepare("INSERT INTO categories (id, tenant_id, parent_id, name, created_at, updated_at) VALUES ('category', 'default', 'parent', 'Category', ?, ?)").run(timestamp, timestamp);
  sqlite.prepare("INSERT INTO bots (id, category_id, name, token_ciphertext, status, created_at, updated_at) VALUES ('bot', 'parent', 'Bot', 'fake-token', 'ACTIVE', ?, ?)").run(timestamp, timestamp);
  sqlite.prepare("INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, workspace_id, created_at, updated_at) VALUES ('user', 'test', 'Test', 'unused', 'unused', 1, 'default', ?, ?)").run(timestamp, timestamp);
  const tokenHash = createHash('sha256').update('test-session').digest('base64url');
  sqlite.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, 'user', '2999-01-01T00:00:00.000Z', ?)").run(tokenHash, timestamp);
  const env = { DB: databaseAdapter(sqlite) };
  const deliveries = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.telegram\.org\/botfake-token\/send(Message|Photo)$/);
    deliveries.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  });
  function channel(id, collected = false, status = 'ACTIVE') {
    sqlite.prepare('INSERT INTO channels (id, category_id, name, chat_id, is_collected, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'category', id, id, Number(collected), status, timestamp, timestamp);
  }
  function article(id, assigned = null, status = 'UNSENT') {
    sqlite.prepare('INSERT INTO ai_titles (id, tenant_id, category_id, topic, title, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`title-${id}`, 'default', 'category', 'topic', id, timestamp);
    sqlite.prepare('INSERT INTO ai_articles (id, tenant_id, category_id, title_id, title, content, assigned_channel_id, publish_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'default', 'category', `title-${id}`, id, `body-${id}`, assigned, status, timestamp);
    sqlite.prepare('INSERT INTO ai_thumbnails (id, tenant_id, category_id, article_id, article_title, prompt, asset_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`thumb-${id}`, 'default', 'category', id, id, 'prompt', 'unused', timestamp);
  }
  function ad(id, createdAt = timestamp, status = 'ACTIVE') {
    sqlite.prepare('INSERT INTO ad_posts (id, tenant_id, category_id, name, content, image_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'default', 'category', id, id, 'https://example.test/image.png', status, createdAt, createdAt);
  }
  async function request(path, method = 'GET') {
    const response = await app.request(`/api/categories/category/${path}`, {
      method, headers: { cookie: 'tg_session=test-session' },
    }, env);
    return { status: response.status, body: await response.json() };
  }
  function enableAds() {
    sqlite.exec('UPDATE categories SET ad_pool_enabled = 1 WHERE id = \'category\'');
  }
  async function tick() {
    sqlite.exec("UPDATE categories SET ad_last_published_at = NULL WHERE id = 'category'");
    await runServerScheduledTasks(env);
  }
  return { sqlite, env, deliveries, channel, article, ad, request, enableAds, tick };
}

test('ordinary post targets and manual publishing exclude collected, inactive and foreign channels', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.channel('ordinary');
  f.channel('inactive', false, 'INACTIVE');
  f.article('post');
  f.sqlite.exec("INSERT INTO tenants (id, name, slug, created_at) VALUES ('other', 'Other', 'other', '2026'); INSERT INTO categories (id, tenant_id, name, created_at, updated_at) VALUES ('other', 'other', 'Other', '2026', '2026'); INSERT INTO channels (id, category_id, tenant_id, name, chat_id, status, created_at, updated_at) VALUES ('foreign', 'other', 'other', 'Foreign', 'foreign', 'ACTIVE', '2026', '2026')");
  const library = await f.request('posts');
  assert.equal(library.status, 200);
  assert.deepEqual(library.body.data[0].channels.map((c) => c.id), ['ordinary']);
  assert.equal((await f.request('posts/post/publish', 'POST')).status, 200);
  assert.deepEqual(f.deliveries.map((d) => d.chat_id), ['ordinary']);
  assert.equal((await f.request('posts/post/publish', 'POST')).status, 409);
  assert.equal(f.deliveries.length, 1);
});

test('retry reassigns a previously failed ordinary post from a collected channel', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.channel('ordinary');
  f.article('post', 'collected', 'FAILED');
  assert.equal((await f.request('posts/post/publish', 'POST')).status, 200);
  assert.equal(f.deliveries[0].chat_id, 'ordinary');
  assert.equal(f.sqlite.prepare("SELECT assigned_channel_id FROM ai_articles WHERE id = 'post'").get().assigned_channel_id, 'ordinary');
});

test('ordinary post cannot send when all channels are collected', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.article('post', 'collected');
  const response = await f.request('posts/post/publish', 'POST');
  assert.equal(response.status, 409);
  assert.match(response.body.message, /未收录/);
  assert.equal(f.deliveries.length, 0);
});

test('scheduled cycle assigns ten distinct posts to ten uncollected channels', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.channel('inactive', false, 'INACTIVE');
  for (let i = 0; i < 10; i += 1) {
    f.channel(`ordinary-${i}`);
    f.article(`post-${i}`, i === 0 ? 'collected' : null, i === 0 ? 'FAILED' : 'UNSENT');
  }
  f.sqlite.exec("UPDATE categories SET publish_interval_hours = 8 WHERE id = 'category'");
  await runServerScheduledTasks(f.env);
  assert.equal(f.deliveries.length, 10);
  assert.equal(new Set(f.deliveries.map((d) => d.chat_id)).size, 10);
  assert.equal(new Set(f.deliveries.map((d) => d.text)).size, 10);
  assert.ok(f.deliveries.every((d) => d.chat_id.startsWith('ordinary-')));
  await runServerScheduledTasks(f.env);
  assert.equal(f.deliveries.length, 10);
});

test('advertisements rotate A B C A for all collected channels and respect the interval', async (t) => {
  const f = fixture(t);
  f.channel('collected-1', true);
  f.channel('collected-2', true);
  f.channel('ordinary');
  f.channel('inactive', true, 'INACTIVE');
  for (const id of ['C', 'A', 'B']) f.ad(id);
  f.enableAds();
  // Sending history must not override the stable creation/id order.
  f.sqlite.exec("UPDATE ad_posts SET last_published_at = '2026-01-02T00:00:00.000Z' WHERE id = 'A'");
  const list = await f.request('ads');
  assert.deepEqual(list.body.data.map((a) => a.id), ['A', 'B', 'C']);
  for (let i = 0; i < 4; i += 1) await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'A', 'B', 'B', 'C', 'C', 'A', 'A']);
  assert.ok(f.deliveries.every((d) => d.chat_id.startsWith('collected-')));
  await runServerScheduledTasks(f.env);
  assert.equal(f.deliveries.length, 8);
});

test('rotation skips inactive ads and continues after the last sent ad is deleted', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.ad('A');
  f.ad('B', '2026-01-01T00:00:00.000Z', 'INACTIVE');
  f.ad('C');
  f.enableAds();
  await f.tick();
  f.sqlite.exec("DELETE FROM ad_posts WHERE id = 'A'");
  await f.tick();
  await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'C', 'C']);
});

test('fully failed advertisement delivery does not advance the rotation cursor', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.ad('A');
  f.ad('B');
  f.enableAds();
  const successFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, description: 'test failure' }, { status: 503 }));
  await f.tick();
  assert.equal(f.sqlite.prepare("SELECT ad_rotation_id FROM categories WHERE id = 'category'").get().ad_rotation_id, null);
  t.mock.method(globalThis, 'fetch', successFetch);
  await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A']);
});

test('stored rotation survives a new environment and appends newly added advertisements', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.ad('A');
  f.ad('B');
  f.enableAds();
  await f.tick();
  f.ad('C', '2026-01-02T00:00:00.000Z');
  f.sqlite.exec("UPDATE categories SET ad_last_published_at = NULL WHERE id = 'category'");
  await runServerScheduledTasks({ DB: databaseAdapter(f.sqlite) });
  await f.tick();
  await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'B', 'C', 'A']);
});

test('collection status is checked again after loading the ordinary post image', async (t) => {
  const f = fixture(t);
  f.channel('ordinary');
  f.article('post');
  f.sqlite.exec("UPDATE ai_thumbnails SET asset_url = '/api/assets/default/thumb-post.png' WHERE article_id = 'post'");
  f.env.ASSETS = {
    async get() {
      f.sqlite.exec("UPDATE channels SET is_collected = 1 WHERE id = 'ordinary'");
      return { async arrayBuffer() { return new ArrayBuffer(1); } };
    },
  };
  const response = await f.request('posts/post/publish', 'POST');
  assert.equal(response.status, 409);
  assert.match(response.body.message, /已收录/);
  assert.equal(f.deliveries.length, 0);
});

test('manual advertisement publishing sends only the selected ad to collected active channels', async (t) => {
  const f = fixture(t);
  f.channel('ordinary');
  f.channel('collected', true);
  f.channel('inactive', true, 'INACTIVE');
  f.ad('A');
  f.ad('B');
  assert.equal((await f.request('ads/B/publish', 'POST')).status, 200);
  assert.deepEqual(f.deliveries.map((d) => [d.chat_id, d.caption]), [['collected', 'B']]);
  assert.equal(f.sqlite.prepare("SELECT ad_rotation_id FROM categories WHERE id = 'category'").get().ad_rotation_id, null);
});
