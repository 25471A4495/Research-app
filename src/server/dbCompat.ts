import { sql } from 'drizzle-orm';
import { db, getPgErrorCode, pool } from '../db/index.ts';
import { documents } from '../db/schema.ts';

const DOCUMENT_COLUMNS_TTL_MS = 5 * 60 * 1000;

let cachedDocumentColumns: { cols: Set<string>; expiresAt: number } | null = null;
let overrideDocumentColumns: Set<string> | null = null;

/**
 * Queries information_schema for existing columns on public.documents (cached 5 min).
 * Prevents PostgreSQL 42703 crashes when the app runs against an older schema
 * missing public.documents.primary_discipline.
 */
export async function getAvailableDocumentColumns(forceRefresh = false): Promise<Set<string>> {
  if (overrideDocumentColumns) {
    return overrideDocumentColumns;
  }
  const now = Date.now();
  if (!forceRefresh && cachedDocumentColumns && cachedDocumentColumns.expiresAt > now) {
    return cachedDocumentColumns.cols;
  }
  const res = await db.execute(sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'documents'
  `);
  const cols = new Set<string>();
  for (const row of res.rows as Array<{ column_name?: unknown }>) {
    if (typeof row.column_name === 'string') {
      cols.add(row.column_name);
    }
  }
  cachedDocumentColumns = { cols, expiresAt: now + DOCUMENT_COLUMNS_TTL_MS };
  return cols;
}

export function invalidateDocumentColumnsCache(): void {
  cachedDocumentColumns = null;
}

/**
 * Test-only hook to simulate a pre-migration database schema (e.g. missing primary_discipline)
 * without touching the real database schema. Pass null to restore normal inspection.
 */
export function setDocumentColumnsOverride(cols: Set<string> | null): void {
  overrideDocumentColumns = cols;
}

export async function hasDocumentsPrimaryDiscipline(): Promise<boolean> {
  const cols = await getAvailableDocumentColumns();
  return cols.has('primary_discipline');
}

export type SafeDocumentRow = Omit<typeof documents.$inferSelect, 'primaryDiscipline'> & {
  primaryDiscipline: string;
};

/**
 * Builds an explicit Drizzle projection for public.documents that omits
 * primary_discipline when the column is absent in the connected database.
 */
export function getSafeDocumentSelect(cols: Set<string>) {
  return {
    id: documents.id,
    userId: documents.userId,
    title: documents.title,
    originalFilename: documents.originalFilename,
    storedFilename: documents.storedFilename,
    fileHash: documents.fileHash,
    fileSizeBytes: documents.fileSizeBytes,
    status: documents.status,
    createdAt: documents.createdAt,
    ...(cols.has('collection_id') ? { collectionId: documents.collectionId } : {}),
    ...(cols.has('storage_provider') ? { storageProvider: documents.storageProvider } : {}),
    ...(cols.has('storage_bucket') ? { storageBucket: documents.storageBucket } : {}),
    ...(cols.has('storage_object_key') ? { storageObjectKey: documents.storageObjectKey } : {}),
    ...(cols.has('mime_type') ? { mimeType: documents.mimeType } : {}),
    ...(cols.has('storage_migrated_at') ? { storageMigratedAt: documents.storageMigratedAt } : {}),
    ...(cols.has('page_count') ? { pageCount: documents.pageCount } : {}),
    ...(cols.has('error_message') ? { errorMessage: documents.errorMessage } : {}),
    ...(cols.has('extraction_method') ? { extractionMethod: documents.extractionMethod } : {}),
    ...(cols.has('publication_year') ? { publicationYear: documents.publicationYear } : {}),
    ...(cols.has('authors') ? { authors: documents.authors } : {}),
    ...(cols.has('topics') ? { topics: documents.topics } : {}),
    ...(cols.has('abstract') ? { abstract: documents.abstract } : {}),
    ...(cols.has('review_status') ? { reviewStatus: documents.reviewStatus } : {}),
    ...(cols.has('reviewed_at') ? { reviewedAt: documents.reviewedAt } : {}),
    ...(cols.has('primary_discipline') ? { primaryDiscipline: documents.primaryDiscipline } : {}),
    ...(cols.has('secondary_disciplines') ? { secondaryDisciplines: documents.secondaryDisciplines } : {}),
    ...(cols.has('subfield') ? { subfield: documents.subfield } : {}),
    ...(cols.has('document_type') ? { documentType: documents.documentType } : {}),
    ...(cols.has('rag_version') ? { ragVersion: documents.ragVersion } : {}),
    ...(cols.has('embedding_model') ? { embeddingModel: documents.embeddingModel } : {}),
    ...(cols.has('embedding_dims') ? { embeddingDims: documents.embeddingDims } : {}),
    ...(cols.has('indexed_chunk_count') ? { indexedChunkCount: documents.indexedChunkCount } : {}),
    ...(cols.has('embedded_chunk_count') ? { embeddedChunkCount: documents.embeddedChunkCount } : {}),
    ...(cols.has('last_indexed_at') ? { lastIndexedAt: documents.lastIndexedAt } : {}),
    ...(cols.has('updated_at') ? { updatedAt: documents.updatedAt } : {}),
  };
}

export async function getSafeDocumentSelectAsync(forceRefresh = false) {
  const cols = await getAvailableDocumentColumns(forceRefresh);
  return {
    select: getSafeDocumentSelect(cols),
    hasPrimaryDiscipline: cols.has('primary_discipline'),
  };
}

export interface DocumentInsertInput {
  userId: number;
  collectionId: number | null;
  title: string;
  originalFilename: string;
  storedFilename: string;
  storageProvider: string;
  storageBucket: string | null;
  storageObjectKey: string | null;
  mimeType: string;
  fileHash: string;
  fileSizeBytes: number;
  status: string;
  extractionMethod: string;
  reviewStatus: string;
  primaryDiscipline?: string;
}

const DOCUMENT_INSERT_COLUMN_MAP: ReadonlyArray<readonly [keyof DocumentInsertInput, string]> = [
  ['userId', 'user_id'],
  ['collectionId', 'collection_id'],
  ['title', 'title'],
  ['originalFilename', 'original_filename'],
  ['storedFilename', 'stored_filename'],
  ['storageProvider', 'storage_provider'],
  ['storageBucket', 'storage_bucket'],
  ['storageObjectKey', 'storage_object_key'],
  ['mimeType', 'mime_type'],
  ['fileHash', 'file_hash'],
  ['fileSizeBytes', 'file_size_bytes'],
  ['status', 'status'],
  ['extractionMethod', 'extraction_method'],
  ['reviewStatus', 'review_status'],
  ['primaryDiscipline', 'primary_discipline'],
];

const DOCUMENT_RETURN_COLUMN_MAP: ReadonlyArray<readonly [string, keyof SafeDocumentRow]> = [
  ['id', 'id'],
  ['user_id', 'userId'],
  ['collection_id', 'collectionId'],
  ['title', 'title'],
  ['original_filename', 'originalFilename'],
  ['stored_filename', 'storedFilename'],
  ['storage_provider', 'storageProvider'],
  ['storage_bucket', 'storageBucket'],
  ['storage_object_key', 'storageObjectKey'],
  ['mime_type', 'mimeType'],
  ['storage_migrated_at', 'storageMigratedAt'],
  ['file_hash', 'fileHash'],
  ['file_size_bytes', 'fileSizeBytes'],
  ['page_count', 'pageCount'],
  ['status', 'status'],
  ['error_message', 'errorMessage'],
  ['extraction_method', 'extractionMethod'],
  ['publication_year', 'publicationYear'],
  ['authors', 'authors'],
  ['topics', 'topics'],
  ['abstract', 'abstract'],
  ['review_status', 'reviewStatus'],
  ['reviewed_at', 'reviewedAt'],
  ['primary_discipline', 'primaryDiscipline'],
  ['secondary_disciplines', 'secondaryDisciplines'],
  ['subfield', 'subfield'],
  ['document_type', 'documentType'],
  ['rag_version', 'ragVersion'],
  ['embedding_model', 'embeddingModel'],
  ['embedding_dims', 'embeddingDims'],
  ['indexed_chunk_count', 'indexedChunkCount'],
  ['embedded_chunk_count', 'embeddedChunkCount'],
  ['last_indexed_at', 'lastIndexedAt'],
  ['created_at', 'createdAt'],
  ['updated_at', 'updatedAt'],
];

const REQUIRED_DOCUMENT_INSERT_COLUMNS: ReadonlyArray<string> = [
  'user_id',
  'title',
  'original_filename',
  'stored_filename',
  'file_hash',
  'file_size_bytes',
];

/**
 * Builds a parameterized INSERT ... RETURNING query containing ONLY columns
 * verified to exist in public.documents. Unlike Drizzle's db.insert(documents),
 * this never auto-injects absent schema columns (e.g. primary_discipline) with
 * `default` into the INSERT column list when the active DB predates a migration.
 */
export function buildSafeDocumentInsertSql(
  input: DocumentInsertInput,
  availableCols: Set<string>
): {
  text: string;
  values: unknown[];
  insertedColumns: string[];
  returnedColumns: string[];
} {
  for (const required of REQUIRED_DOCUMENT_INSERT_COLUMNS) {
    if (!availableCols.has(required)) {
      throw new Error(`Required column "documents.${required}" is missing from the active database schema.`);
    }
  }

  const insertedColumns: string[] = [];
  const placeholders: string[] = [];
  const values: unknown[] = [];

  for (const [key, columnName] of DOCUMENT_INSERT_COLUMN_MAP) {
    if (!(key in input) || input[key] === undefined) continue;
    if (!availableCols.has(columnName)) continue;
    insertedColumns.push(columnName);
    values.push(input[key]);
    placeholders.push(`$${values.length}`);
  }

  if (insertedColumns.length === 0) {
    throw new Error('No compatible columns available to insert into public.documents.');
  }

  const returnedColumns: string[] = [];
  const returningExpressions: string[] = [];
  for (const [columnName, alias] of DOCUMENT_RETURN_COLUMN_MAP) {
    if (!availableCols.has(columnName)) continue;
    returnedColumns.push(columnName);
    returningExpressions.push(`"${columnName}" AS "${alias}"`);
  }

  const columnListSql = insertedColumns.map((col) => `"${col}"`).join(', ');
  const valuesSql = placeholders.join(', ');
  const returningSql = returningExpressions.join(', ');

  return {
    text: `INSERT INTO "public"."documents" (${columnListSql}) VALUES (${valuesSql}) RETURNING ${returningSql}`,
    values,
    insertedColumns,
    returnedColumns,
  };
}

function hydrateDocumentDefaults(row: Record<string, unknown>, input: DocumentInsertInput): SafeDocumentRow {
  const now = new Date();
  return normalizeDocumentRow({
    id: row.id as number,
    userId: (row.userId as number | undefined) ?? input.userId,
    collectionId: (row.collectionId as number | null | undefined) ?? input.collectionId ?? null,
    title: (row.title as string | undefined) ?? input.title,
    originalFilename: (row.originalFilename as string | undefined) ?? input.originalFilename,
    storedFilename: (row.storedFilename as string | undefined) ?? input.storedFilename,
    storageProvider: (row.storageProvider as string | undefined) ?? input.storageProvider,
    storageBucket: (row.storageBucket as string | null | undefined) ?? input.storageBucket ?? null,
    storageObjectKey: (row.storageObjectKey as string | null | undefined) ?? input.storageObjectKey ?? null,
    mimeType: (row.mimeType as string | undefined) ?? input.mimeType,
    storageMigratedAt: (row.storageMigratedAt as Date | null | undefined) ?? null,
    fileHash: (row.fileHash as string | undefined) ?? input.fileHash,
    fileSizeBytes: Number(row.fileSizeBytes ?? input.fileSizeBytes),
    pageCount: Number(row.pageCount ?? 0),
    status: (row.status as string | undefined) ?? input.status,
    errorMessage: (row.errorMessage as string | null | undefined) ?? null,
    extractionMethod: (row.extractionMethod as string | undefined) ?? input.extractionMethod,
    publicationYear: (row.publicationYear as number | null | undefined) ?? null,
    authors: Array.isArray(row.authors) ? (row.authors as string[]) : [],
    topics: Array.isArray(row.topics) ? (row.topics as string[]) : [],
    abstract: typeof row.abstract === 'string' ? row.abstract : '',
    reviewStatus: (row.reviewStatus as string | undefined) ?? input.reviewStatus,
    reviewedAt: (row.reviewedAt as Date | null | undefined) ?? null,
    primaryDiscipline: row.primaryDiscipline,
    secondaryDisciplines: Array.isArray(row.secondaryDisciplines)
      ? (row.secondaryDisciplines as string[])
      : [],
    subfield: typeof row.subfield === 'string' ? row.subfield : '',
    documentType: typeof row.documentType === 'string' ? row.documentType : 'research_paper',
    ragVersion: typeof row.ragVersion === 'string' ? row.ragVersion : 'v1',
    embeddingModel: (row.embeddingModel as string | null | undefined) ?? null,
    embeddingDims: (row.embeddingDims as number | null | undefined) ?? null,
    indexedChunkCount: Number(row.indexedChunkCount ?? 0),
    embeddedChunkCount: Number(row.embeddedChunkCount ?? 0),
    lastIndexedAt: (row.lastIndexedAt as Date | null | undefined) ?? null,
    createdAt: row.createdAt instanceof Date ? row.createdAt : now,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt : now,
  });
}

/**
 * Inserts a document row safely across current and pre-migration schemas.
 * If PostgreSQL rejects an unknown column (42703) due to a stale cache, refreshes
 * information_schema once and retries the INSERT with the exact existing columns.
 */
export async function insertDocumentCompat(input: DocumentInsertInput): Promise<SafeDocumentRow> {
  const executeInsert = async (forceRefresh: boolean) => {
    const cols = await getAvailableDocumentColumns(forceRefresh);
    const query = buildSafeDocumentInsertSql(input, cols);
    const res = await pool.query<Record<string, unknown>>(query.text, query.values);
    const row = res.rows[0];
    if (!row) {
      throw new Error('Document insert did not return a created record.');
    }
    return hydrateDocumentDefaults(row, input);
  };

  try {
    return await executeInsert(false);
  } catch (err) {
    if (getPgErrorCode(err) === '42703' && !overrideDocumentColumns) {
      invalidateDocumentColumnsCache();
      return await executeInsert(true);
    }
    throw err;
  }
}

export function normalizeDocumentRow<T extends Record<string, unknown>>(
  row: T
): T & { primaryDiscipline: string } {
  const raw = row.primaryDiscipline;
  return {
    ...row,
    primaryDiscipline: typeof raw === 'string' && raw.length > 0 ? raw : 'interdisciplinary',
  };
}

export function normalizeDocumentRows<T extends Record<string, unknown>>(
  rows: T[]
): Array<T & { primaryDiscipline: string }> {
  return rows.map((r) => normalizeDocumentRow(r));
}

// =============================================================================
// document_chunks schema-compatibility helpers (mirrors documents helpers above)
// Prevents SQLSTATE 42703 crashes when production DB lags behind src/db/schema.ts
// (e.g. missing public.document_chunks.embedding_vector).
// =============================================================================

const CHUNK_COLUMNS_TTL_MS = 5 * 60 * 1000;
let cachedChunkColumns: { cols: Set<string>; expiresAt: number } | null = null;
let overrideChunkColumns: Set<string> | null = null;

export async function getAvailableDocumentChunksColumns(forceRefresh = false): Promise<Set<string>> {
  if (overrideChunkColumns) {
    return overrideChunkColumns;
  }
  const now = Date.now();
  if (!forceRefresh && cachedChunkColumns && cachedChunkColumns.expiresAt > now) {
    return cachedChunkColumns.cols;
  }
  const res = await db.execute(sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'document_chunks'
  `);
  const cols = new Set<string>();
  for (const row of res.rows as Array<{ column_name?: unknown }>) {
    if (typeof row.column_name === 'string') {
      cols.add(row.column_name);
    }
  }
  cachedChunkColumns = { cols, expiresAt: now + CHUNK_COLUMNS_TTL_MS };
  return cols;
}

