import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { app, ownedPostMarker, runServerScheduledTasks } from '../../core/src/index.ts';
import { compileTelegramCustomEmoji, prepareTelegramCaption, telegramClipboardToMarkup } from '../../core/src/telegram-emoji.ts';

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
  sqlite.exec(`
    ALTER TABLE categories ADD COLUMN ad_cleanup_mode TEXT NOT NULL DEFAULT 'OFF';
    ALTER TABLE categories ADD COLUMN cleanup_log_retention_days INTEGER NOT NULL DEFAULT 30;
    ALTER TABLE channels ADD COLUMN ad_cleanup_enabled INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE channels ADD COLUMN replace_previous_push INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE channels ADD COLUMN push_ttl_minutes INTEGER;
    ALTER TABLE categories ADD COLUMN post_rotation_created_at TEXT;
    ALTER TABLE categories ADD COLUMN post_rotation_id TEXT;
    ALTER TABLE ai_api_keys ADD COLUMN kind TEXT NOT NULL DEFAULT 'TEXT';
    ALTER TABLE bots ADD COLUMN webhook_secret TEXT;
    CREATE TABLE outbound_channel_messages (
      tenant_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delete_at TEXT,
      PRIMARY KEY (tenant_id, chat_id, message_id)
    );
    CREATE TABLE ad_block_rules (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      match_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE channel_cleanup_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      snippet TEXT,
      retry_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, chat_id, message_id)
    );
    ALTER TABLE channel_cleanup_logs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE channel_post_buffer (
      tenant_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      media_group_id TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, chat_id, message_id)
    );
    CREATE TABLE channel_cleanup_groups (
      tenant_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      media_group_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, chat_id, media_group_id)
    );
  `);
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
  let messageId = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.telegram\.org\/botfake-token\/send(Message|Photo)$/);
    if (typeof options.body === 'string') deliveries.push(JSON.parse(options.body));
    else deliveries.push({ chat_id: String(options.body.get('chat_id')), caption: String(options.body.get('caption')), photo: options.body.get('photo') instanceof Blob });
    messageId += 1;
    return Response.json({ ok: true, result: { message_id: messageId } });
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
      .run(id, 'default', 'parent', id, id, 'https://example.test/image.png', status, createdAt, createdAt);
  }
  async function request(path, method = 'GET') {
    const owner = path === 'ads' || path.startsWith('ads/') ? 'parent' : 'category';
    const response = await app.request(`/api/categories/${owner}/${path}`, {
      method, headers: { cookie: 'tg_session=test-session' },
    }, env);
    return { status: response.status, body: await response.json() };
  }
  function enableAds() {
    sqlite.exec('UPDATE categories SET ad_pool_enabled = 1 WHERE id = \'parent\'');
  }
  async function tick() {
    sqlite.exec("UPDATE categories SET ad_last_published_at = NULL WHERE id = 'parent'");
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
  assert.equal((await f.request('posts/post/publish', 'POST')).status, 200);
  assert.deepEqual(f.deliveries.map((d) => d.chat_id), ['ordinary', 'ordinary']);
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

test('ordinary posts rotate through generation history and wrap', async (t) => {
  const f = fixture(t);
  f.channel('ordinary');
  f.article('A');
  f.article('B');
  f.sqlite.exec("UPDATE ai_articles SET created_at = '2026-01-02T00:00:00.000Z' WHERE id = 'B'");
  f.sqlite.exec("UPDATE categories SET publish_interval_hours = 8 WHERE id = 'category'");
  await runServerScheduledTasks(f.env);
  f.sqlite.exec("UPDATE categories SET post_last_cycle_at = NULL WHERE id = 'category'");
  await runServerScheduledTasks(f.env);
  f.sqlite.exec("UPDATE categories SET post_last_cycle_at = NULL WHERE id = 'category'");
  await runServerScheduledTasks(f.env);
  assert.deepEqual(f.deliveries.map((item) => item.text.split('\n')[0]), ['A', 'B', 'A']);
  const pending = await f.request('posts');
  assert.equal(pending.body.counts.pending, 2);
  assert.deepEqual(pending.body.data.map((post) => post.id), ['B', 'A']);
});

test('cleanup applies to uncollected channels when the category mode is on', async (t) => {
  const f = fixture(t);
  f.channel('ordinary');
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec("UPDATE channels SET chat_id = '-100789', ad_cleanup_enabled = 0 WHERE id = 'ordinary'");
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'DELETE' WHERE id = 'category'");
  f.sqlite.exec("UPDATE bots SET webhook_secret = 'secret' WHERE id = 'bot'");
  f.sqlite.prepare('INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('rule', 'default', 'parent', 'KEYWORD', '赞助', timestamp, timestamp);
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /\/botfake-token\/deleteMessage$/);
    deleted.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });
  const response = await app.request('/api/telegram/webhook/bot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'secret' },
    body: JSON.stringify({ update_id: 1, channel_post: { message_id: 8, chat: { id: -100789 }, text: '欢迎赞助' } }),
  }, f.env);
  assert.equal(response.status, 200);
  assert.deepEqual(deleted, [{ chat_id: '-100789', message_id: 8 }]);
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
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'A', 'B', 'B', 'C', 'C', 'A', 'A'].map((item) => `${item}${ownedPostMarker}`));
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
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'C', 'C'].map((item) => `${item}${ownedPostMarker}`));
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
  assert.equal(f.sqlite.prepare("SELECT ad_rotation_id FROM categories WHERE id = 'parent'").get().ad_rotation_id, null);
  t.mock.method(globalThis, 'fetch', successFetch);
  await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), [`A${ownedPostMarker}`]);
});

