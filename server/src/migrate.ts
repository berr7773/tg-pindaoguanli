import { readFile } from 'node:fs/promises';
import { pool } from './db.js';

const migrations = [
  { id: '0001_server_schema', file: '0001_schema.sql' },
  { id: '0002_ad_interval_hours', file: '0002_ad_interval_hours.sql' },
  { id: '0003_split_ai_base_urls', file: '0003_split_ai_base_urls.sql' },
  { id: '0004_split_ai_credentials', file: '0004_split_ai_credentials.sql' },
  { id: '0005_ai_provider_adapters', file: '0005_ai_provider_adapters.sql' },
  { id: '0006_ad_rotation', file: '0006_ad_rotation.sql' },
  { id: '0007_channel_ad_cleanup', file: '0007_channel_ad_cleanup.sql' },
  { id: '0008_split_ai_keys', file: '0008_split_ai_keys.sql' },
  { id: '0009_auth_login_guard', file: '0009_auth_login_guard.sql' },
  { id: '0010_parent_cleanup_rules', file: '0010_parent_cleanup_rules.sql' },
  { id: '0011_parent_ad_pool', file: '0011_parent_ad_pool.sql' },
  { id: '0012_media_library', file: '0012_media_library.sql' },
  { id: '0013_cleanup_log_retention', file: '0013_cleanup_log_retention.sql' },
  { id: '0014_cleanup_log_retry', file: '0014_cleanup_log_retry.sql' },
  { id: '0015_channel_push_lifetime', file: '0015_channel_push_lifetime.sql' },
  { id: '0016_post_rotation', file: '0016_post_rotation.sql' },
];
const client = await pool.connect();

try {
  await client.query('SELECT pg_advisory_lock($1)', [1_734_221_908]);
  await client.query(`CREATE TABLE IF NOT EXISTS server_migrations (
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  for (const migration of migrations) {
    const applied = await client.query('SELECT id FROM server_migrations WHERE id = $1', [migration.id]);
    if (!applied.rowCount) {
      const sql = await readFile(new URL(`../sql/${migration.file}`, import.meta.url), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO server_migrations (id) VALUES ($1)', [migration.id]);
        await client.query('COMMIT');
        console.log(`已应用数据库迁移 ${migration.id}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } else {
      console.log(`数据库迁移 ${migration.id} 已存在`);
    }
  }
} finally {
  await client.query('SELECT pg_advisory_unlock($1)', [1_734_221_908]).catch(() => undefined);
  client.release();
  await pool.end();
}
