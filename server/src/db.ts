import pg, { type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import type { DatabaseResult, PreparedStatement } from '../../core/src/platform.ts';
import { config } from './config.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: config.databasePoolSize,
});

type Queryable = Pick<PoolClient, 'query'> | typeof pool;

function postgresSql(sql: string) {
  let output = '';
  let parameter = 0;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]!;
    if (quote) {
      output += character;
      if (character === quote) {
        if (sql[index + 1] === quote) {
          output += sql[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      output += character;
    } else if (character === '?') {
      parameter += 1;
      output += `$${parameter}`;
    } else {
      output += character;
    }
  }
  return output;
}

function d1Result<T extends QueryResultRow>(result: QueryResult<T>) {
  return {
    success: true,
    results: result.rows,
    meta: { changes: result.rowCount ?? 0, duration: 0 },
  } satisfies DatabaseResult<T>;
}

class PostgresPreparedStatement {
  readonly sql: string;
  readonly values: unknown[];
  private readonly database: PostgresD1Database;

  constructor(database: PostgresD1Database, sql: string, values: unknown[] = []) {
    this.database = database;
    this.sql = postgresSql(sql);
    this.values = values;
  }

  bind(...values: unknown[]) {
    return new PostgresPreparedStatement(this.database, this.sql, values);
  }

  async first<T extends QueryResultRow = Record<string, unknown>>(columnName?: string): Promise<T | null> {
    const result = await this.database.query<T>(this.sql, this.values);
    const row = result.rows[0] ?? null;
    if (columnName && row) return ((row as Record<string, unknown>)[columnName] ?? null) as T | null;
    return row as T | null;
  }

  async all<T extends QueryResultRow = Record<string, unknown>>() {
    return d1Result(await this.database.query<T>(this.sql, this.values));
  }

  async run<T extends QueryResultRow = Record<string, unknown>>() {
    return d1Result(await this.database.query<T>(this.sql, this.values));
  }

  async raw<T extends unknown[] = unknown[]>() {
    const result = await this.database.query<Record<string, unknown>>(this.sql, this.values);
    return result.rows.map((row) => Object.values(row)) as T[];
  }
}

export class PostgresD1Database {
  private executor: Queryable = pool;

  prepare(sql: string) {
    return new PostgresPreparedStatement(this, sql);
  }

  async query<T extends QueryResultRow>(sql: string, values: unknown[], executor: Queryable = this.executor) {
    return executor.query<T>(sql, values);
  }

  async batch<T extends QueryResultRow = Record<string, unknown>>(statements: PreparedStatement[]) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results: DatabaseResult<T>[] = [];
      for (const statement of statements) {
        const prepared = statement as unknown as PostgresPreparedStatement;
        results.push(d1Result(await client.query<T>(prepared.sql, prepared.values)));
      }
      await client.query('COMMIT');
      return results;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async exec(sql: string) {
    await pool.query(sql);
    return { count: 0, duration: 0 };
  }
}

export const database = new PostgresD1Database();

export async function closeDatabase() {
  await pool.end();
}