test('stored rotation survives a new environment and appends newly added advertisements', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.ad('A');
  f.ad('B');
  f.enableAds();
  await f.tick();
  f.ad('C', '2026-01-02T00:00:00.000Z');
  f.sqlite.exec("UPDATE categories SET ad_last_published_at = NULL WHERE id = 'parent'");
  await runServerScheduledTasks({ DB: databaseAdapter(f.sqlite) });
  await f.tick();
  await f.tick();
  assert.deepEqual(f.deliveries.map((d) => d.caption), ['A', 'B', 'C', 'A'].map((item) => `${item}${ownedPostMarker}`));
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
  assert.deepEqual(f.deliveries.map((d) => [d.chat_id, d.caption]), [['collected', `B${ownedPostMarker}`]]);
  assert.equal(f.sqlite.prepare("SELECT ad_rotation_id FROM categories WHERE id = 'parent'").get().ad_rotation_id, null);
});

test('collected channels in every child category rotate the parent ad pool', async (t) => {
  const f = fixture(t);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.channel('collected', true);
  f.sqlite.prepare("INSERT INTO categories (id, tenant_id, parent_id, name, created_at, updated_at) VALUES ('sibling', 'default', 'parent', 'Sibling', ?, ?)").run(timestamp, timestamp);
  f.sqlite.prepare("INSERT INTO channels (id, category_id, name, chat_id, is_collected, status, created_at, updated_at) VALUES ('sibling-channel', 'sibling', 'sibling', 'sibling-chat', 1, 'ACTIVE', ?, ?)").run(timestamp, timestamp);
  f.ad('A');
  f.enableAds();
  const childPool = await app.request('/api/categories/category/ads', { headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(childPool.status, 409);
  await f.tick();
  assert.deepEqual(f.deliveries.map((item) => item.chat_id).sort(), ['collected', 'sibling-chat']);
  assert.ok(f.deliveries.every((item) => item.caption === `A${ownedPostMarker}`));
});

test('cleanup webhook records or deletes only matching posts and keeps owned posts', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec("UPDATE channels SET ad_cleanup_enabled = 1, chat_id = '-100123' WHERE id = 'collected'");
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'OBSERVE' WHERE id = 'category'");
  f.sqlite.exec("UPDATE bots SET webhook_secret = 'secret' WHERE id = 'bot'");
  f.sqlite.prepare('INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('rule', 'default', 'parent', 'KEYWORD', '赞助', timestamp, timestamp);
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /\/botfake-token\/deleteMessage$/);
    deleted.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });
  async function post(update, secret = 'secret') {
    return app.request('/api/telegram/webhook/bot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
      body: JSON.stringify(update),
    }, f.env);
  }
  assert.equal((await post({ update_id: 1, channel_post: { message_id: 1, chat: { id: -100123 }, text: '赞助' } }, 'wrong')).status, 401);
  assert.equal((await post({ update_id: 2, channel_post: { message_id: 2, chat: { id: -100123 }, text: `正文${ownedPostMarker}` } })).status, 200);
  assert.equal((await post({ update_id: 3, channel_post: { message_id: 3, chat: { id: -100123 }, text: '索引目录' } })).status, 200);
  assert.equal((await post({ update_id: 4, channel_post: { message_id: 4, chat: { id: -100123 }, text: '欢迎赞助' } })).status, 200);
  assert.equal(deleted.length, 0);
  assert.equal(f.sqlite.prepare("SELECT action FROM channel_cleanup_logs WHERE message_id = 4").get().action, 'OBSERVED');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM channel_cleanup_logs').get().total, 1);
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'DELETE' WHERE id = 'category'");
  assert.equal((await post({ update_id: 5, channel_post: { message_id: 5, chat: { id: -100123 }, text: '再次赞助' } })).status, 200);
  assert.equal((await post({ update_id: 6, channel_post: { message_id: 10, media_group_id: 'album', chat: { id: -100123 }, text: '索引图片' } })).status, 200);
  assert.equal((await post({ update_id: 7, channel_post: { message_id: 11, media_group_id: 'album', chat: { id: -100123 }, caption: '相册赞助', reply_markup: { inline_keyboard: [[{ text: '打开', url: 'https://spam.example/a' }]] } } })).status, 200);
  assert.deepEqual(deleted.map((item) => item.message_id).sort((left, right) => left - right), [5, 10, 11]);
  assert.equal(f.sqlite.prepare("SELECT action FROM channel_cleanup_logs WHERE message_id = 2").get(), undefined);
});

