import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { pool } from './db.js';

const sourcePath = process.argv[2];
if (!sourcePath) throw new Error('用法：node dist/import-d1.js /path/to/d1-export.sql');
if (process.env.ALLOW_D1_IMPORT !== 'true') {
  throw new Error('这是覆盖式一次性导入。确认目标 PostgreSQL 可被覆盖后，请设置 ALLOW_D1_IMPORT=true');
}

const tables = [
  'tenants',
  'categories',
  'user_accounts',
  'platform_admins',
  'tenant_members',
  'auth_sessions',
  'bots',
  'buttons',
  'channels',
  'button_templates',
  'template_buttons',
  'ai_provider_settings',
  'tenant_ai_settings',
  'ai_api_keys',
  'ai_titles',
  'ai_articles',
  'ai_thumbnails',
  'generation_logs',
  'ai_task_log_hidden',
  'ad_posts',
  'app_ui_settings',
] as const;

const sqlite = new DatabaseSync(':memory:');
// D1 exports can contain legacy composite foreign keys whose referenced
// columns were not declared UNIQUE. We only use this database as a read-only
// staging area; PostgreSQL validates the migrated rows during insertion.
sqlite.exec('PRAGMA foreign_keys = OFF');
sqlite.exec(await readFile(sourcePath, 'utf8'));
const sourceTables = new Set(
  (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name),
);
const client = await pool.connect();

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

try {
  await client.query('SELECT pg_advisory_lock($1)', [1_734_221_909]);
  await client.query('BEGIN');
  try {
    await client.query(`TRUNCATE TABLE ${[...tables, 'production_jobs'].map(quoteIdentifier).join(', ')} RESTART IDENTITY CASCADE`);
    for (const table of tables) {
      if (!sourceTables.has(table)) continue;
      const sourceColumns = (sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>).map((column) => column.name);
      const targetColumns = await client.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
        [table],
      );
      const targetSet = new Set(targetColumns.rows.map((column) => column.column_name));
      const columns = sourceColumns.filter((column) => targetSet.has(column));
      if (!columns.length) continue;
      let rows = sqlite.prepare(`SELECT ${columns.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}`).all() as Array<Record<string, unknown>>;
      if (table === 'categories') {
        rows = rows.sort((left, right) => Number(Boolean(left.parent_id)) - Number(Boolean(right.parent_id)));
      }
      const names = columns.map(quoteIdentifier).join(', ');
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
      for (const row of rows) {
        const values = columns.map((column) => {
          const value = row[column];
          return typeof value === 'bigint' ? value.toString() : value;
        });
        await client.query(`INSERT INTO ${quoteIdentifier(table)} (${names}) VALUES (${placeholders})`, values);
      }
      console.log(`${table}: ${rows.length} 行`);
    }

    const timestamp = new Date().toISOString();
    for (const table of ['ai_titles', 'ai_articles', 'ai_thumbnails']) {
      await client.query(
        `UPDATE ${quoteIdentifier(table)} SET status = 'FAILED', error_message = $1, finished_at = $2, updated_at = $2${table === 'ai_thumbnails' ? ', next_poll_at = NULL' : ''} WHERE status = 'RUNNING'`,
        ['服务迁移时任务被中断，请手动重试', timestamp],
      );
    }
    await client.query('UPDATE ai_api_keys SET running_count = 0');
    await client.query(`INSERT INTO production_jobs (payload, status, available_at, created_at, updated_at)
      SELECT jsonb_build_object('type', 'title', 'tenantId', tenant_id, 'categoryId', category_id, 'titleId', id), 'QUEUED', NOW(), NOW(), NOW()
      FROM ai_titles WHERE status = 'QUEUED'`);
    await client.query(`INSERT INTO production_jobs (payload, status, available_at, created_at, updated_at)
      SELECT jsonb_build_object('type', 'article', 'tenantId', tenant_id, 'articleId', id), 'QUEUED', NOW(), NOW(), NOW()
      FROM ai_articles WHERE status = 'QUEUED'`);
    await client.query(`INSERT INTO production_jobs (payload, status, available_at, created_at, updated_at)
      SELECT jsonb_build_object('type', 'thumbnail', 'tenantId', tenant_id, 'thumbnailId', id), 'QUEUED', NOW(), NOW(), NOW()
      FROM ai_thumbnails WHERE status = 'QUEUED'`);
    await client.query('COMMIT');
    console.log('D1 数据已导入 PostgreSQL；迁移时运行中的 AI 任务已改为手动重试。');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
} finally {
  sqlite.close();
  await client.query('SELECT pg_advisory_unlock($1)', [1_734_221_909]).catch(() => undefined);
  client.release();
  await pool.end();
}