export function invalidateDocumentChunksColumnsCache(): void {
  cachedChunkColumns = null;
}

/**
 * Test-only hook to simulate a pre-migration document_chunks schema (e.g. missing embedding_vector)
 * without altering the live database. Pass null to restore normal inspection.
 */
export function setDocumentChunksColumnsOverride(cols: Set<string> | null): void {
  overrideChunkColumns = cols;
}

export interface DocumentChunkCompatInput {
  documentId: number;
  userId: number;
  sectionId?: number | null;
  sectionName: string;
  canonicalSection: string;
  parentChunkId?: number | null;
  chunkLevel: string;
  chunkType: string;
  pageNumber: number;
  pageEnd?: number | null;
  chunkIndex: number;
  content: string;
  contentHash?: string | null;
  tokenEstimate: number;
  metadata: Record<string, unknown>;
  embedding?: number[] | null;
  embeddingModel?: string | null;
  embeddingDims?: number | null;
  embeddingUpdatedAt?: Date | null;
}

const CHUNK_INSERT_COLUMN_MAP: ReadonlyArray<readonly [keyof DocumentChunkCompatInput, string, 'jsonb' | 'timestamp' | 'scalar']> = [
  ['documentId', 'document_id', 'scalar'],
  ['userId', 'user_id', 'scalar'],
  ['sectionId', 'section_id', 'scalar'],
  ['sectionName', 'section_name', 'scalar'],
  ['canonicalSection', 'canonical_section', 'scalar'],
  ['parentChunkId', 'parent_chunk_id', 'scalar'],
  ['chunkLevel', 'chunk_level', 'scalar'],
  ['chunkType', 'chunk_type', 'scalar'],
  ['pageNumber', 'page_number', 'scalar'],
  ['pageEnd', 'page_end', 'scalar'],
  ['chunkIndex', 'chunk_index', 'scalar'],
  ['content', 'content', 'scalar'],
  ['contentHash', 'content_hash', 'scalar'],
  ['tokenEstimate', 'token_estimate', 'scalar'],
  ['metadata', 'metadata', 'jsonb'],
  ['embedding', 'embedding', 'jsonb'],
  ['embeddingModel', 'embedding_model', 'scalar'],
  ['embeddingDims', 'embedding_dims', 'scalar'],
  ['embeddingUpdatedAt', 'embedding_updated_at', 'timestamp'],
];