test('cleanup webhook deletes a matching post received by a bot from another category', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec("UPDATE channels SET ad_cleanup_enabled = 1, chat_id = '-100123' WHERE id = 'collected'");
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'DELETE' WHERE id = 'category'");
  f.sqlite.prepare("INSERT INTO categories (id, tenant_id, name, created_at, updated_at) VALUES ('other-parent', 'default', 'Other', ?, ?)").run(timestamp, timestamp);
  f.sqlite.prepare("INSERT INTO bots (id, category_id, name, token_ciphertext, status, webhook_secret, created_at, updated_at) VALUES ('other-bot', 'other-parent', 'Other bot', 'other-token', 'ACTIVE', 'secret', ?, ?)").run(timestamp, timestamp);
  f.sqlite.prepare('INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('rule', 'default', 'parent', 'KEYWORD', '赞助', timestamp, timestamp);
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /\/botother-token\/deleteMessage$/);
    deleted.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: true });
  });
  const response = await app.request('/api/telegram/webhook/other-bot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'secret' },
    body: JSON.stringify({ update_id: 1, channel_post: { message_id: 9, chat: { id: -100123 }, text: '欢迎赞助' } }),
  }, f.env);
  assert.equal(response.status, 200);
  assert.deepEqual(deleted, [{ chat_id: '-100123', message_id: 9 }]);
  assert.equal(f.sqlite.prepare("SELECT action FROM channel_cleanup_logs WHERE message_id = 9").get().action, 'DELETED');
});

test('cleanup rules belong to the parent category and apply to every child', async (t) => {
  const f = fixture(t);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec("UPDATE bots SET webhook_secret = 'secret' WHERE id = 'bot'");
  f.sqlite.prepare("INSERT INTO categories (id, tenant_id, parent_id, name, created_at, updated_at) VALUES ('sibling', 'default', 'parent', 'Sibling', ?, ?)").run(timestamp, timestamp);
  f.sqlite.prepare("INSERT INTO channels (id, category_id, name, chat_id, is_collected, status, ad_cleanup_enabled, created_at, updated_at) VALUES ('sibling-channel', 'sibling', 'sibling', '-100456', 1, 'ACTIVE', 1, ?, ?)").run(timestamp, timestamp);
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'DELETE' WHERE id = 'sibling'");
  const created = await app.request('/api/categories/category/ad-cleanup/rules', {
    method: 'POST',
    headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
    body: JSON.stringify({ matchType: 'KEYWORD', pattern: '赞助' }),
  }, f.env);
  assert.equal(created.status, 201);
  assert.equal(f.sqlite.prepare('SELECT category_id FROM ad_block_rules').get().category_id, 'parent');
  f.sqlite.prepare('INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('local-rule', 'default', 'sibling', 'KEYWORD', '独家', timestamp, timestamp);
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/deleteMessage')) {
      deleted.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: true });
    }
    return Response.json({ ok: true, result: { url: '' } });
  });
  const parentView = await app.request('/api/categories/parent/ad-cleanup', { headers: { cookie: 'tg_session=test-session' } }, f.env);
  const childView = await app.request('/api/categories/sibling/ad-cleanup', { headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(parentView.status, 200);
  assert.equal(childView.status, 200);
  const parentBody = await parentView.json();
  const childBody = await childView.json();
  assert.deepEqual(parentBody.data.rules.map((rule) => rule.pattern), ['赞助']);
  assert.deepEqual(childBody.data.rules.map((rule) => rule.pattern), ['赞助']);
  const modeOnParent = await app.request('/api/categories/parent/ad-cleanup', {
    method: 'PUT',
    headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'DELETE' }),
  }, f.env);
  assert.equal(modeOnParent.status, 409);
  async function post(text, messageId) {
    return app.request('/api/telegram/webhook/bot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'secret' },
      body: JSON.stringify({ update_id: messageId, channel_post: { message_id: messageId, chat: { id: -100456 }, text } }),
    }, f.env);
  }
  assert.equal((await post('独家广告', 21)).status, 200);
  assert.equal(deleted.length, 0);
  assert.equal((await post('欢迎赞助', 22)).status, 200);
  assert.deepEqual(deleted, [{ chat_id: '-100456', message_id: 22 }]);
});

