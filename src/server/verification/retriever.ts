import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documentChunks, documentPages } from '../../db/schema.ts';
import {
  computeTokenOverlap,
  extractSignificantTokens,
  normalizeTextForMatch,
} from '../articleGenerator/validator.ts';
import { hybridRetrieve, type RagRetrievedChunk } from '../rag/retriever.ts';

export interface LoadedChunk {
  chunkIndex: number;
  pageNumber: number;
  content: string;
  embedding: number[] | null;
  detectedSection: string;
  hasTableCue: boolean;
  hasStatisticalCue: boolean;
  isReferences: boolean;
}

export interface RetrievedEvidencePassage {
  pageNumber: number;
  paperSection: string;
  chunkIndex: number;
  content: string;
  surroundingContext: string;
  retrievalScore: number;
  semanticScore: number;
  lexicalScore: number;
  numericBonus: number;
  hasTableCue: boolean;
  hasStatisticalCue: boolean;
  documentId?: number;
  documentTitle?: string;
  authors?: string[];
  publicationYear?: number | null;
  stanceHint?: 'primary' | 'counter_cue';
  rerankMethod?: string;
}

export interface QuoteVerificationResult {
  verified: boolean;
  matchType: 'exact' | 'lexical' | 'unverified';
  overlap: number;
  matchedPageNumber: number | null;
}

const SECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Abstract', regex: /(?:^|\n)\s*(?:abstract|summary)\s*(?:[:.\n]|$)/i },
  { label: 'Introduction', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?introduction\b/i },
  { label: 'Related Work', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?(?:related work|literature review|background)\b/i },
  { label: 'Methods', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?(?:materials?\s+and\s+methods?|methodology|methods?|experimental\s+(?:setup|design|methods?)|study\s+design|patients?\s+and\s+methods?)\b/i },
  { label: 'Results', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?(?:results?(?:\s+and\s+discussion)?|findings?|experimental\s+results?|evaluation|empirical\s+results?)\b/i },
  { label: 'Discussion', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?discussion\b/i },
  { label: 'Limitations', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?(?:limitations?|threats?\s+to\s+validity)\b/i },
  { label: 'Conclusion', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?conclusions?(?:\s+and\s+future\s+work)?\b/i },
  { label: 'Appendix', regex: /(?:^|\n)\s*(?:appendix|supplementary\s+(?:material|information))\b/i },
  { label: 'References', regex: /(?:^|\n)\s*(?:\d+[.\s]+)?(?:references|bibliography)\s*(?:\n|$)/i },
];

