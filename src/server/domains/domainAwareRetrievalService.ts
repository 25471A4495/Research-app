import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents } from '../../db/schema.ts';
import { hybridRetrieve, type RagRetrievalResult, type RagRetrievedChunk } from '../rag/retriever.ts';
import { UniversalLanguageService } from '../understandx/languageService.ts';
import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import { normalizeDisciplineId } from './taxonomy.ts';
import type { DisciplineId } from './types.ts';

export type DomainRetrievalStatus =
  | 'ok'
  | 'no_matching_documents'
  | 'insufficient_evidence'
  | 'db_unavailable';

export interface DomainAwareRetrievalResult extends RagRetrievalResult {
  expandedQuery: string;
  ontologyTermsAdded: string[];
  primaryDisciplineFilter: DisciplineId | 'all';
  crossDomainIncluded: boolean;
  crossDomainChunkCount: number;
  retrievalStatus: DomainRetrievalStatus;
  accessibleDocumentCount: number;
  storageNote: string;
}

const STORAGE_PROVENANCE_NOTE =
  'Searches authenticated user papers indexed in PostgreSQL/pgvector. Files analyzed only inside the standalone Document Analyzer (Firestore) are not automatically indexed here unless uploaded to Research Library.';

/**
 * DomainAwareRetrievalService:
 * Upgrades existing Stage 2 RAG v2 `hybridRetrieve()` without duplicating retrieval infrastructure.
 * - Expands queries with verified ontology synonyms & cross-domain concept equivalents.
 * - Supports primary + secondary discipline & alias-normalized filtering (`medicine` -> `medicine_healthcare`).
 * - Runs soft cross-disciplinary retrieval fallback when enabled so strict domain filters
 *   never hide relevant cross-domain evidence unnecessarily.
 * - Clearly distinguishes missing documents vs insufficient evidence vs database errors.
 */
export class DomainAwareRetrievalService {
  static async retrieve(params: {
    userId: number;
    query: string;
    discipline?: DisciplineId | 'all';
    subfield?: string;
    documentIds?: number[];
    includeCrossDomain?: boolean;
    topK?: number;
  }): Promise<DomainAwareRetrievalResult> {
    const discipline = params.discipline ?? 'all';
    const includeCrossDomain = params.includeCrossDomain !== false;
    const topK = Math.min(16, Math.max(2, params.topK ?? 8));

    // Check user's indexed library count so we distinguish "empty library" from "no matching evidence"
    const userDocs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, params.userId)));
    const accessibleDocumentCount = userDocs.length;

    if (accessibleDocumentCount === 0) {
      return {
        chunks: [],
        queryUnderstanding: {
          originalQuery: params.query,
          effectiveQuery: params.query.trim(),
          queryVariants: [params.query.trim()].filter(Boolean),
          detectedLanguage: UniversalLanguageService.detectInputLanguage(params.query),
          intent: 'general',
          sectionHints: [],
          usedHistoryContext: false,
          isMultiDocIntent: false,
        },
        vectorBackend: 'none',
        embeddingsUsed: false,
        totalCandidateChunks: 0,
        retrievalMs: 0,
        rerankProvider: 'heuristic',
        rerankMs: 0,
        cacheHit: false,
        configVersion: 'v2-hybrid-rrf',
        insufficientEvidence: true,
        expandedQuery: params.query,
        ontologyTermsAdded: [],
        primaryDisciplineFilter: discipline,
        crossDomainIncluded: false,
        crossDomainChunkCount: 0,
        retrievalStatus: 'no_matching_documents',
        accessibleDocumentCount: 0,
        storageNote: STORAGE_PROVENANCE_NOTE,
      };
    }

    const ontologyTermsAdded = OntologyIntegrationService.expandQueryTerms(
      params.query,
      discipline === 'all' ? undefined : discipline
    );
    const expandedQuery =
      ontologyTermsAdded.length > 0
        ? `${params.query} (${ontologyTermsAdded.slice(0, 4).join(', ')})`
        : params.query;

    // 1. Primary scoped retrieval using existing RAG v2 engine (matches primary + secondary + legacy aliases)
    const primary = await hybridRetrieve({
      userId: params.userId,
      query: expandedQuery,
      documentIds: params.documentIds,
      filters: {
        discipline: discipline === 'all' ? undefined : discipline,
        subfield: params.subfield,
      },
      topK,
      includeParentContext: true,
    });

    if (!includeCrossDomain || discipline === 'all') {
      const status: DomainRetrievalStatus =
        primary.chunks.length > 0
          ? 'ok'
          : primary.totalCandidateChunks === 0
            ? 'no_matching_documents'
            : 'insufficient_evidence';
      return {
        ...primary,
        expandedQuery,
        ontologyTermsAdded,
        primaryDisciplineFilter: discipline,
        crossDomainIncluded: false,
        crossDomainChunkCount: 0,
        retrievalStatus: status,
        accessibleDocumentCount,
        storageNote: STORAGE_PROVENANCE_NOTE,
      };
    }

    // 2. Soft cross-domain pass (unfiltered by discipline) so relevant evidence from
    //    other disciplines (e.g., AI + Healthcare, Economics + Agriculture) is preserved!
    const cross = await hybridRetrieve({
      userId: params.userId,
      query: expandedQuery,
      documentIds: params.documentIds,
      topK: Math.min(6, Math.max(3, Math.ceil(topK / 2))),
      includeParentContext: true,
    });

    const seen = new Set<number>(primary.chunks.map((c) => c.chunkId));
    const merged: RagRetrievedChunk[] = [...primary.chunks];
    let crossDomainChunkCount = 0;

    for (const ch of cross.chunks) {
      if (seen.has(ch.chunkId)) continue;
      if (normalizeDisciplineId(ch.discipline) !== discipline) {
        crossDomainChunkCount += 1;
        seen.add(ch.chunkId);
        merged.push(ch);
      }
    }

    merged.sort((a, b) => b.score - a.score);
    const finalChunks = merged.slice(0, topK + 2);
    const status: DomainRetrievalStatus =
      finalChunks.length > 0
        ? 'ok'
        : primary.totalCandidateChunks === 0 && cross.totalCandidateChunks === 0
          ? 'no_matching_documents'
          : 'insufficient_evidence';

    return {
      ...primary,
      chunks: finalChunks,
      insufficientEvidence: finalChunks.length === 0,
      expandedQuery,
      ontologyTermsAdded,
      primaryDisciplineFilter: discipline,
      crossDomainIncluded: true,
      crossDomainChunkCount,
      retrievalStatus: status,
      accessibleDocumentCount,
      storageNote: STORAGE_PROVENANCE_NOTE,
    };
  }
}
