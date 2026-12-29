import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents } from '../../db/schema.ts';
import { requestTrace } from '../perf/telemetry.ts';

// =============================================================================
// UNIFIED ERROR CLASSIFICATION CONTRACT (Module 6)
// =============================================================================

export type ErrorCategory =
  | 'auth'
  | 'authorization'
  | 'validation'
  | 'not_found'
  | 'rate_limit'
  | 'database'
  | 'ai_provider'
  | 'payload'
  | 'internal';

export interface StandardErrorResponse {
  error: string;
  code: string;
  category: ErrorCategory;
  status: number;
  retryable: boolean;
  requestId: string;
}

export function classifyApiError(err: unknown, statusHint?: number): StandardErrorResponse {
  const requestId = requestTrace.getStore()?.requestId ?? 'unknown';
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const cause = typeof err === 'object' && err !== null && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  const causeMessage = cause instanceof Error ? cause.message : '';
  const lower = `${rawMessage} ${causeMessage}`.toLowerCase();
  const directCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const causeCode = typeof cause === 'object' && cause !== null && 'code' in cause ? String((cause as { code?: unknown }).code ?? '') : '';
  const pgCode = directCode || causeCode;

  if (statusHint === 413) {
    return { error: 'Request payload is too large.', code: 'PAYLOAD_TOO_LARGE', category: 'payload', status: 413, retryable: false, requestId };
  }
  if (statusHint === 400 || (err instanceof SyntaxError && statusHint === 400)) {
    return { error: 'Malformed or invalid request payload.', code: 'INVALID_REQUEST', category: 'validation', status: 400, retryable: false, requestId };
  }
  if (statusHint === 401 || lower.includes('unauthorized') || lower.includes('authentication required')) {
    return { error: 'Authentication is required for this resource.', code: 'UNAUTHENTICATED', category: 'auth', status: 401, retryable: false, requestId };
  }
  if (statusHint === 403 || lower.includes('access denied') || lower.includes('permission')) {
    return { error: 'You do not have permission to perform this action.', code: 'FORBIDDEN', category: 'authorization', status: 403, retryable: false, requestId };
  }
  if (statusHint === 404 || lower.includes('not found')) {
    return { error: 'The requested resource was not found.', code: 'NOT_FOUND', category: 'not_found', status: 404, retryable: false, requestId };
  }
  if (statusHint === 429 || lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('quota')) {
    return { error: 'Too many requests. Please pause briefly and retry.', code: 'RATE_LIMITED', category: 'rate_limit', status: 429, retryable: true, requestId };
  }
  if (
    pgCode.startsWith('08') ||
    pgCode === '57P01' ||
    pgCode === '57P02' ||
    pgCode === '57P03' ||
    pgCode === 'ENOENT' ||
    pgCode === 'ECONNREFUSED' ||
    pgCode === 'ECONNRESET' ||
    pgCode === 'ETIMEDOUT' ||
    pgCode === 'ENOTFOUND' ||
    lower.includes('connection terminated') ||
    lower.includes('.s.pgsql')
  ) {
    return { error: 'Database is temporarily unavailable. Please retry.', code: 'DB_UNAVAILABLE', category: 'database', status: 503, retryable: true, requestId };
  }
  if (lower.includes('gemini') || lower.includes('circuit breaker') || lower.includes('timeout')) {
    return { error: 'AI service is temporarily unavailable. Your saved data is unaffected.', code: 'AI_UNAVAILABLE', category: 'ai_provider', status: 503, retryable: true, requestId };
  }

  return {
    error: statusHint && statusHint < 500 && rawMessage ? rawMessage : 'An unexpected server error occurred.',
    code: statusHint && statusHint < 500 ? 'CLIENT_ERROR' : 'INTERNAL_ERROR',
    category: 'internal',
    status: statusHint && statusHint >= 400 && statusHint < 600 ? statusHint : 500,
    retryable: statusHint ? statusHint >= 500 : true,
    requestId,
  };
}

// =============================================================================
// CROSS-MODULE AI CONTEXT & PROVENANCE ENVELOPE (Modules 3 & 7)
// =============================================================================

export interface ProvenanceCitation {
  documentId: number;
  title: string;
  pageNumber: number;
  sectionName?: string;
  excerpt: string;
}

export interface ResearchContextEnvelope {
  userId: number;
  requestId: string;
  projectId: string | null;
  sessionId: string | null;
  authorizedDocumentIds: number[];
  rejectedDocumentIds: number[];
  language: string;
  scriptMode: 'native' | 'transliteration' | 'mixed';
  retrievalMeta: {
    module: string;
    grounded: boolean;
    sourceCount: number;
  };
  citations: ProvenanceCitation[];
}

/**
 * Verifies ownership of every candidate documentId before attaching it to any
 * AI context envelope. Strictly strips unauthorized or nonexistent document IDs
 * so unrelated or cross-user records can never contaminate AI prompts.
 */
export async function buildVerifiedProvenanceEnvelope(params: {
  userId: number;
  candidateDocumentIds: number[];
  projectId?: string | null;
  sessionId?: string | null;
  language?: string;
  scriptMode?: 'native' | 'transliteration' | 'mixed';
  module: string;
  citations?: ProvenanceCitation[];
}): Promise<ResearchContextEnvelope> {
  const uniqueIds = [...new Set(params.candidateDocumentIds.filter((n) => Number.isInteger(n) && n > 0))];
  let authorizedDocumentIds: number[] = [];

  if (uniqueIds.length > 0) {
    const owned = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, uniqueIds)));
    authorizedDocumentIds = owned.map((d) => d.id);
  }

  const allowedSet = new Set(authorizedDocumentIds);
  const rejectedDocumentIds = uniqueIds.filter((id) => !allowedSet.has(id));
  const verifiedCitations = (params.citations ?? []).filter((c) => allowedSet.has(c.documentId));

  return {
    userId: params.userId,
    requestId: requestTrace.getStore()?.requestId ?? 'bg',
    projectId: params.projectId ?? null,
    sessionId: params.sessionId ?? null,
    authorizedDocumentIds,
    rejectedDocumentIds,
    language: params.language ?? 'en',
    scriptMode: params.scriptMode ?? 'native',
    retrievalMeta: {
      module: params.module,
      grounded: authorizedDocumentIds.length > 0,
      sourceCount: verifiedCitations.length,
    },
    citations: verifiedCitations,
  };
}
