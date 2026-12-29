import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const maxRaw = Number(process.env['DB_POOL_MAX'] ?? 10);
    const max = Number.isFinite(maxRaw) && maxRaw >= 2 && maxRaw <= 50 ? Math.floor(maxRaw) : 10;

    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      port: process.env['SQL_PORT'] ? Number(process.env['SQL_PORT']) : undefined,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 20000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      statement_timeout: 30000,
      query_timeout: 30000,
      allowExitOnIdle: false,
    });

    global._postgresPool.on('error', (err) => {
      const code = (err as { code?: string })?.code;
      const msg = (err.message ?? '').toLowerCase();
      const isBenignIdleDrop =
        code === '57P01' ||
        code === '57P02' ||
        code === '57P03' ||
        code === 'ECONNRESET' ||
        code === 'ETIMEDOUT' ||
        code === 'ENOENT' ||
        code === 'EPIPE' ||
        msg.includes('connection terminated unexpectedly') ||
        msg.includes('socket hang up') ||
        msg.includes('connection reset') ||
        msg.includes('.s.pgsql');

      if (isBenignIdleDrop) {
        console.warn('[db] Idle SQL pool client closed by remote host (pool will reconnect):', {
          code,
          message: err.message,
        });
        return;
      }

      console.error('[db] Unexpected error on idle SQL pool client:', {
        code,
        message: err.message,
      });
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });

export async function closeDatabase(): Promise<void> {
  if (global._postgresPool) {
    const active = global._postgresPool;
    global._postgresPool = undefined;
    await active.end();
  }
}

export interface MappedDbError {
  status: number;
  message: string;
  code: string | null;
  retryable: boolean;
}

function extractPgCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string' && nested.length > 0) return nested;
  }
  return null;
}

/**
 * Extracts a PostgreSQL error code if present (handles Drizzle wrapping the pg error in `.cause`).
 */
export function getPgErrorCode(error: unknown): string | null {
  return extractPgCode(error);
}

export interface PgErrorDetails {
  sqlstate: string | null;
  message: string;
  severity: string | null;
  detail: string | null;
  hint: string | null;
  schema: string | null;
  table: string | null;
  column: string | null;
  dataType: string | null;
  constraint: string | null;
  position: string | null;
  where: string | null;
  routine: string | null;
}

const SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function pickString(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

/**
 * Walks an error and nested `.cause` chain (e.g. DrizzleQueryError -> pg DatabaseError)
 * to extract the complete underlying PostgreSQL error metadata without exposing bound params or secrets.
 */
export function extractPgErrorDetails(error: unknown): PgErrorDetails | null {
  let current: unknown = error;
  const visited = new Set<unknown>();
  let fallbackWithCode: Record<string, unknown> | null = null;

  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    if (visited.has(current)) break;
    visited.add(current);
    const rec = current as Record<string, unknown>;
    const code = pickString(rec, 'code');
    const hasPgFields =
      Boolean(pickString(rec, 'severity')) ||
      Boolean(pickString(rec, 'constraint')) ||
      Boolean(pickString(rec, 'dataType')) ||
      Boolean(pickString(rec, 'routine')) ||
      Boolean(pickString(rec, 'table')) ||
      Boolean(pickString(rec, 'column'));

    if ((code && SQLSTATE_RE.test(code)) || hasPgFields) {
      const msg = pickString(rec, 'message') ?? 'PostgreSQL error';
      return {
        sqlstate: code,
        message: msg,
        severity: pickString(rec, 'severity'),
        detail: pickString(rec, 'detail'),
        hint: pickString(rec, 'hint'),
        schema: pickString(rec, 'schema'),
        table: pickString(rec, 'table'),
        column: pickString(rec, 'column'),
        dataType: pickString(rec, 'dataType'),
        constraint: pickString(rec, 'constraint'),
        position: pickString(rec, 'position'),
        where: pickString(rec, 'where'),
        routine: pickString(rec, 'routine'),
      };
    }

    if (code && !fallbackWithCode) {
      fallbackWithCode = rec;
    }

    current = rec['cause'];
  }

  if (fallbackWithCode) {
    return {
      sqlstate: pickString(fallbackWithCode, 'code'),
      message: pickString(fallbackWithCode, 'message') ?? 'Database error',
      severity: null,
      detail: null,
      hint: null,
      schema: null,
      table: null,
      column: null,
      dataType: null,
      constraint: null,
      position: null,
      where: null,
      routine: null,
    };
  }

  return null;
}

/**
 * Formats a concise, diagnostic PostgreSQL error string containing SQLSTATE, message,
 * table, column, constraint, dataType, detail, and hint — never raw parameter dumps.
 */
export function formatPgErrorSummary(error: unknown): string {
  const details = extractPgErrorDetails(error);
  if (!details) {
    const raw = error instanceof Error ? error.message : String(error ?? 'Unknown database error');
    const queryIdx = raw.indexOf('\nparams:');
    const trimmed = queryIdx !== -1 ? raw.slice(0, queryIdx) : raw;
    return trimmed.slice(0, 400);
  }

  const tags: string[] = [];
  if (details.sqlstate) tags.push(`SQLSTATE=${details.sqlstate}`);
  if (details.table) {
    tags.push(`table=${details.schema ? `${details.schema}.` : ''}${details.table}`);
  }
  if (details.column) tags.push(`column=${details.column}`);
  if (details.dataType) tags.push(`dataType=${details.dataType}`);
  if (details.constraint) tags.push(`constraint=${details.constraint}`);
  if (details.position) tags.push(`position=${details.position}`);

  const parts = [`PostgreSQL error${tags.length > 0 ? ` [${tags.join(' ')}]` : ''}: ${details.message}`];
  if (details.detail) parts.push(`Detail: ${details.detail}`);
  if (details.hint) parts.push(`Hint: ${details.hint}`);
  if (details.where) parts.push(`Where: ${details.where}`);

  return parts.join(' | ').slice(0, 1200);
}