const TABLE_CUE_RE = /\btable\s+\d+\b|\bfig(?:ure)?\.?\s+\d+\b/i;
const STAT_CUE_RE = /(?:\bp\s*[<=>]\s*0?\.\d+|\b95%\s*ci\b|\bci\s*[:\[]|±|\b\d+(?:\.\d+)?%\b|\bsd\s*=|\bn\s*=\s*\d+|\b(?:odds|hazard)\s+ratio\b|\bcohen'?s?\s*d\b|\bauc\b|\bf1\b)/i;
const CONTRAST_CUE_RE = /\b(however|contrary|in contrast|nevertheless|although|did not|no significant|failed to|limitation|unlike|whereas|outperformed by|lower than|decreases?|contradict|inconsistent)\b/i;

/**
 * Detects the best academic section label for a chunk using current text and rolling page context.
 */
export function detectPaperSection(chunkText: string, previousSection = 'Document Body'): string {
  const head = chunkText.slice(0, 600);
  for (const { label, regex } of SECTION_PATTERNS) {
    if (regex.test(head)) return label;
  }
  const tableMatch = chunkText.match(/\b(Table\s+\d+)\b/i);
  if (tableMatch && chunkText.length < 1400 && previousSection === 'Results') {
    return `Results (${tableMatch[1]})`;
  }
  return previousSection;
}

/**
 * Extracts numeric/statistical literals (e.g., "94.2%", "0.05", "120", "3.5") for exact matching.
 */
export function extractNumericLiterals(text: string): string[] {
  const matches = text.match(/(?<!\w)\d+(?:[.,]\d+)?%?(?!\w)/g);
  if (!matches) return [];
  const filtered = matches
    .map((m) => m.replace(/,/g, ''))
    .filter((m) => {
      if (/^\d$/.test(m)) return false;
      return true;
    });
  return [...new Set(filtered)];
}

/**
 * Detects numeric mismatches between a claim and its retrieved supporting evidence passages.
 * Surfaces potential altered/rounded/hallucinated metrics (e.g. claim says 94.2%, source says 84.2%).
 */
export function detectNumericDiscrepancies(claimText: string, evidenceTexts: string[]): string[] {
  const claimNums = extractNumericLiterals(claimText).filter((n) => {
    if (/^(19|20)\d{2}$/.test(n)) return false;
    return true;
  });
  if (claimNums.length === 0) return [];

  const combined = evidenceTexts.join(' ').replace(/,/g, '');
  const missing: string[] = [];

  for (const num of claimNums) {
    const bare = num.replace(/%$/, '');
    const escaped = bare.replace('.', '\\.');
    const foundExact = new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(combined);
    if (!foundExact) {
      missing.push(num);
    }
  }
  return missing;
}

/**
 * Loads all chunks and pages for a single user-owned document, tagging sections sequentially.
 * Kept for full-page quote verification maps and fallback lexical scanning.
 */
export async function loadDocumentEvidenceIndex(
  userId: number,
  documentId: number
): Promise<{
  pages: Array<{ pageNumber: number; textContent: string }>;
  chunks: LoadedChunk[];
  pageTextMap: Map<number, string>;
  embeddingsAvailable: boolean;
}> {
  const [pages, rawChunks] = await Promise.all([
    db
      .select({
        pageNumber: documentPages.pageNumber,
        textContent: documentPages.textContent,
      })
      .from(documentPages)
      .where(eq(documentPages.documentId, documentId))
      .orderBy(asc(documentPages.pageNumber)),
    db
      .select({
        chunkIndex: documentChunks.chunkIndex,
        pageNumber: documentChunks.pageNumber,
        content: documentChunks.content,
        embedding: documentChunks.embedding,
      })
      .from(documentChunks)
      .where(and(eq(documentChunks.userId, userId), eq(documentChunks.documentId, documentId)))
      .orderBy(asc(documentChunks.chunkIndex)),
  ]);

  const pageTextMap = new Map(pages.map((p) => [p.pageNumber, p.textContent]));
  let rollingSection = 'Title / Abstract';
  let embeddingsCount = 0;

  const chunks: LoadedChunk[] = rawChunks.map((c) => {
    const detected = detectPaperSection(c.content, rollingSection);
    rollingSection = detected.startsWith('Results (') ? 'Results' : detected;
    if (Array.isArray(c.embedding) && c.embedding.length > 0) embeddingsCount += 1;

    return {
      chunkIndex: c.chunkIndex,
      pageNumber: c.pageNumber,
      content: c.content,
      embedding: Array.isArray(c.embedding) && c.embedding.length > 0 ? c.embedding : null,
      detectedSection: detected,
      hasTableCue: TABLE_CUE_RE.test(c.content),
      hasStatisticalCue: STAT_CUE_RE.test(c.content),
      isReferences: detected === 'References',
    };
  });

  if (chunks.length === 0 && pages.length > 0) {
    pages.forEach((p, idx) => {
      const detected = detectPaperSection(p.textContent, rollingSection);
      rollingSection = detected.startsWith('Results (') ? 'Results' : detected;
      chunks.push({
        chunkIndex: idx,
        pageNumber: p.pageNumber,
        content: p.textContent.slice(0, 1800),
        embedding: null,
        detectedSection: detected,
        hasTableCue: TABLE_CUE_RE.test(p.textContent),
        hasStatisticalCue: STAT_CUE_RE.test(p.textContent),
        isReferences: detected === 'References',
      });
    });
  }

  return {
    pages,
    chunks,
    pageTextMap,
    embeddingsAvailable: embeddingsCount > 0,
  };
}

function scoreNumericMatch(claimNums: string[], chunkContent: string): number {
  if (claimNums.length === 0) return 0;
  const cleaned = chunkContent.replace(/,/g, '');
  let hits = 0;
  for (const num of claimNums) {
    const bare = num.replace(/%$/, '');
    const escaped = bare.replace('.', '\\.');
    if (new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(cleaned)) {
      hits += 1;
    }
  }
  return hits / claimNums.length;
}

function buildSurroundingContext(chunks: LoadedChunk[], targetIdx: number): string {
  const prev = targetIdx > 0 ? chunks[targetIdx - 1] : null;
  const curr = chunks[targetIdx];
  const next = targetIdx < chunks.length - 1 ? chunks[targetIdx + 1] : null;

  const parts: string[] = [];
  if (prev && Math.abs(prev.pageNumber - curr.pageNumber) <= 1) {
    const tail = prev.content.slice(-220).trim();
    if (tail) parts.push(`[Prev p.${prev.pageNumber}] …${tail}`);
  }
  parts.push(`[Main p.${curr.pageNumber}] ${curr.content}`);
  if (next && Math.abs(next.pageNumber - curr.pageNumber) <= 1) {
    const head = next.content.slice(0, 220).trim();
    if (head) parts.push(`[Next p.${next.pageNumber}] ${head}…`);
  }
  return parts.join('\n');
}

function mapRagChunkToEvidencePassage(
  chunk: RagRetrievedChunk,
  claimStatement: string,
  claimNums: string[],
  stanceHint: 'primary' | 'counter_cue'
): RetrievedEvidencePassage {
  const lex = computeTokenOverlap(claimStatement, chunk.content);
  const numBonus = scoreNumericMatch(claimNums, chunk.content);
  const surroundingContext =
    chunk.parentContent && chunk.parentContent.trim().length > chunk.content.length
      ? `[Parent p.${chunk.pageNumber} | ${chunk.sectionName}] ${chunk.parentContent.slice(0, 1800)}`
      : `[Main p.${chunk.pageNumber} | ${chunk.sectionName}] ${chunk.content}`;

  return {
    pageNumber: chunk.pageNumber,
    paperSection: chunk.sectionName || chunk.canonicalSection || 'Document Body',
    chunkIndex: chunk.chunkId,
    content: chunk.content,
    surroundingContext,
    retrievalScore: Math.round(Math.min(1, Math.max(0, chunk.score)) * 1000) / 1000,
    semanticScore: Math.round(Math.min(1, Math.max(0, chunk.semanticScore)) * 1000) / 1000,
    lexicalScore: Math.round(Math.min(1, Math.max(0, Math.max(lex, chunk.lexicalScore))) * 1000) / 1000,
    numericBonus: Math.round(numBonus * 1000) / 1000,
    hasTableCue: chunk.chunkType === 'table' || chunk.chunkType === 'figure_caption' || TABLE_CUE_RE.test(chunk.content),
    hasStatisticalCue: STAT_CUE_RE.test(chunk.content),
    documentId: chunk.documentId,
    documentTitle: chunk.title,
    authors: chunk.authors,
    publicationYear: chunk.publicationYear,
    stanceHint,
    rerankMethod: chunk.rankMethod,
  };
}

/**
 * Retrieves supporting, contextual, and potential counter-evidence passages for claims
 * by reusing the existing Stage 2 RAG v2 `hybridRetrieve()` engine (pgvector + FTS +
 * pg_trgm + 5-dimension reranking), falling back gracefully to local lexical scan only
 * when no document_chunks rows exist yet in PostgreSQL.
 */
export async function retrieveEvidenceForClaims(params: {
  userId?: number;
  documentIds?: number[];
  claims: Array<{ claimId: string; claimStatement: string; sourceSection: string }>;
  chunks: LoadedChunk[];
  embeddingsAvailable: boolean;
  topK?: number;
  includeCounterCueSearch?: boolean;
}): Promise<{
  resultsByClaim: Map<string, RetrievedEvidencePassage[]>;
  lexicalFallbackUsed: boolean;
  avgRetrievalMs: number;
  ragEngine: 'rag_v2_hybrid_rrf' | 'legacy_local';
  vectorBackend: 'pgvector' | 'jsonb' | 'fts_only' | 'none';
}> {
  const start = Date.now();
  const topK = Math.min(8, Math.max(2, params.topK ?? 4));
  const resultsByClaim = new Map<string, RetrievedEvidencePassage[]>();

  if (params.claims.length === 0) {
    return {
      resultsByClaim,
      lexicalFallbackUsed: true,
      avgRetrievalMs: 0,
      ragEngine: 'legacy_local',
      vectorBackend: 'none',
    };
  }

  // Primary path: reuse RAG v2 hybridRetrieve() whenever userId & documentIds are supplied
  if (params.userId && params.documentIds && params.documentIds.length > 0) {
    let anyEmbeddingsUsed = false;
    let detectedBackend: 'pgvector' | 'jsonb' | 'fts_only' | 'none' = 'fts_only';
    let ragHadAnyHits = false;

    const concurrency = 4;
    for (let i = 0; i < params.claims.length; i += concurrency) {
      const batch = params.claims.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (claim) => {
          const claimNums = extractNumericLiterals(claim.claimStatement).filter(
            (n) => !/^(19|20)\d{2}$/.test(n)
          );
          try {
            const primaryRes = await hybridRetrieve({
              userId: params.userId!,
              documentIds: params.documentIds!,
              query: claim.claimStatement,
              topK,
              includeParentContext: true,
            });
            if (primaryRes.embeddingsUsed) anyEmbeddingsUsed = true;
            if (primaryRes.vectorBackend === 'pgvector' || primaryRes.vectorBackend === 'jsonb') {
              detectedBackend = primaryRes.vectorBackend;
            } else if (detectedBackend === 'none') {
              detectedBackend = primaryRes.vectorBackend;
            }

            const seen = new Set<string>();
            const passages: RetrievedEvidencePassage[] = [];
            for (const c of primaryRes.chunks) {
              if (c.chunkType === 'references') continue;
              const sig = `${c.documentId}:${c.pageNumber}:${c.content.slice(0, 100).toLowerCase().replace(/\s+/g, ' ')}`;
              if (seen.has(sig)) continue;
              seen.add(sig);
              passages.push(mapRagChunkToEvidencePassage(c, claim.claimStatement, claimNums, 'primary'));
            }

            // Optional counter-evidence / limitation probe using lexical+hybrid cues
            if (params.includeCounterCueSearch !== false && passages.length > 0) {
              const coreTokens = [...extractSignificantTokens(claim.claimStatement)].slice(0, 6).join(' ');
              if (coreTokens.length > 6) {
                const counterRes = await hybridRetrieve({
                  userId: params.userId!,
                  documentIds: params.documentIds!,
                  query: `${coreTokens} limitation however contrast failed did not contradiction`,
                  topK: 2,
                  includeParentContext: false,
                  forceLexicalOnly: true,
                }).catch(() => null);

                if (counterRes) {
                  for (const cc of counterRes.chunks) {
                    if (cc.chunkType === 'references' || !CONTRAST_CUE_RE.test(cc.content)) continue;
                    const sig = `${cc.documentId}:${cc.pageNumber}:${cc.content.slice(0, 100).toLowerCase().replace(/\s+/g, ' ')}`;
                    if (seen.has(sig)) continue;
                    seen.add(sig);
                    passages.push(
                      mapRagChunkToEvidencePassage(cc, claim.claimStatement, claimNums, 'counter_cue')
                    );
                    if (passages.length >= topK + 1) break;
                  }
                }
              }
            }

            if (passages.length > 0) ragHadAnyHits = true;
            resultsByClaim.set(claim.claimId, passages);
          } catch (err) {
            console.warn('[verification:retriever] hybridRetrieve fallback for claim:', claim.claimId, err);
            resultsByClaim.set(claim.claimId, []);
          }
        })
      );
    }

    if (ragHadAnyHits) {
      const avgRetrievalMs = Math.max(1, Math.round((Date.now() - start) / params.claims.length));
      return {
        resultsByClaim,
        lexicalFallbackUsed: !anyEmbeddingsUsed,
        avgRetrievalMs,
        ragEngine: 'rag_v2_hybrid_rrf',
        vectorBackend: detectedBackend,
      };
    }
  }

  // Fallback path: local lexical + numeric scoring over loaded chunks/pseudo-chunks
  if (params.chunks.length === 0) {
    return {
      resultsByClaim,
      lexicalFallbackUsed: true,
      avgRetrievalMs: 0,
      ragEngine: 'legacy_local',
      vectorBackend: 'none',
    };
  }

  const nonRefIndices: number[] = [];
  for (let i = 0; i < params.chunks.length; i++) {
    if (!params.chunks[i].isReferences) nonRefIndices.push(i);
  }
  const candidateIndices =
    nonRefIndices.length >= 2 ? nonRefIndices : params.chunks.map((_, i) => i);

  for (const claim of params.claims) {
    const claimTokens = extractSignificantTokens(claim.claimStatement);
    const claimNums = extractNumericLiterals(claim.claimStatement).filter(
      (n) => !/^(19|20)\d{2}$/.test(n)
    );

    const scored: Array<{ idx: number; total: number; lex: number; num: number }> = [];
    for (const idx of candidateIndices) {
      const chunk = params.chunks[idx];
      const lex = computeTokenOverlap(claim.claimStatement, chunk.content);
      const num = scoreNumericMatch(claimNums, chunk.content);
      let bonus = 0;
      if (claimNums.length > 0 && (chunk.hasTableCue || chunk.hasStatisticalCue)) bonus += 0.05;
      if (claimTokens.size > 0 && chunk.content.length < 180) bonus -= 0.08;
      const total = Math.min(1, Math.max(0, lex * 0.72 + num * 0.28 + bonus));
      scored.push({ idx, total, lex, num });
    }

    scored.sort((a, b) => b.total - a.total);
    const selected: RetrievedEvidencePassage[] = [];
    const seenSigs = new Set<string>();

    for (const entry of scored) {
      const chunk = params.chunks[entry.idx];
      const sig = `${chunk.pageNumber}:${chunk.content.slice(0, 110).toLowerCase().replace(/\s+/g, ' ')}`;
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);

      selected.push({
        pageNumber: chunk.pageNumber,
        paperSection: chunk.detectedSection,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        surroundingContext: buildSurroundingContext(params.chunks, entry.idx),
        retrievalScore: Math.round(entry.total * 1000) / 1000,
        semanticScore: 0,
        lexicalScore: Math.round(entry.lex * 1000) / 1000,
        numericBonus: Math.round(entry.num * 1000) / 1000,
        hasTableCue: chunk.hasTableCue,
        hasStatisticalCue: chunk.hasStatisticalCue,
        stanceHint: CONTRAST_CUE_RE.test(chunk.content) ? 'counter_cue' : 'primary',
        rerankMethod: 'lexical_fallback',
      });
      if (selected.length >= topK) break;
    }

    resultsByClaim.set(claim.claimId, selected);
  }

  const avgRetrievalMs = Math.max(1, Math.round((Date.now() - start) / params.claims.length));
  return {
    resultsByClaim,
    lexicalFallbackUsed: true,
    avgRetrievalMs,
    ragEngine: 'legacy_local',
    vectorBackend: 'fts_only',
  };
}