test('ordinary user stays in their own workspace when the browser sends another tenant', async (t) => {
  const f = fixture(t);
  const response = await app.request('/api/categories', {
    headers: { cookie: 'tg_session=test-session', 'x-tenant-id': 'someone-else' },
  }, f.env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.some((item) => item.id === 'category'), true);
});

test('title creation rejects url topics and limits a category to 20 titles in 10 minutes', async (t) => {
  const f = fixture(t);
  async function create(topic, count = 1) {
    const response = await app.request('/api/categories/category/ai/titles', {
      method: 'POST',
      headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
      body: JSON.stringify({ topic, count }),
    }, f.env);
    return { status: response.status, body: await response.json() };
  }
  const urlTopic = await create('http://172.18.0.6/api/auth/login');
  assert.equal(urlTopic.status, 400);
  assert.equal(urlTopic.body.message, '选题不能是网址');
  const encoded = await create('T308aHR0cDovLzE3Mi4xOC4wLjYvdjE~hw23l');
  assert.equal(encoded.status, 400);
  const recent = new Date().toISOString();
  for (let index = 0; index < 20; index += 1) {
    f.sqlite.prepare('INSERT INTO ai_titles (id, tenant_id, category_id, topic, title, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`flood-${index}`, 'default', 'category', '正常选题', `标题${index}`, recent);
  }
  const limited = await create('云服务器开户', 1);
  assert.equal(limited.status, 429);
  assert.match(limited.body.message, /10 分钟/);
});

test('media library settings are global and hide stored secrets', async (t) => {
  const f = fixture(t);
  f.sqlite.exec(readFileSync(new URL('../sql/0012_media_library.sql', import.meta.url), 'utf8'));
  const timestamp = '2026-01-01T00:00:00.000Z';
  const secret = 'secret-access-key1';
  const accessKey = 'access-key-id-1234';
  const payload = {
    enabled: true,
    endpoint: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    region: 'auto',
    bucket: 'shared-media',
    accessKeyId: accessKey,
    secretAccessKey: secret,
    publicBaseUrl: 'https://1.1.1.1/library/',
    forcePathStyle: true,
  };
  async function call(path, method, body, cookie = 'tg_session=test-session', tenant = 'default') {
    const response = await app.request(path, {
      method,
      headers: { cookie, 'content-type': 'application/json', 'x-tenant-id': tenant },
      body: body ? JSON.stringify(body) : undefined,
    }, f.env);
    return { status: response.status, body: await response.json() };
  }
  const initial = await call('/api/media-settings', 'GET');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.configured, false);
  const denied = await call('/api/media-settings', 'PUT', payload);
  assert.equal(denied.status, 403);
  f.sqlite.prepare("INSERT INTO platform_admins (user_id, status, created_at) VALUES ('user', 'ACTIVE', ?)").run(timestamp);
  const blocked = await call('/api/media-settings', 'PUT', { ...payload, endpoint: 'https://127.0.0.1' });
  assert.equal(blocked.status, 400);
  const unprobed = await call('/api/media-settings/test', 'POST', payload);
  assert.equal(unprobed.status, 400);
  const probes = [];
  f.env.probeMediaStore = async (settings) => {
    probes.push(settings);
    if (settings.bucket === 'missing-bucket') throw new Error('存储桶不存在');
  };
  const disabled = await call('/api/media-settings', 'PUT', { ...payload, enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(probes.length, 0);
  assert.equal(disabled.body.data.enabled, false);
  const saved = await call('/api/media-settings', 'PUT', payload);
  assert.equal(saved.status, 200);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].bucket, 'shared-media');
  assert.equal(probes[0].endpoint, 'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com');
  const serialized = JSON.stringify(saved.body);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes(accessKey), false);
  assert.equal(saved.body.data.endpoint, 'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com');
  assert.equal(saved.body.data.publicBaseUrl, 'https://1.1.1.1/library');
  assert.equal(saved.body.data.forcePathStyle, true);
  assert.equal(saved.body.data.enabled, true);
  f.sqlite.prepare("INSERT INTO tenants (id, name, slug, created_at) VALUES ('other', 'Other', 'other-workspace', ?)").run(timestamp);
  f.sqlite.prepare("INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, workspace_id, created_at, updated_at) VALUES ('other-user', 'other', 'Other', 'unused', 'unused', 1, 'other', ?, ?)").run(timestamp, timestamp);
  const otherHash = createHash('sha256').update('other-session').digest('base64url');
  f.sqlite.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, 'other-user', '2999-01-01T00:00:00.000Z', ?)").run(otherHash, timestamp);
  const shared = await call('/api/media-settings', 'GET', null, 'tg_session=other-session', 'someone-else');
  assert.equal(shared.status, 200);
  assert.equal(shared.body.data.bucket, 'shared-media');
  assert.equal(shared.body.data.endpoint, saved.body.data.endpoint);
  assert.equal(JSON.stringify(shared.body).includes(secret), false);
  const otherDenied = await call('/api/media-settings', 'PUT', payload, 'tg_session=other-session', 'someone-else');
  assert.equal(otherDenied.status, 403);
  const kept = await call('/api/media-settings', 'PUT', { ...payload, accessKeyId: '', secretAccessKey: '' });
  assert.equal(kept.status, 200);
  const stored = f.sqlite.prepare("SELECT access_key_id, secret_access_key FROM app_media_settings WHERE id = 'default'").get();
  assert.equal(stored.access_key_id, accessKey);
  assert.equal(stored.secret_access_key, secret);
  const failed = await call('/api/media-settings', 'PUT', { ...payload, bucket: 'missing-bucket' });
  assert.equal(failed.status, 400);
  assert.equal(failed.body.message, '存储桶不存在');
  assert.equal(f.sqlite.prepare("SELECT bucket FROM app_media_settings WHERE id = 'default'").get().bucket, 'shared-media');
  const tested = await call('/api/media-settings/test', 'POST', { ...payload, accessKeyId: '', secretAccessKey: '' });
  assert.equal(tested.status, 200);
  assert.equal(tested.body.data.ok, true);
  assert.equal(probes.at(-1).secretAccessKey, secret);
});

