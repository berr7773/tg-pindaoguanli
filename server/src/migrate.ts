import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const migrationId = '0001_server_schema';
const migrationPath = fileURLToPath(new URL('../sql/0001_schema.sql', import.meta.url));
const client = await pool.connect();

try {
  await client.query('SELECT pg_advisory_lock($1)', [1_734_221_908]);
  await client.query(`CREATE TABLE IF NOT EXISTS server_migrations (
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const applied = await client.query('SELECT id FROM server_migrations WHERE id = $1', [migrationId]);
  if (!applied.rowCount) {
    const sql = await readFile(migrationPath, 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO server_migrations (id) VALUES ($1)', [migrationId]);
      await client.query('COMMIT');
      console.log(`已应用数据库迁移 ${migrationId}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } else {
    console.log(`数据库迁移 ${migrationId} 已存在`);
  }
} finally {
  await client.query('SELECT pg_advisory_unlock($1)', [1_734_221_908]).catch(() => undefined);
  client.release();
  await pool.end();
}