/**
 * Deterministically verifies whether an AI-quoted supporting excerpt actually exists
 * inside the cited page text (or anywhere in the document if page drifted by ±1).
 * Never lets fabricated quotes pass as verified evidence.
 */
export function verifySupportingQuote(
  quote: string,
  citedPage: number | null,
  pageTextMap: Map<number, string>
): QuoteVerificationResult {
  const cleanedQuote = quote.trim();
  if (cleanedQuote.length < 8) {
    return { verified: false, matchType: 'unverified', overlap: 0, matchedPageNumber: null };
  }

  const normQuote = normalizeTextForMatch(cleanedQuote);
  if (normQuote.length < 6) {
    return { verified: false, matchType: 'unverified', overlap: 0, matchedPageNumber: null };
  }

  const checkPage = (pageNum: number): QuoteVerificationResult | null => {
    const pageText = pageTextMap.get(pageNum);
    if (!pageText) return null;
    const normPage = normalizeTextForMatch(pageText);
    if (normPage.includes(normQuote)) {
      return { verified: true, matchType: 'exact', overlap: 1, matchedPageNumber: pageNum };
    }
    const overlap = computeTokenOverlap(cleanedQuote, pageText);
    if (overlap >= 0.72) {
      return { verified: true, matchType: 'lexical', overlap, matchedPageNumber: pageNum };
    }
    return null;
  };

  if (citedPage != null) {
    const direct = checkPage(citedPage);
    if (direct) return direct;

    for (const neighbor of [citedPage - 1, citedPage + 1]) {
      const adj = checkPage(neighbor);
      if (adj) return adj;
    }
  }

  let bestOverlap = 0;
  let bestPage: number | null = null;
  for (const [pageNum, pageText] of pageTextMap.entries()) {
    const normPage = normalizeTextForMatch(pageText);
    if (normPage.includes(normQuote)) {
      return { verified: true, matchType: 'exact', overlap: 1, matchedPageNumber: pageNum };
    }
    const ov = computeTokenOverlap(cleanedQuote, pageText);
    if (ov > bestOverlap) {
      bestOverlap = ov;
      bestPage = pageNum;
    }
  }

  if (bestOverlap >= 0.78 && bestPage != null) {
    return { verified: true, matchType: 'lexical', overlap: bestOverlap, matchedPageNumber: bestPage };
  }

  return {
    verified: false,
    matchType: 'unverified',
    overlap: Math.round(bestOverlap * 1000) / 1000,
    matchedPageNumber: null,
  };
}
