import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { config } from '../config/env.js';

const JSON_COLUMNS = new Set([
  'verification_commands',
  'allowed_command_prefixes',
  'git_policy',
  'docs_paths',
  'metadata',
  'dependencies',
  'allowed_files',
  'acceptance_criteria',
  'human_checklist',
  'last_verification_results',
  'parsed_output',
  'issues',
  'changed_files',
  'verification_results',
  'payload',
  'estimated_scope',
  'messages',
  'schema_json',
  'proposed_profile_json',
]);

const BOOLEAN_COLUMNS = new Set([
  'parallelizable',
  'requires_human_approval',
  'requires_human_intervention',
  'auto_continue_milestones',
]);

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): void;
}

let dbInstance: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (!dbInstance) {
    fs.mkdirSync(path.dirname(config.sqlitePath), { recursive: true });
    dbInstance = new DatabaseSync(config.sqlitePath);
    dbInstance.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
  }
  return dbInstance;
}

function normalizeParam(val: unknown): SQLInputValue {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number' || typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (val instanceof Uint8Array) return val;
  return JSON.stringify(val);
}

function translateSql(
  sql: string,
  params: unknown[] = [],
): { sqliteSql: string; sqliteParams: SQLInputValue[] } {
  const sqliteParams: SQLInputValue[] = [];
  // Strip PostgreSQL type casts (::jsonb, ::uuid, ::int, ::text) and convert NOW()
  const cleaned = sql
    .replace(/::(?:jsonb|uuid|int|integer|text)\b/gi, '')
    .replace(/\bNOW\(\)/gi, "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");

  // Convert $1, $2, ... placeholders into positional ? placeholders in order of appearance
  const sqliteSql = cleaned.replace(/\$(\d+)/g, (_match, numStr: string) => {
    const idx = Number.parseInt(numStr, 10) - 1;
    sqliteParams.push(normalizeParam(params[idx]));
    return '?';
  });

  return { sqliteSql, sqliteParams };
}

function hydrateRow<T>(raw: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && typeof value === 'string' && JSON_COLUMNS.has(key)) {
      try {
        out[key] = JSON.parse(value);
        continue;
      } catch {
        // leave as string
      }
    }
    if (typeof value === 'number' && BOOLEAN_COLUMNS.has(key)) {
      out[key] = value !== 0;
      continue;
    }
    out[key] = value;
  }
  return out as T;
}

function runQuerySync<T = Record<string, unknown>>(
  text: string,
  params?: unknown[],
): QueryResult<T> {
  const db = getDb();
  const { sqliteSql, sqliteParams } = translateSql(text, params);
  const stmt = db.prepare(sqliteSql);
  const trimmed = sqliteSql.trim().toUpperCase();
  const returnsRows =
    trimmed.startsWith('SELECT') ||
    trimmed.startsWith('PRAGMA') ||
    /\bRETURNING\b/i.test(sqliteSql);

  if (returnsRows) {
    const rawRows = stmt.all(...sqliteParams) as Record<string, unknown>[];
    const rows = rawRows.map((r) => hydrateRow<T>(r));
    return { rows, rowCount: rows.length };
  }

  const info = stmt.run(...sqliteParams);
  return { rows: [], rowCount: Number(info.changes ?? 0) };
}

const syncClient: DbClient = {
  async query<T = Record<string, unknown>>(text: string, params?: unknown[]) {
    return runQuerySync<T>(text, params);
  },
  exec(sql: string) {
    getDb().exec(sql);
  },
};

export const pool = {
  query: syncClient.query.bind(syncClient),
  exec: syncClient.exec.bind(syncClient),
  async end(): Promise<void> {
    if (dbInstance) {
      dbInstance.close();
      dbInstance = null;
    }
  },
};

export async function query<T = Record<string, unknown>>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return runQuerySync<T>(text, params);
}

export async function withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await fn(syncClient);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export async function checkDbHealth(): Promise<boolean> {
  try {
    runQuerySync('SELECT 1 AS ok');
    return true;
  } catch {
    return false;
  }
}