test('uploaded advertisement images are stored in the shared library and sent from there', async (t) => {
  const f = fixture(t);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec(readFileSync(new URL('../sql/0012_media_library.sql', import.meta.url), 'utf8'));
  f.sqlite.prepare(`INSERT INTO app_media_settings (
    id, enabled, endpoint, region, bucket, access_key_id, access_key_hint, secret_access_key, secret_hint, public_base_url, force_path_style, updated_at
  ) VALUES ('default', 1, 'https://example.com', 'auto', 'shared-media', '', '', '', '', 'https://cdn.example.com/media', 0, ?)`).run(timestamp);
  const stored = new Map();
  f.env.ASSETS = {
    async put(key, value, options) {
      const bytes = value instanceof ArrayBuffer ? Buffer.from(value) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      stored.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
    },
    async get(key) {
      const item = stored.get(key);
      if (!item) return null;
      const body = item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength);
      return { body, arrayBuffer: async () => body, httpMetadata: { contentType: item.contentType } };
    },
    async delete(keys) {
      for (const key of (Array.isArray(keys) ? keys : [keys])) stored.delete(key);
    },
    async list() {
      return { objects: [...stored.keys()].map((key) => ({ key })), truncated: false };
    },
  };
  const headers = { cookie: 'tg_session=test-session' };
  async function upload(bytes, name, type, category = 'parent') {
    const form = new FormData();
    form.set('file', new File([bytes], name, { type }));
    const response = await app.request(`/api/categories/${category}/ads/images`, { method: 'POST', headers, body: form }, f.env);
    return { status: response.status, body: await response.json() };
  }
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.equal((await upload(png, 'ad.png', 'image/png', 'category')).status, 409);
  const text = await upload(Uint8Array.from([0x68, 0x69]), 'note.txt', 'text/plain');
  assert.equal(text.status, 400);
  assert.equal(text.body.message, '只支持 JPG、PNG、WEBP、GIF');
  const uploaded = await upload(png, 'ad.png', 'image/png');
  assert.equal(uploaded.status, 201);
  assert.match(uploaded.body.data.imageUrl, /^https:\/\/cdn\.example\.com\/media\/ads\/default\/adimg_[a-z0-9]+\.png$/);
  const filename = uploaded.body.data.imageUrl.split('/').pop();
  assert.equal(stored.has(`ads/default/${filename}`), true);
  const image = await app.request(`/api/ad-images/default/${filename}`, { headers }, f.env);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await image.arrayBuffer()).equals(Buffer.from(png)), true);
  f.sqlite.prepare("INSERT INTO tenants (id, name, slug, created_at) VALUES ('other', 'Other', 'other-ad', ?)").run(timestamp);
  f.sqlite.prepare("INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, workspace_id, created_at, updated_at) VALUES ('other-user', 'other', 'Other', 'unused', 'unused', 1, 'other', ?, ?)").run(timestamp, timestamp);
  const otherHash = createHash('sha256').update('other-session').digest('base64url');
  f.sqlite.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, 'other-user', '2999-01-01T00:00:00.000Z', ?)").run(otherHash, timestamp);
  const hidden = await app.request(`/api/ad-images/default/${filename}`, { headers: { cookie: 'tg_session=other-session' } }, f.env);
  assert.equal(hidden.status, 404);
  f.channel('collected', true);
  const created = await app.request('/api/categories/parent/ads', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ content: '活动文案', imageUrl: uploaded.body.data.imageUrl, buttons: [] }),
  }, f.env);
  assert.equal(created.status, 201);
  const ad = await created.json();
  const published = await app.request(`/api/categories/parent/ads/${ad.data.id}/publish`, { method: 'POST', headers }, f.env);
  assert.equal(published.status, 200);
  assert.equal(f.deliveries.at(-1).chat_id, 'collected');
  assert.equal(f.deliveries.at(-1).photo, true);
  assert.match(f.deliveries.at(-1).caption, /活动文案/);
  const replaced = await upload(png, 'next.png', 'image/png');
  const updated = await app.request(`/api/categories/parent/ads/${ad.data.id}`, {
    method: 'PATCH',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ imageUrl: replaced.body.data.imageUrl }),
  }, f.env);
  assert.equal(updated.status, 200);
  assert.equal(stored.has(`ads/default/${filename}`), false);
  const removed = await app.request(`/api/categories/parent/ads/${ad.data.id}`, { method: 'DELETE', headers }, f.env);
  assert.equal(removed.status, 200);
  assert.equal(stored.size, 0);
});