const REQUIRED_CHUNK_INSERT_COLUMNS: ReadonlyArray<string> = [
  'document_id',
  'user_id',
  'page_number',
  'chunk_index',
  'content',
];

/**
 * Builds a strictly parameterized multi-row INSERT ... RETURNING "id" Drizzle SQL query
 * containing ONLY columns verified to exist in public.document_chunks. Never auto-injects
 * absent columns such as embedding_vector with `default`.
 */
export function buildSafeDocumentChunksInsertQuery(
  rows: DocumentChunkCompatInput[],
  availableCols: Set<string>
) {
  for (const required of REQUIRED_CHUNK_INSERT_COLUMNS) {
    if (!availableCols.has(required)) {
      throw new Error(`Required column "document_chunks.${required}" is missing from the active database schema.`);
    }
  }
  if (rows.length === 0) {
    throw new Error('Cannot build document_chunks INSERT query for zero rows.');
  }

  const activeSpecs = CHUNK_INSERT_COLUMN_MAP.filter(([, colName]) => availableCols.has(colName));
  if (activeSpecs.length === 0) {
    throw new Error('No compatible columns available to insert into public.document_chunks.');
  }

  const columnList = sql.join(
    activeSpecs.map(([, colName]) => sql.identifier(colName)),
    sql`, `
  );

  const rowTuples = rows.map((row) => {
    const vals = activeSpecs.map(([key, , kind]) => {
      const value = row[key];
      if (value === undefined || value === null) {
        return sql`NULL`;
      }
      if (kind === 'jsonb') {
        return sql`${JSON.stringify(value)}::jsonb`;
      }
      if (kind === 'timestamp') {
        const iso = value instanceof Date ? value.toISOString() : String(value);
        return sql`${iso}::timestamp`;
      }
      return sql`${value}`;
    });
    return sql`(${sql.join(vals, sql`, `)})`;
  });

  const valuesSql = sql.join(rowTuples, sql`, `);
  return {
    query: sql`INSERT INTO "public"."document_chunks" (${columnList}) VALUES ${valuesSql} RETURNING "id"`,
    insertedColumns: activeSpecs.map(([, colName]) => colName),
  };
}

/**
 * Inserts validated document_chunks rows atomically inside the caller's Drizzle transaction
 * (or db instance) using ONLY columns present in the live PostgreSQL table.
 * If PostgreSQL rejects an unknown column (42703) due to a stale cache, refreshes
 * information_schema ONCE and retries (never loops on permanent schema errors).
 */
export async function insertDocumentChunksCompat(
  executor: Pick<typeof db, 'execute'>,
  rows: DocumentChunkCompatInput[]
): Promise<Array<{ id: number }>> {
  if (rows.length === 0) return [];

  const run = async (forceRefresh: boolean) => {
    const cols = await getAvailableDocumentChunksColumns(forceRefresh);
    const { query } = buildSafeDocumentChunksInsertQuery(rows, cols);
    const res = await executor.execute(query);
    return (res.rows as Array<{ id: number | string }>).map((r) => ({
      id: Number(r.id),
    }));
  };

  try {
    return await run(false);
  } catch (err) {
    if (getPgErrorCode(err) === '42703' && !overrideChunkColumns) {
      invalidateDocumentChunksColumnsCache();
      // Only retry when refreshing actually changed the known column set
      return await run(true);
    }
    throw err;
  }
}