function extractPgMessage(error: unknown): string {
  const parts: string[] = [];
  if (error instanceof Error && error.message) parts.push(error.message);
  else if (error != null) parts.push(String(error));
  if (error && typeof error === 'object') {
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message) parts.push(cause.message);
    else if (cause && typeof cause === 'object' && 'message' in cause) {
      parts.push(String((cause as { message?: unknown }).message ?? ''));
    }
  }
  return parts.join(' ').toLowerCase();
}

const TRANSIENT_DB_ERROR_CODES = new Set([
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08003',
  '08006',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'EPIPE',
  'ENOENT',
]);

/**
 * Returns true for transient Cloud SQL socket / network errors where an immediate
 * bounded retry is safe for idempotent read operations.
 */
export function isTransientDbSocketError(error: unknown): boolean {
  const code = extractPgCode(error);
  const rawMessage = extractPgMessage(error);
  if (code === 'ENOENT') {
    return rawMessage.includes('.s.pgsql') || rawMessage.includes('cloudsql') || rawMessage.includes('pg');
  }
  if (code && TRANSIENT_DB_ERROR_CODES.has(code)) {
    return true;
  }
  return (
    rawMessage.includes('.s.pgsql') ||
    rawMessage.includes('connection terminated') ||
    rawMessage.includes('econnrefused') ||
    rawMessage.includes('econnreset') ||
    rawMessage.includes('socket hang up')
  );
}

/**
 * Retries idempotent database operations briefly when Cloud SQL Auth Proxy
 * reconnects or its Unix socket is momentarily unavailable (e.g. ENOENT during cold start).
 */
export async function withDbRetry<T>(
  operation: () => Promise<T>,
  options: { retries?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const retries = options.retries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 150;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt >= retries || !isTransientDbSocketError(err)) {
        throw err;
      }
      const delayMs = baseDelayMs * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

/**
 * Maps PostgreSQL & connection errors to safe, accurate HTTP responses without leaking SQL internals.
 */
export function mapDbError(error: unknown, fallbackMessage = 'Database operation failed.'): MappedDbError {
  const code = extractPgCode(error);
  const rawMessage = extractPgMessage(error);

  switch (code) {
    case '23505':
      return {
        status: 409,
        code,
        retryable: false,
        message: 'A matching record already exists. Please refresh and try again.',
      };
    case '23503':
      return {
        status: 400,
        code,
        retryable: false,
        message: 'Referenced record was not found or is no longer available.',
      };
    case '22P02':
    case '23502':
    case '22001':
      return {
        status: 400,
        code,
        retryable: false,
        message: 'Submitted data could not be saved due to invalid field values.',
      };
    case '40001':
    case '40P01':
      return {
        status: 409,
        code,
        retryable: true,
        message: 'A concurrent update conflicted with this save. Please retry.',
      };
    case '42501':
      return {
        status: 503,
        code,
        retryable: false,
        message: 'Database permission error prevented saving. Please contact support.',
      };
    case '57P01':
    case '57P02':
    case '57P03':
    case '53300':
    case '08000':
    case '08003':
    case '08006':
    case 'ECONNREFUSED':
    case 'ETIMEDOUT':
    case 'ENOTFOUND':
    case 'ECONNRESET':
    case 'ECONNABORTED':
    case 'EHOSTUNREACH':
    case 'EPIPE':
    case 'ENOENT':
      return {
        status: 503,
        code,
        retryable: true,
        message: 'Database is temporarily unavailable. Your changes were not lost — please retry.',
      };
    case '57014':
      return {
        status: 504,
        code,
        retryable: true,
        message: 'Database request timed out. Please retry.',
      };
    default:
      break;
  }

  if (
    rawMessage.includes('timeout') ||
    rawMessage.includes('connection terminated') ||
    rawMessage.includes('econnrefused') ||
    rawMessage.includes('econnreset') ||
    rawMessage.includes('socket hang up') ||
    rawMessage.includes('.s.pgsql')
  ) {
    return {
      status: 503,
      code,
      retryable: true,
      message: 'Database connection interrupted. Please retry your request.',
    };
  }

  return {
    status: 500,
    code,
    retryable: false,
    message: fallbackMessage,
  };
}

export function isDatabaseConnectivityError(error: unknown): boolean {
  const mapped = mapDbError(error);
  return mapped.status === 503 || mapped.status === 504 || Boolean(mapped.code);
}

export async function pingDatabase(): Promise<{
  ok: boolean;
  latencyMs: number;
  database: string | null;
  tableCount: number;
  pool: { total: number; idle: number; waiting: number };
  error?: string;
}> {
  const start = Date.now();
  try {
    const result = await pool.query<{ db: string; tables: number }>(
      `SELECT current_database() AS db,
              (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables`
    );
    const row = result.rows[0];
    return {
      ok: true,
      latencyMs: Date.now() - start,
      database: row?.db ?? null,
      tableCount: Number(row?.tables ?? 0),
      pool: {
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      },
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      database: null,
      tableCount: 0,
      pool: {
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      },
      error: err instanceof Error ? err.message : 'Database connection check failed.',
    };
  }
}