test('advertisement captions keep Telegram editor custom emoji ids', async (t) => {
  const emojiId = '5368324170671202286';
  const compiled = compileTelegramCustomEmoji(`你好 <tg-emoji emoji-id="${emojiId}">😀</tg-emoji> 世界`);
  assert.equal(compiled.text, '你好 😀 世界');
  assert.deepEqual(compiled.entities, [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: emojiId }]);
  const markdown = compileTelegramCustomEmoji(`你好 [😀](tg://emoji?id=${emojiId}) 世界`);
  assert.deepEqual(markdown, compiled);
  const pasted = telegramClipboardToMarkup(`<p>你好 <img alt="😀" data-document-id="${emojiId}" src="emoji://${emojiId}"> 世界</p>`);
  assert.equal(pasted, `你好 <tg-emoji emoji-id="${emojiId}">😀</tg-emoji> 世界`);
  assert.equal(telegramClipboardToMarkup('<p>普通文字</p>'), null);
  const clipped = prepareTelegramCaption('😀你好', 3, ownedPostMarker);
  assert.equal(clipped.text, `…${ownedPostMarker}`);
  const dropped = prepareTelegramCaption(`<tg-emoji emoji-id="${emojiId}">😀</tg-emoji>你好`, 3, ownedPostMarker);
  assert.equal(dropped.text, `…${ownedPostMarker}`);
  assert.deepEqual(dropped.entities, []);
  const f = fixture(t);
  f.channel('collected', true);
  const created = await app.request('/api/categories/parent/ads', {
    method: 'POST',
    headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
    body: JSON.stringify({ content: `你好 <tg-emoji emoji-id="${emojiId}">😀</tg-emoji>`, imageUrl: 'https://example.com/image.png', buttons: [] }),
  }, f.env);
  assert.equal(created.status, 201);
  const ad = await created.json();
  assert.equal(ad.data.name, '你好 😀');
  const published = await app.request(`/api/categories/parent/ads/${ad.data.id}/publish`, { method: 'POST', headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(published.status, 200);
  assert.equal(f.deliveries.at(-1).caption, `你好 😀${ownedPostMarker}`);
  assert.deepEqual(f.deliveries.at(-1).caption_entities, [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: emojiId }]);
});

test('cleanup logs can be cleared and expire after the configured number of days', async (t) => {
  const f = fixture(t);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.prepare("INSERT INTO categories (id, tenant_id, parent_id, name, created_at, updated_at) VALUES ('sibling', 'default', 'parent', 'Sibling', ?, ?)").run(timestamp, timestamp);
  const initial = await app.request('/api/categories/parent/ad-cleanup', { headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).data.logRetentionDays, 30);
  const rejected = await app.request('/api/categories/category/ad-cleanup/logs', {
    method: 'PUT',
    headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
    body: JSON.stringify({ retentionDays: 0 }),
  }, f.env);
  assert.equal(rejected.status, 400);
  const saved = await app.request('/api/categories/category/ad-cleanup/logs', {
    method: 'PUT',
    headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
    body: JSON.stringify({ retentionDays: 7 }),
  }, f.env);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).data.logRetentionDays, 7);
  assert.equal(f.sqlite.prepare('SELECT cleanup_log_retention_days AS days FROM categories WHERE id = ?').get('parent').days, 7);
  const insertLog = f.sqlite.prepare('INSERT INTO channel_cleanup_logs (id, tenant_id, category_id, channel_id, chat_id, message_id, action, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insertLog.run('old-log', 'default', 'category', 'channel', '-100', 1, 'DELETED', 'old', '2020-01-01T00:00:00.000Z');
  insertLog.run('fresh-log', 'default', 'category', 'channel', '-100', 2, 'DELETED', 'fresh', new Date().toISOString());
  insertLog.run('sibling-old', 'default', 'sibling', 'channel', '-100', 3, 'OBSERVED', 'old sibling', '2020-01-01T00:00:00.000Z');
  await runServerScheduledTasks(f.env);
  assert.equal(f.sqlite.prepare('SELECT id FROM channel_cleanup_logs WHERE id = ?').get('old-log'), undefined);
  assert.equal(f.sqlite.prepare('SELECT id FROM channel_cleanup_logs WHERE id = ?').get('sibling-old'), undefined);
  assert.equal(f.sqlite.prepare('SELECT id FROM channel_cleanup_logs WHERE id = ?').get('fresh-log').id, 'fresh-log');
  insertLog.run('pending-log', 'default', 'category', 'channel', '-100', 4, 'PENDING', 'retry', '2020-01-01T00:00:00.000Z');
  const cleared = await app.request('/api/categories/category/ad-cleanup/logs', { method: 'DELETE', headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(cleared.status, 200);
  assert.equal(f.sqlite.prepare('SELECT id FROM channel_cleanup_logs WHERE id = ?').get('fresh-log'), undefined);
  assert.equal(f.sqlite.prepare('SELECT action FROM channel_cleanup_logs WHERE id = ?').get('pending-log').action, 'PENDING');
  insertLog.run('sibling-fresh', 'default', 'sibling', 'channel', '-100', 5, 'DELETED', 'fresh sibling', new Date().toISOString());
  const clearedParent = await app.request('/api/categories/parent/ad-cleanup/logs', { method: 'DELETE', headers: { cookie: 'tg_session=test-session' } }, f.env);
  assert.equal(clearedParent.status, 200);
  assert.equal(f.sqlite.prepare('SELECT id FROM channel_cleanup_logs WHERE id = ?').get('sibling-fresh'), undefined);
  assert.equal(f.sqlite.prepare('SELECT action FROM channel_cleanup_logs WHERE id = ?').get('pending-log').action, 'PENDING');
});

test('cleanup retries a network failure and leaves a permanent Telegram error failed', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  const timestamp = '2026-01-01T00:00:00.000Z';
  f.sqlite.exec("UPDATE channels SET ad_cleanup_enabled = 1, chat_id = '-100123' WHERE id = 'collected'");
  f.sqlite.exec("UPDATE categories SET ad_cleanup_mode = 'DELETE' WHERE id = 'category'");
  f.sqlite.exec("UPDATE bots SET webhook_secret = 'secret' WHERE id = 'bot'");
  f.sqlite.prepare('INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('rule', 'default', 'parent', 'KEYWORD', '赞助', timestamp, timestamp);
  async function post(messageId) {
    return app.request('/api/telegram/webhook/bot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'secret' },
      body: JSON.stringify({ update_id: messageId, channel_post: { message_id: messageId, chat: { id: -100123 }, text: '欢迎赞助' } }),
    }, f.env);
  }
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  assert.equal((await post(21)).status, 200);
  const retrying = f.sqlite.prepare('SELECT action, attempt_count, retry_at, reason FROM channel_cleanup_logs WHERE message_id = 21').get();
  assert.equal(retrying.action, 'PENDING');
  assert.equal(retrying.attempt_count, 1);
  assert.ok(Date.parse(retrying.retry_at) > Date.now());
  assert.match(retrying.reason, /命中关键词：赞助：fetch failed/);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, error_code: 403, description: 'Forbidden: not enough rights to delete messages' }));
  assert.equal((await post(22)).status, 200);
  const denied = f.sqlite.prepare('SELECT action, attempt_count, retry_at FROM channel_cleanup_logs WHERE message_id = 22').get();
  assert.equal(denied.action, 'FAILED');
  assert.equal(denied.attempt_count, 1);
  assert.equal(denied.retry_at, null);
  f.sqlite.prepare("INSERT INTO channel_cleanup_logs (id, tenant_id, category_id, channel_id, chat_id, message_id, action, reason, attempt_count, created_at) VALUES ('legacy-fail', 'default', 'category', 'collected', '-100123', 23, 'FAILED', '命中关键词：搜索引擎：fetch failed', 0, ?)").run(new Date().toISOString());
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/deleteMessage')) {
      deleted.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: true });
    }
    return Response.json({ ok: true, result: {} });
  });
  await runServerScheduledTasks(f.env);
  assert.deepEqual(deleted.map((item) => item.message_id), [23]);
  assert.equal(f.sqlite.prepare('SELECT action FROM channel_cleanup_logs WHERE message_id = 23').get().action, 'DELETED');
  assert.equal(f.sqlite.prepare('SELECT action FROM channel_cleanup_logs WHERE message_id = 21').get().action, 'PENDING');
  assert.equal(f.sqlite.prepare('SELECT action FROM channel_cleanup_logs WHERE message_id = 22').get().action, 'FAILED');
  f.sqlite.prepare("UPDATE channel_cleanup_logs SET action = 'PENDING', attempt_count = 7, retry_at = ? WHERE message_id = 21").run(new Date(Date.now() - 1000).toISOString());
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  await runServerScheduledTasks(f.env);
  const exhausted = f.sqlite.prepare('SELECT action, attempt_count, retry_at FROM channel_cleanup_logs WHERE message_id = 21').get();
  assert.equal(exhausted.action, 'FAILED');
  assert.equal(exhausted.attempt_count, 8);
  assert.equal(exhausted.retry_at, null);
});

test('collected channels replace the previous ad and expire the new one', async (t) => {
  const f = fixture(t);
  f.channel('collected', true);
  f.ad('A');
  f.ad('B');
  f.enableAds();
  f.sqlite.exec("UPDATE channels SET replace_previous_push = 1, push_ttl_minutes = 5 WHERE id = 'collected'");
  const deleted = [];
  let messageId = 40;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = String(url).split('/').pop();
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : { chat_id: String(options.body.get('chat_id')) };
    if (method === 'deleteMessage') {
      deleted.push(body.message_id);
      return Response.json({ ok: true, result: true });
    }
    messageId += 1;
    return Response.json({ ok: true, result: { message_id: messageId } });
  });
  await f.tick();
  const first = f.sqlite.prepare('SELECT message_id, delete_at FROM outbound_channel_messages WHERE chat_id = ? AND source = ?').get('collected', 'AD');
  assert.deepEqual(deleted, []);
  assert.equal(first.message_id, 41);
  const firstDelay = Date.parse(first.delete_at) - Date.now();
  assert.ok(firstDelay > 4 * 60 * 1000 && firstDelay < 6 * 60 * 1000);
  await f.tick();
  assert.deepEqual(deleted, [41]);
  const rows = f.sqlite.prepare('SELECT message_id, delete_at FROM outbound_channel_messages WHERE chat_id = ? AND source = ? ORDER BY message_id').all('collected', 'AD');
  assert.equal(rows[0].delete_at, null);
  assert.equal(rows[1].message_id, 42);
  assert.ok(Date.parse(rows[1].delete_at) > Date.now());
  f.sqlite.prepare("INSERT INTO outbound_channel_messages (tenant_id, chat_id, message_id, source, created_at, delete_at) VALUES ('default', 'collected', 7, 'POST', ?, ?)").run('2026-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z');
  f.sqlite.prepare('UPDATE outbound_channel_messages SET delete_at = ? WHERE message_id = 42').run(new Date(Date.now() - 1000).toISOString());
  f.sqlite.exec("UPDATE categories SET ad_last_published_at = '2999-01-01T00:00:00.000Z' WHERE id = 'parent'");
  await runServerScheduledTasks(f.env);
  assert.deepEqual(deleted, [41, 42]);
  assert.equal(f.sqlite.prepare('SELECT delete_at FROM outbound_channel_messages WHERE message_id = 42').get().delete_at, null);
  assert.equal(f.sqlite.prepare('SELECT delete_at FROM outbound_channel_messages WHERE message_id = 7').get().delete_at, '2020-01-01T00:00:00.000Z');
});

test('push deletion settings require a collected channel and delete permission', async (t) => {
  const f = fixture(t);
  f.channel('ordinary');
  f.channel('collected', true);
  async function patch(id, body) {
    const response = await app.request(`/api/categories/category/channels/${id}`, {
      method: 'PATCH',
      headers: { cookie: 'tg_session=test-session', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, f.env);
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await patch('ordinary', { replacePreviousPush: true })).status, 409);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('/getMe')) return Response.json({ ok: true, result: { id: 7 } });
    if (String(url).endsWith('/getChatMember')) return Response.json({ ok: true, result: { status: 'administrator', can_delete_messages: false } });
    return Response.json({ ok: true, result: true });
  });
  const denied = await patch('collected', { replacePreviousPush: true });
  assert.equal(denied.status, 409);
  assert.match(denied.body.message, /删除消息/);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('/getMe')) return Response.json({ ok: true, result: { id: 7 } });
    if (String(url).endsWith('/getChatMember')) return Response.json({ ok: true, result: { status: 'administrator', can_delete_messages: true } });
    return Response.json({ ok: true, result: true });
  });
  const enabled = await patch('collected', { replacePreviousPush: true, pushTtlMinutes: 15 });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.data.replacePreviousPush, true);
  assert.equal(enabled.body.data.pushTtlMinutes, 15);
  assert.equal((await patch('collected', { pushTtlMinutes: 2000 })).status, 400);
  const cleared = await patch('collected', { isCollected: false });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.replacePreviousPush, false);
  assert.equal(cleared.body.data.pushTtlMinutes, null);
  assert.equal(f.sqlite.prepare('SELECT replace_previous_push, push_ttl_minutes, is_collected FROM channels WHERE id = ?').get('collected').replace_previous_push, 0);
});
