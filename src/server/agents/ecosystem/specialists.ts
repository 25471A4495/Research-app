import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../db/index.ts';
import {
  analysisResults,
  documentPages,
  documents,
  evidenceVerificationClaims,
  researchGaps,
} from '../../../db/schema.ts';
import { RESEARCH_CONNECTORS, deduplicatePapers } from '../../connectors/registry.ts';
import { DomainClassificationService } from '../../domains/domainClassificationService.ts';
import { getSavedDomainAnalysis } from '../../domains/orchestrator.ts';
import { DISCIPLINE_MAP } from '../../domains/taxonomy.ts';
import type { DisciplineId } from '../../domains/types.ts';
import { callJsonInteraction } from '../../gemini.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRows } from '../../dbCompat.ts';
import { AdaptiveLearningEngine } from '../../learning/adaptiveService.ts';
import { getSavedMlProfile, listMlComparisons } from '../../ml/orchestrator.ts';
import { estimateTokens } from '../../perf/modelRouter.ts';
import { hybridRetrieve } from '../../rag/retriever.ts';
import { UniversalLanguageService } from '../../understandx/languageService.ts';
import { getLatestVerificationReport } from '../../verification/engine.ts';
import { detectNumericDiscrepancies, verifySupportingQuote } from '../../verification/retriever.ts';
import { CitationEngineService } from '../../workspace/citationService.ts';
import {
  assistWritingSection,
  buildLiteratureReviewDraft,
  extractReferenceFromDocument,
  listReferences,
} from '../../workspace/orchestrator.ts';
import type { AcademicReference } from '../../workspace/types.ts';
import {
  AgentRequestSchema,
  AgentResponseSchema,
  type AgentEvidenceRef,
  type AgentId,
  type AgentRequest,
  type AgentResponse,
} from './protocol.ts';

// Helper: load strictly user-owned documents & analyses
async function loadAuthorizedDocs(userId: number, docIds: number[]) {
  if (docIds.length === 0) return { docs: [], analyses: [] };
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDocs, analyses] = await Promise.all([
    db
      .select(safeDocSelect)
      .from(documents)
      .where(and(eq(documents.userId, userId), inArray(documents.id, docIds))),
    db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.userId, userId), inArray(analysisResults.documentId, docIds))),
  ]);
  return { docs: normalizeDocumentRows(rawDocs), analyses };
}

function checkAborted(signal: AbortSignal) {
  if (signal.aborted) {
    const err = new Error('Agent execution cancelled by user.');
    err.name = 'AbortError';
    throw err;
  }
}

async function withAgentTimeout<T>(promise: Promise<T>, timeoutMs: number, signal: AbortSignal): Promise<T> {
  checkAborted(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      const err = new Error('Agent execution cancelled by user.');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      reject(new Error(`Agent timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    promise
      .then((val) => {
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      })
      .catch((err) => {
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });
  });
}

function extractKeywords(text: string, limit = 8): string[] {
  const stop = new Set([
    'about', 'across', 'after', 'against', 'among', 'analysis', 'analyze', 'based', 'between',
    'draft', 'explain', 'finding', 'findings', 'from', 'help', 'into', 'literature', 'make',
    'method', 'methodology', 'more', 'paper', 'papers', 'please', 'research', 'review', 'scientific',
    'should', 'show', 'study', 'summarize', 'that', 'their', 'these', 'this', 'using', 'verify',
    'what', 'when', 'where', 'which', 'with', 'write', 'your',
  ]);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length >= 4 && !stop.has(w));
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k]) => k);
}

const useAi = (req: AgentRequest) =>
  req.inputContext.executionMode !== 'deterministic' && Boolean(process.env.GEMINI_API_KEY);

// Per-agent output schema validators for strict inter-agent handoffs
const DiscoveryOutSchema = z.object({
  topic: z.string(),
  researchQuestions: z.array(z.string()),
  objectives: z.array(z.string()),
  keywords: z.array(z.string()),
  libraryMatches: z.number().int().min(0),
  externalSourcesCount: z.number().int().min(0),
  sources: z.array(z.record(z.string(), z.unknown())),
});

const LiteratureOutSchema = z.object({
  papersAnalyzed: z.number().int().min(0),
  synthesis: z.string(),
  similarities: z.array(z.string()),
  differences: z.array(z.string()),
  limitations: z.array(z.string()),
});

const VerificationOutSchema = z.object({
  claimsEvaluated: z.number().int().min(0),
  supportedCount: z.number().int().min(0),
  conflictingCount: z.number().int().min(0),
  insufficientOrUnsupportedCount: z.number().int().min(0),
  findings: z.array(z.record(z.string(), z.unknown())),
});

const WritingOutSchema = z.object({
  sectionHeading: z.string(),
  draftText: z.string(),
  wordCount: z.number().int().min(0),
  groundedSourceCount: z.number().int().min(0),
});

const MlOutSchema = z.object({
  profilesInspected: z.number().int().min(0),
  architectures: z.array(z.string()),
  datasets: z.array(z.string()),
  metrics: z.array(z.string()),
  comparabilityNote: z.string(),
  comparisonsCount: z.number().int().min(0),
});

const CitationOutSchema = z.object({
  style: z.string(),
  formattedReferences: z.array(z.string()),
  incompleteCount: z.number().int().min(0),
  duplicateCount: z.number().int().min(0),
  metadataIssues: z.array(z.record(z.string(), z.unknown())),
});

const GapOutSchema = z.object({
  evidenceSupportedGaps: z.array(z.string()),
  authorReportedLimitations: z.array(z.string()),
  hypothesesForExploration: z.array(z.string()),
  totalGapsFound: z.number().int().min(0),
});

const LearningOutSchema = z.object({
  knowledgeLevel: z.string(),
  language: z.string(),
  scriptMode: z.string(),
  explanation: z.string(),
  keyConcepts: z.array(z.string()),
  knowledgeCheck: z.array(z.string()),
  healthSafetyNotice: z.string().nullable(),
});

const DomainOutSchema = z.object({
  primaryDomain: z.string(),
  primaryDomainName: z.string(),
  secondaryDomains: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  validationRules: z.array(z.string()),
  terminologyNotes: z.array(z.string()),
  healthSafetyNotice: z.string().nullable(),
});

// =============================================================================
// 1. RESEARCH DISCOVERY AGENT
// =============================================================================
async function runResearchDiscovery(req: AgentRequest, signal: AbortSignal) {
  const keywords = extractKeywords(req.prompt, 8);
  const refs: AgentEvidenceRef[] = [];
  const reused: string[] = [];
  const sources: Array<Record<string, unknown>> = [];
  let libraryMatches = 0;
  let externalSourcesCount = 0;
  const limitations: string[] = [];

  if (req.inputContext.authorizedDocumentIds.length > 0) {
    reused.push('hybridRetrieve');
    const rag = await hybridRetrieve({
      userId: req.userId,
      documentIds: req.inputContext.authorizedDocumentIds,
      query: req.prompt,
      topK: 6,
      forceLexicalOnly: !useAi(req),
    }).catch(() => null);
    if (rag && rag.chunks.length > 0) {
      libraryMatches = rag.chunks.length;
      for (const c of rag.chunks) {
        refs.push({
          documentId: c.documentId,
          sourceType: 'library_paper',
          title: c.title,
          pageNumber: c.pageNumber,
          sectionName: c.sectionName ?? null,
          excerpt: c.content.slice(0, 320),
          url: null,
          doi: null,
          verified: true,
        });
        sources.push({
          origin: 'library',
          documentId: c.documentId,
          title: c.title,
          pageNumber: c.pageNumber,
        });
      }
    }
  }

  // Query approved external research connectors only in auto mode (never blocks deterministic tests)
  if (req.inputContext.executionMode !== 'deterministic' && keywords.length > 0) {
    reused.push('RESEARCH_CONNECTORS', 'deduplicatePapers');
    const searchQuery = keywords.slice(0, 5).join(' ');
    const connectorIds = ['openalex', 'crossref'] as const;
    const results = await Promise.allSettled(
      connectorIds.map((id) =>
        RESEARCH_CONNECTORS[id].search({ query: searchQuery, limit: 4 })
      )
    );
    const collected = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.status === 'ok') {
        collected.push(...r.value.items);
      }
    }
    const deduped = deduplicatePapers(collected).slice(0, 6);
    externalSourcesCount = deduped.length;
    for (const p of deduped) {
      refs.push({
        documentId: null,
        sourceType: 'external_api',
        title: p.title,
        pageNumber: null,
        sectionName: p.sourceLabel,
        excerpt: (p.abstract ?? `${p.authors.slice(0, 3).join(', ')} (${p.year ?? 'n.d.'})`).slice(0, 320),
        url: p.sourceUrl || null,
        doi: p.doi || null,
        verified: Boolean(p.doi || p.sourceUrl),
      });
      sources.push({
        origin: p.sourceLabel,
        title: p.title,
        authors: p.authors.slice(0, 4),
        year: p.year,
        doi: p.doi,
        url: p.sourceUrl,
      });
    }
    if (deduped.length === 0) {
      limitations.push('External open-literature connectors returned no matches for the extracted keywords.');
    }
  }

  checkAborted(signal);

  const researchQuestions = [
    `What empirical evidence directly addresses: ${req.prompt.slice(0, 140)}?`,
    `Which methodologies and evaluation protocols best answer this topic across ${keywords.slice(0, 3).join(', ') || 'the target domain'}?`,
  ];
  const objectives = [
    `Map relevant library and approved external sources covering ${keywords.slice(0, 4).join(', ') || 'the request topic'}.`,
    'Extract verifiable claims, terminology, and key concepts for downstream review.',
  ];

  const output = DiscoveryOutSchema.parse({
    topic: keywords.slice(0, 4).join(' ') || req.prompt.slice(0, 80),
    researchQuestions,
    objectives,
    keywords,
    libraryMatches,
    externalSourcesCount,
    sources,
  });

  const summary =
    `Identified ${libraryMatches} library passage(s) and ${externalSourcesCount} external source(s) ` +
    `around keywords: ${keywords.slice(0, 6).join(', ') || 'general inquiry'}.`;

  return {
    output,
    summary,
    refs,
    confidence: libraryMatches + externalSourcesCount > 0 ? 0.82 : 0.48,
    basis: libraryMatches + externalSourcesCount > 0 ? 'Grounded in retrieved library/API sources' : 'Keyword scoping only (no matching sources)',
    limitations,
    mode: req.inputContext.executionMode === 'deterministic' ? ('deterministic_grounded' as const) : ('hybrid' as const),
    reusedServices: reused,
    tokensEst: estimateTokens(req.prompt + summary + JSON.stringify(sources.slice(0, 4))),
  };
}

// =============================================================================
// 2. LITERATURE REVIEW AGENT
// =============================================================================
async function runLiteratureReview(req: AgentRequest, signal: AbortSignal) {
  const { docs, analyses } = await loadAuthorizedDocs(req.userId, req.inputContext.authorizedDocumentIds);
  const byDoc = new Map(analyses.map((a) => [a.documentId, a]));
  const reused: string[] = ['analysisResults'];
  const refs: AgentEvidenceRef[] = [];
  const limitations: string[] = [];

  for (const d of docs) {
    const a = byDoc.get(d.id);
    refs.push({
      documentId: d.id,
      sourceType: 'analysis',
      title: d.title,
      pageNumber: 1,
      sectionName: 'Abstract & Synthesis',
      excerpt: (a?.results || d.abstract || d.title).slice(0, 320),
      url: null,
      doi: null,
      verified: Boolean(a),
    });
  }

  let synthesis = '';
  let mode: 'ai_grounded' | 'deterministic_grounded' | 'hybrid' = 'deterministic_grounded';

  if (docs.length >= 2 && useAi(req)) {
    checkAborted(signal);
    try {
      reused.push('buildLiteratureReviewDraft');
      const draft = await buildLiteratureReviewDraft({
        userId: req.userId,
        documentIds: docs.map((d) => d.id),
        title: `Orchestrated Review: ${req.prompt.slice(0, 60)}`,
      });
      synthesis = draft.sections.map((s) => `### ${s.heading}\n${s.content}`).join('\n\n');
      mode = 'ai_grounded';
    } catch {
      limitations.push('AI literature synthesis unavailable; fell back to structured deterministic comparison.');
    }
  }

  const allLimitations = [...new Set(analyses.flatMap((a) => a.limitations ?? []))].slice(0, 8);
  const sharedTopics = (() => {
    const counts = new Map<string, number>();
    for (const d of docs) {
      for (const t of d.topics ?? []) {
        const k = t.toLowerCase();
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    return [...counts.entries()].filter(([, c]) => c >= Math.min(2, Math.max(1, docs.length))).map(([k]) => k).slice(0, 6);
  })();

  const similarities =
    sharedTopics.length > 0
      ? sharedTopics.map((t) => `Shared theme across reviewed papers: ${t}.`)
      : docs.length >= 2
        ? [`All ${docs.length} selected papers belong to the active user-verified library scope.`]
        : [];

  const differences = docs.map((d) => {
    const a = byDoc.get(d.id);
    const meth = a?.methodology ? a.methodology.slice(0, 140) : 'Methodology not extracted';
    return `"${d.title}" (${d.publicationYear ?? 'n.d.'}) — ${meth}`;
  });

  if (!synthesis) {
    if (docs.length === 0) {
      limitations.push('No authorized papers selected; attach papers from your library for full comparative synthesis.');
      synthesis = 'No library documents were attached to synthesize. Select 2 or more analyzed papers to generate a citation-backed literature review.';
    } else {
      synthesis = docs
        .map((d) => {
          const a = byDoc.get(d.id);
          return (
            `**${d.title}** [DOC ${d.id}] (${d.publicationYear ?? 'n.d.'})\n` +
            `- Methodology: ${a?.methodology?.slice(0, 260) ?? 'Not extracted'}\n` +
            `- Findings: ${a?.results?.slice(0, 260) ?? ((d.abstract ?? '').slice(0, 260) || 'Not reported')}\n` +
            `- Limitations: ${(a?.limitations ?? []).slice(0, 3).join('; ') || 'Not explicitly reported'}`
          );
        })
        .join('\n\n');
    }
  }

  const output = LiteratureOutSchema.parse({
    papersAnalyzed: docs.length,
    synthesis,
    similarities,
    differences,
    limitations: allLimitations,
  });

  return {
    output,
    summary: `Synthesized ${docs.length} paper(s) with ${refs.length} source-level citation(s) and ${allLimitations.length} reported limitation(s).`,
    refs,
    confidence: docs.length >= 2 ? 0.84 : docs.length === 1 ? 0.65 : 0.3,
    basis: docs.length > 0 ? 'Grounded in library document analyses' : 'No attached papers',
    limitations,
    mode,
    reusedServices: reused,
    tokensEst: estimateTokens(synthesis),
  };
}

// =============================================================================
// 3. EVIDENCE VERIFICATION AGENT
// =============================================================================
async function runEvidenceVerificationAgent(req: AgentRequest, signal: AbortSignal) {
  const docIds = req.inputContext.authorizedDocumentIds;
  const reused: string[] = ['verifySupportingQuote', 'detectNumericDiscrepancies'];
  const refs: AgentEvidenceRef[] = [];
  const findings: Array<Record<string, unknown>> = [];
  const limitations: string[] = [];

  let supportedCount = 0;
  let conflictingCount = 0;
  let insufficientOrUnsupportedCount = 0;

  if (docIds.length > 0) {
    reused.push('getLatestVerificationReport');
    const { docs: ownedDocs } = await loadAuthorizedDocs(req.userId, docIds);
    const titleById = new Map(ownedDocs.map((d) => [d.id, d.title]));
    for (const docId of docIds.slice(0, 4)) {
      checkAborted(signal);
      const report = await getLatestVerificationReport(req.userId, docId).catch(() => null);
      if (report && report.claims.length > 0) {
        const docTitle = titleById.get(docId) ?? `Paper #${docId}`;
        for (const cl of report.claims.slice(0, 8)) {
          if (cl.status === 'directly_supported' || cl.status === 'partially_supported') supportedCount++;
          else if (cl.status === 'conflicting_evidence') conflictingCount++;
          else insufficientOrUnsupportedCount++;

          findings.push({
            documentId: docId,
            claim: cl.claimStatement,
            status: cl.status,
            numericMismatches: cl.numericMismatches ?? [],
            confidenceBps: cl.confidenceBps,
          });
          refs.push({
            documentId: docId,
            sourceType: 'verification_claim',
            title: docTitle,
            pageNumber: cl.primaryPageNumber ?? null,
            sectionName: cl.primarySection ?? null,
            excerpt: cl.claimStatement.slice(0, 300),
            url: null,
            doi: null,
            verified: cl.status === 'directly_supported',
          });
        }
      }
    }

    // If no prior verification runs exist yet, deterministically verify excerpts against real stored pages
    if (findings.length === 0) {
      reused.push('hybridRetrieve');
      const [rag, pages] = await Promise.all([
        hybridRetrieve({
          userId: req.userId,
          documentIds: docIds,
          query: req.prompt,
          topK: 5,
          forceLexicalOnly: !useAi(req),
        }).catch(() => null),
        db
          .select({
            documentId: documentPages.documentId,
            pageNumber: documentPages.pageNumber,
            textContent: documentPages.textContent,
          })
          .from(documentPages)
          .where(inArray(documentPages.documentId, docIds)),
      ]);

      const pageMaps = new Map<number, Map<number, string>>();
      for (const p of pages) {
        if (!pageMaps.has(p.documentId)) pageMaps.set(p.documentId, new Map());
        pageMaps.get(p.documentId)!.set(p.pageNumber, p.textContent);
      }

      if (rag && rag.chunks.length > 0) {
        for (const c of rag.chunks.slice(0, 4)) {
          const snippet = c.content.trim().slice(0, 90);
          const pMap = pageMaps.get(c.documentId) ?? new Map([[c.pageNumber, c.content]]);
          const qCheck = verifySupportingQuote(snippet, c.pageNumber, pMap);
          const numIssues = detectNumericDiscrepancies(req.prompt, [c.content]);

          const status = qCheck.verified
            ? numIssues.length > 0
              ? 'partially_supported'
              : 'directly_supported'
            : 'insufficient_evidence';

          if (status === 'directly_supported' || status === 'partially_supported') supportedCount++;
          else insufficientOrUnsupportedCount++;

          findings.push({
            documentId: c.documentId,
            claim: snippet,
            status,
            quoteVerified: qCheck.verified,
            numericMismatches: numIssues,
          });
          refs.push({
            documentId: c.documentId,
            sourceType: 'library_paper',
            title: c.title,
            pageNumber: c.pageNumber,
            sectionName: c.sectionName ?? null,
            excerpt: c.content.slice(0, 280),
            url: null,
            doi: null,
            verified: qCheck.verified,
          });
        }
      } else {
        limitations.push('No stored verification claims or matching passages found for the selected documents.');
      }
    }
  } else {
    limitations.push('No documents attached; evidence verification requires library papers to check quotes and numbers.');
  }

  // Cross-check upstream claim count if persisted in DB
  if (docIds.length > 0) {
    const dbClaims = await db
      .select({ id: evidenceVerificationClaims.id })
      .from(evidenceVerificationClaims)
      .where(and(eq(evidenceVerificationClaims.userId, req.userId), inArray(evidenceVerificationClaims.documentId, docIds)))
      .limit(1);
    if (dbClaims.length === 0) {
      limitations.push('Tip: Run a full Evidence Explorer verification pass on these papers to store claim-level contradiction checks.');
    }
  }

  const output = VerificationOutSchema.parse({
    claimsEvaluated: findings.length,
    supportedCount,
    conflictingCount,
    insufficientOrUnsupportedCount,
    findings,
  });

  const summary =
    findings.length === 0
      ? 'No claims could be verified because no matching paper passages were provided.'
      : `Evaluated ${findings.length} claim(s): ${supportedCount} supported, ${conflictingCount} conflicting, ${insufficientOrUnsupportedCount} insufficient/unsupported.`;

  return {
    output,
    summary,
    refs,
    confidence: findings.length > 0 ? (supportedCount > 0 ? 0.86 : 0.62) : 0.35,
    basis: findings.length > 0 ? 'Deterministic quote & numeric verification against source pages' : 'No evidence passages available',
    limitations,
    mode: 'deterministic_grounded' as const,
    reusedServices: reused,
    tokensEst: estimateTokens(summary + JSON.stringify(findings.slice(0, 4))),
  };
}

// =============================================================================
// 4. SCIENTIFIC WRITING AGENT
// =============================================================================
async function runScientificWriting(req: AgentRequest, signal: AbortSignal) {
  const section = req.inputContext.writingSection || 'Literature Review';
  const reused: string[] = [];
  const refs: AgentEvidenceRef[] = [...req.sourceReferences.filter((r) => r.verified)];
  const limitations: string[] = [];

  let draftText = '';
  let mode: 'ai_grounded' | 'deterministic_grounded' | 'hybrid' = 'deterministic_grounded';

  const upstreamLit = req.inputContext.upstreamOutputs.literature_review as { synthesis?: string } | undefined;
  const upstreamVerify = req.inputContext.upstreamOutputs.evidence_verification as { findings?: Array<{ claim?: string; status?: string }> } | undefined;

  if (useAi(req)) {
    checkAborted(signal);
    try {
      reused.push('assistWritingSection');
      const res = await assistWritingSection({
        userId: req.userId,
        mode: 'draft',
        sectionHeading: section,
        currentText: upstreamLit?.synthesis?.slice(0, 1800) ?? '',
        instruction: `${req.prompt}\nMaintain formal academic prose. Rely strictly on verified evidence. Do not invent citations or numbers.`,
        sourceDocumentIds: req.inputContext.authorizedDocumentIds,
      });
      draftText = res.text;
      mode = 'ai_grounded';
      for (const c of res.citedSources) {
        refs.push({
          documentId: c.documentId,
          sourceType: 'library_paper',
          title: c.title,
          pageNumber: c.pageNumber,
          sectionName: section,
          excerpt: c.excerpt,
          url: null,
          doi: null,
          verified: true,
        });
      }
    } catch {
      limitations.push('AI drafting unavailable; constructed an evidence-grounded structured outline without fabricated claims.');
    }
  }

  if (!draftText) {
    reused.push('buildVerifiedProvenanceEnvelope');
    const groundedLines = refs.slice(0, 5).map((r) => `- Evidence from "${r.title}"${r.pageNumber ? ` (p.${r.pageNumber})` : ''}: ${r.excerpt.slice(0, 180)}`);
    const verifiedNote = upstreamVerify?.findings
      ? `Verification status: ${upstreamVerify.findings.filter((f) => f.status === 'directly_supported').length} claim(s) directly supported in upstream verification.`
      : 'Attach verified source passages before finalizing quantitative claims.';
    draftText = [
      `## ${section}`,
      `This draft frames the research objective: ${req.prompt.trim()}.`,
      upstreamLit?.synthesis ? upstreamLit.synthesis.slice(0, 1200) : '',
      groundedLines.length > 0 ? `### Grounded Source Evidence\n${groundedLines.join('\n')}` : 'No verified source excerpts were attached; no external citations have been fabricated.',
      `### Evidence Integrity Note\n${verifiedNote}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const wordCount = draftText.split(/\s+/).filter(Boolean).length;
  const output = WritingOutSchema.parse({
    sectionHeading: section,
    draftText,
    wordCount,
    groundedSourceCount: refs.length,
  });

  return {
    output,
    summary: `Drafted ${section} (${wordCount} words) grounded in ${refs.length} verified source reference(s).`,
    refs,
    confidence: refs.length > 0 ? 0.8 : 0.45,
    basis: refs.length > 0 ? 'Grounded exclusively in verified upstream/library evidence' : 'Structural outline only (no attached sources)',
    limitations,
    mode,
    reusedServices: reused,
    tokensEst: estimateTokens(draftText),
  };
}

// =============================================================================
// 5. ML/DL RESEARCH AGENT
// =============================================================================
async function runMlDlResearch(req: AgentRequest, signal: AbortSignal) {
  const docIds = req.inputContext.authorizedDocumentIds;
  const reused: string[] = ['getSavedMlProfile', 'listMlComparisons'];
  const refs: AgentEvidenceRef[] = [];
  const architectures = new Set<string>();
  const datasets = new Set<string>();
  const metrics = new Set<string>();
  const limitations: string[] = [];
  let profilesInspected = 0;

  const { docs, analyses } = await loadAuthorizedDocs(req.userId, docIds);
  const byDoc = new Map(analyses.map((a) => [a.documentId, a]));

  for (const d of docs.slice(0, 5)) {
    checkAborted(signal);
    const mlProfile = await getSavedMlProfile(req.userId, d.id).catch(() => null);
    if (mlProfile) {
      profilesInspected++;
      for (const a of mlProfile.architectures ?? []) architectures.add(a.architectureId.replace(/_/g, ' ').toUpperCase());
      for (const ds of mlProfile.datasets ?? []) datasets.add(ds.name);
      for (const m of mlProfile.metrics ?? []) metrics.add(`${m.metricLabel}: ${m.rawValue ?? 'reported'}`);
      refs.push({
        documentId: d.id,
        sourceType: 'analysis',
        title: d.title,
        pageNumber: 1,
        sectionName: 'ML/DL Profile',
        excerpt: `Architectures: ${(mlProfile.architectures ?? []).map((x) => x.architectureId).join(', ') || 'None'} | Datasets: ${(mlProfile.datasets ?? []).map((x) => x.name).join(', ') || 'None'}`.slice(0, 320),
        url: null,
        doi: null,
        verified: true,
      });
    } else {
      const a = byDoc.get(d.id);
      if (a) {
        for (const alg of a.algorithms ?? []) architectures.add(alg);
        for (const ds of a.datasets ?? []) datasets.add(ds);
        refs.push({
          documentId: d.id,
          sourceType: 'analysis',
          title: d.title,
          pageNumber: 1,
          sectionName: 'Methodology & Algorithms',
          excerpt: (a.methodology || a.results || d.abstract || '').slice(0, 300),
          url: null,
          doi: null,
          verified: true,
        });
      }
    }
  }

  const comparisons = await listMlComparisons(req.userId).catch(() => []);
  const comparabilityNote =
    datasets.size > 1
      ? 'Cross-model comparison should only be treated as conclusive when papers share the same dataset, split, and evaluation metric.'
      : datasets.size === 1
        ? `Single shared dataset identified (${[...datasets][0]}); verify preprocessing and train/test splits before ranking models.`
        : 'Dataset details not reported across selected papers — direct metric ranking is blocked to avoid misleading comparisons.';

  if (profilesInspected === 0 && docIds.length > 0) {
    limitations.push('Full Stage 4 ML/DL profiles have not yet been generated for these papers; extracted baseline algorithms/datasets from paper analyses.');
  }

  const output = MlOutSchema.parse({
    profilesInspected,
    architectures: [...architectures].slice(0, 12),
    datasets: [...datasets].slice(0, 12),
    metrics: [...metrics].slice(0, 12),
    comparabilityNote,
    comparisonsCount: comparisons.length,
  });

  return {
    output,
    summary: `Analyzed ${docs.length} paper(s) (${profilesInspected} saved ML/DL profiles): ${architectures.size} architecture(s)/algorithm(s), ${datasets.size} dataset(s), ${metrics.size} reported metric(s).`,
    refs,
    confidence: profilesInspected > 0 ? 0.85 : architectures.size > 0 ? 0.68 : 0.4,
    basis: profilesInspected > 0 ? 'Saved ML/DL Intelligence profiles' : 'Extracted algorithm/dataset metadata',
    limitations,
    mode: 'deterministic_grounded' as const,
    reusedServices: reused,
    tokensEst: estimateTokens(JSON.stringify(output)),
  };
}

// =============================================================================
// 6. CITATION & REFERENCE AGENT
// =============================================================================
async function runCitationReference(req: AgentRequest, signal: AbortSignal) {
  const style = req.inputContext.citationStyle;
  const reused: string[] = ['CitationEngineService', 'listReferences'];
  const refs: AgentEvidenceRef[] = [];
  const limitations: string[] = [];

  let libraryRefs: AcademicReference[] = await listReferences(req.userId).catch(() => []);
  const authorizedSet = new Set(req.inputContext.authorizedDocumentIds);

  // Extract missing references directly from authorized documents (never fabricating fields)
  if (req.inputContext.authorizedDocumentIds.length > 0) {
    reused.push('extractReferenceFromDocument');
    const existingDocIds = new Set(libraryRefs.map((r) => r.documentId).filter(Boolean));
    for (const docId of req.inputContext.authorizedDocumentIds) {
      checkAborted(signal);
      if (!existingDocIds.has(docId)) {
        const extracted = await extractReferenceFromDocument(req.userId, docId).catch(() => null);
        if (extracted) libraryRefs = [extracted, ...libraryRefs];
      }
    }
  }

  const scopedRefs =
    authorizedSet.size > 0
      ? libraryRefs.filter((r) => r.documentId != null && authorizedSet.has(r.documentId))
      : libraryRefs.slice(0, 15);

  const annotated = CitationEngineService.annotateDuplicatesAndCompleteness(scopedRefs);
  const formatted = annotated.map((r, idx) => CitationEngineService.formatReference(r, style, idx + 1));
  const incomplete = annotated.filter((r) => (r.incompleteFields ?? []).length > 0);
  const duplicates = annotated.filter((r) => Boolean(r.duplicateOfId));

  for (const r of annotated) {
    refs.push({
      documentId: r.documentId,
      sourceType: 'reference',
      title: r.title,
      pageNumber: null,
      sectionName: style.toUpperCase(),
      excerpt: CitationEngineService.formatReference(r, style),
      url: r.url || null,
      doi: r.doi || null,
      verified: (r.incompleteFields ?? []).length === 0,
    });
  }

  if (incomplete.length > 0) {
    limitations.push(`${incomplete.length} reference(s) have incomplete metadata (missing authors, year, journal, or DOI); missing values were preserved as unreported and never invented.`);
  }

  const output = CitationOutSchema.parse({
    style,
    formattedReferences: formatted,
    incompleteCount: incomplete.length,
    duplicateCount: duplicates.length,
    metadataIssues: incomplete.map((r) => ({
      title: r.title,
      missingFields: r.incompleteFields ?? [],
    })),
  });

  return {
    output,
    summary: `Formatted ${formatted.length} reference(s) in ${style.toUpperCase()} style (${incomplete.length} with incomplete metadata, ${duplicates.length} duplicate(s) flagged).`,
    refs,
    confidence: annotated.length > 0 ? 0.94 : 0.4,
    basis: 'Deterministic CitationEngineService formatter with completeness & duplicate checks',
    limitations,
    mode: 'deterministic_grounded' as const,
    reusedServices: reused,
    tokensEst: estimateTokens(formatted.join('\n')),
  };
}

// =============================================================================
// 7. RESEARCH GAP DISCOVERY AGENT
// =============================================================================
async function runResearchGapDiscovery(req: AgentRequest, signal: AbortSignal) {
  const docIds = req.inputContext.authorizedDocumentIds;
  const reused: string[] = ['researchGaps', 'analysisResults'];
  const refs: AgentEvidenceRef[] = [];
  const evidenceSupportedGaps: string[] = [];
  const authorReportedLimitations: string[] = [];
  const hypothesesForExploration: string[] = [];
  const limitations: string[] = [];

  checkAborted(signal);

  const [existingGaps, { analyses }] = await Promise.all([
    db
      .select()
      .from(researchGaps)
      .where(eq(researchGaps.userId, req.userId))
      .orderBy(desc(researchGaps.createdAt))
      .limit(20),
    loadAuthorizedDocs(req.userId, docIds),
  ]);

  const relevantGaps =
    docIds.length > 0
      ? existingGaps.filter((g) => (g.sourceDocumentIds ?? []).some((id) => docIds.includes(id)))
      : existingGaps;

  for (const g of relevantGaps) {
    if (g.category === 'author_reported') authorReportedLimitations.push(g.title);
    else if (g.category === 'evidence_supported') evidenceSupportedGaps.push(g.title);
    else hypothesesForExploration.push(`${g.title} (hypothesis — verify empirically)`);
    refs.push({
      documentId: g.sourceDocumentIds?.[0] ?? null,
      sourceType: 'analysis',
      title: g.title,
      pageNumber: null,
      sectionName: g.category,
      excerpt: g.description.slice(0, 280),
      url: null,
      doi: null,
      verified: g.category !== 'ai_hypothesis',
    });
  }

  for (const a of analyses) {
    for (const lim of a.limitations ?? []) {
      if (!authorReportedLimitations.includes(lim)) authorReportedLimitations.push(lim);
    }
    for (const fut of a.futureDirections ?? []) {
      if (!evidenceSupportedGaps.includes(fut)) evidenceSupportedGaps.push(fut);
    }
    refs.push({
      documentId: a.documentId,
      sourceType: 'analysis',
      title: a.title,
      pageNumber: null,
      sectionName: 'Limitations & Future Work',
      excerpt: [...(a.limitations ?? []).slice(0, 2), ...(a.futureDirections ?? []).slice(0, 2)].join(' | ').slice(0, 300) || a.title,
      url: null,
      doi: null,
      verified: true,
    });
  }

  if (evidenceSupportedGaps.length === 0 && authorReportedLimitations.length === 0) {
    limitations.push('No stored research gaps or extracted limitations found yet; analyze papers first to ground gap discovery.');
  }

  const totalGapsFound = evidenceSupportedGaps.length + authorReportedLimitations.length + hypothesesForExploration.length;
  const output = GapOutSchema.parse({
    evidenceSupportedGaps: evidenceSupportedGaps.slice(0, 10),
    authorReportedLimitations: authorReportedLimitations.slice(0, 10),
    hypothesesForExploration: hypothesesForExploration.slice(0, 10),
    totalGapsFound,
  });

  return {
    output,
    summary: `Catalogued ${totalGapsFound} gap/limitation item(s): ${authorReportedLimitations.length} author-reported, ${evidenceSupportedGaps.length} evidence-supported/future direction, ${hypothesesForExploration.length} speculative hypothesis.`,
    refs,
    confidence: totalGapsFound > 0 ? 0.82 : 0.35,
    basis: 'Strictly separates author-reported limitations & evidence-supported directions from hypotheses',
    limitations,
    mode: 'deterministic_grounded' as const,
    reusedServices: reused,
    tokensEst: estimateTokens(JSON.stringify(output)),
  };
}

// =============================================================================
// 8. LEARNING & TUTOR AGENT
// =============================================================================
async function runLearningTutor(req: AgentRequest, signal: AbortSignal) {
  const { knowledgeLevel, language, scriptMode, domain, authorizedDocumentIds } = req.inputContext;
  const reused: string[] = ['AdaptiveLearningEngine', 'UniversalLanguageService'];
  const refs: AgentEvidenceRef[] = [];
  const limitations: string[] = [];

  const resolvedScript = UniversalLanguageService.resolveOutputScript(language, scriptMode);
  const safetyNotice = AdaptiveLearningEngine.getHealthSafetyNotice(domain);

  let snippetContext = '';
  if (authorizedDocumentIds.length > 0) {
    reused.push('hybridRetrieve');
    const rag = await hybridRetrieve({
      userId: req.userId,
      documentIds: authorizedDocumentIds,
      query: req.prompt,
      topK: 4,
      forceLexicalOnly: !useAi(req),
    }).catch(() => null);
    if (rag && rag.chunks.length > 0) {
      snippetContext = rag.chunks.map((c) => `[DOC ${c.documentId}, p.${c.pageNumber}] ${c.content.slice(0, 500)}`).join('\n\n');
      for (const c of rag.chunks) {
        refs.push({
          documentId: c.documentId,
          sourceType: 'library_paper',
          title: c.title,
          pageNumber: c.pageNumber,
          sectionName: c.sectionName ?? null,
          excerpt: c.content.slice(0, 260),
          url: null,
          doi: null,
          verified: true,
        });
      }
    }
  }

  let explanation = '';
  let keyConcepts: string[] = extractKeywords(req.prompt, 5);
  let knowledgeCheck: string[] = [];
  let mode: 'ai_grounded' | 'deterministic_grounded' | 'hybrid' = 'deterministic_grounded';

  if (useAi(req)) {
    checkAborted(signal);
    try {
      const rubric = AdaptiveLearningEngine.buildLevelRubric(knowledgeLevel);
      const aiRes = await callJsonInteraction<{
        explanation: string;
        keyConcepts: string[];
        knowledgeCheck: string[];
      }>({
        task: 'normal_explanation',
        thinkingLevel: 'low',
        systemInstruction:
          `You are the Learning & Tutor Agent inside NAROKA MIND.\n${rubric}\n` +
          `Respond in language code "${language}" using script mode "${resolvedScript.resolvedScript}". ` +
          `Keep technical terms accurate. Never invent citations or metrics.` +
          (safetyNotice ? `\n${safetyNotice}` : ''),
        prompt: `USER REQUEST: ${req.prompt}\n\nGROUNDED EVIDENCE:\n${snippetContext || '(No paper excerpts attached.)'}`,
        schema: {
          type: 'object',
          properties: {
            explanation: { type: 'string' },
            keyConcepts: { type: 'array', items: { type: 'string' } },
            knowledgeCheck: { type: 'array', items: { type: 'string' } },
          },
          required: ['explanation', 'keyConcepts', 'knowledgeCheck'],
        },
        signal,
      });
      explanation = aiRes.explanation;
      keyConcepts = aiRes.keyConcepts.slice(0, 6);
      knowledgeCheck = aiRes.knowledgeCheck.slice(0, 4);
      mode = 'ai_grounded';
    } catch {
      limitations.push('AI tutoring unavailable; returned structured study guide grounded in retrieved keywords.');
    }
  }

  if (!explanation) {
    explanation =
      `[${knowledgeLevel.toUpperCase()} · ${language.toUpperCase()} / ${resolvedScript.resolvedScript}] ` +
      `Structured explanation scaffold for: "${req.prompt.slice(0, 140)}". ` +
      (refs.length > 0
        ? `Anchored in ${refs.length} passage(s): ${refs[0].excerpt.slice(0, 220)}`
        : `Focus on core terms (${keyConcepts.join(', ') || 'topic fundamentals'}) and attach papers for excerpt-grounded examples.`);
    knowledgeCheck = [
      `In your own words, how would you define ${keyConcepts[0] ?? 'the core concept'} at a ${knowledgeLevel} level?`,
      `What evidence or experiment would validate or falsify the main claim discussed here?`,
    ];
  }

  const output = LearningOutSchema.parse({
    knowledgeLevel,
    language,
    scriptMode: resolvedScript.resolvedScript,
    explanation,
    keyConcepts,
    knowledgeCheck,
    healthSafetyNotice: safetyNotice,
  });

  return {
    output,
    summary: `Prepared ${knowledgeLevel}-level explanation in ${language.toUpperCase()} (${resolvedScript.resolvedScript}) with ${knowledgeCheck.length} knowledge check(s).`,
    refs,
    confidence: refs.length > 0 ? 0.85 : 0.65,
    basis: `Adaptive level rubric (${knowledgeLevel}) + language/script resolution`,
    limitations,
    mode,
    reusedServices: reused,
    tokensEst: estimateTokens(explanation),
  };
}

// =============================================================================
// 9. DOMAIN SPECIALIST AGENT
// =============================================================================
async function runDomainSpecialist(req: AgentRequest, signal: AbortSignal) {
  const { docs, analyses } = await loadAuthorizedDocs(req.userId, req.inputContext.authorizedDocumentIds);
  const reused: string[] = ['DomainClassificationService', 'DISCIPLINE_MAP', 'getSavedDomainAnalysis', 'AdaptiveLearningEngine'];
  const refs: AgentEvidenceRef[] = [];
  const limitations: string[] = [];

  const sampleText = [
    req.prompt,
    ...docs.map((d) => `${d.title} ${d.abstract}`),
    ...analyses.map((a) => `${a.methodology} ${a.results}`),
  ].join('\n');

  const cls = DomainClassificationService.classifyDeterministic({
    documentId: docs[0]?.id ?? 0,
    title: docs[0]?.title ?? req.prompt.slice(0, 100),
    abstract: docs[0]?.abstract ?? '',
    textSample: sampleText,
  });

  const resolvedDomainId: DisciplineId =
    req.inputContext.domain && req.inputContext.domain !== 'interdisciplinary' && DISCIPLINE_MAP.has(req.inputContext.domain as DisciplineId)
      ? (req.inputContext.domain as DisciplineId)
      : cls.primaryDomain;

  const def = DISCIPLINE_MAP.get(resolvedDomainId) ?? DISCIPLINE_MAP.get('interdisciplinary')!;
  const safetyNotice = AdaptiveLearningEngine.getHealthSafetyNotice(resolvedDomainId);

  const terminologyNotes: string[] = [];
  for (const d of docs.slice(0, 3)) {
    checkAborted(signal);
    const saved = await getSavedDomainAnalysis(req.userId, d.id).catch(() => null);
    if (saved) {
      terminologyNotes.push(`${d.title}: domain template applied (${saved.domainId ?? def.name}).`);
      refs.push({
        documentId: d.id,
        sourceType: 'analysis',
        title: d.title,
        pageNumber: null,
        sectionName: def.name,
        excerpt: `Classified as ${def.name} (${Math.round(cls.confidence * 100)}% deterministic confidence).`,
        url: null,
        doi: null,
        verified: true,
      });
    }
  }

  const validationRules: string[] = [
    `Apply ${def.name} terminology and reporting standards.`,
    'Separate empirical findings from author interpretation and hypotheses.',
  ];
  if (def.isHealthSensitive) {
    validationRules.push('Require clinical/educational disclaimer — never present outputs as medical advice or dosing instructions.');
    validationRules.push('Verify sample size, cohort criteria, p-values, and trial registration where reported.');
  } else if (def.familyId === 'computing_ai' || resolvedDomainId === 'computer_science' || resolvedDomainId === 'artificial_intelligence') {
    validationRules.push('Require identical datasets, splits, and evaluation metrics before comparing model performance.');
  }

  if (cls.uncertaintyNote) limitations.push(cls.uncertaintyNote);

  const output = DomainOutSchema.parse({
    primaryDomain: resolvedDomainId,
    primaryDomainName: def.name,
    secondaryDomains: cls.secondaryDomains,
    confidence: cls.confidence,
    validationRules,
    terminologyNotes,
    healthSafetyNotice: safetyNotice,
  });

  return {
    output,
    summary: `Framed task under ${def.name} (confidence ${Math.round(cls.confidence * 100)}%) with ${validationRules.length} domain validation rule(s).`,
    refs,
    confidence: cls.confidence,
    basis: 'DomainClassificationService deterministic taxonomy rules',
    limitations,
    mode: 'deterministic_grounded' as const,
    reusedServices: reused,
    tokensEst: estimateTokens(JSON.stringify(output)),
  };
}

// =============================================================================
// UNIFIED DISPATCHER WITH STRICT REQUEST & RESPONSE VALIDATION
// =============================================================================

type AgentHandlerResult = {
  output: Record<string, unknown>;
  summary: string;
  refs: AgentEvidenceRef[];
  confidence: number;
  basis: string;
  limitations: string[];
  mode: 'ai_grounded' | 'deterministic_grounded' | 'hybrid';
  reusedServices: string[];
  tokensEst: number;
};

const AGENT_HANDLERS: Record<AgentId, (req: AgentRequest, signal: AbortSignal) => Promise<AgentHandlerResult>> = {
  research_discovery: runResearchDiscovery,
  literature_review: runLiteratureReview,
  evidence_verification: runEvidenceVerificationAgent,
  scientific_writing: runScientificWriting,
  ml_dl_research: runMlDlResearch,
  citation_reference: runCitationReference,
  research_gap_discovery: runResearchGapDiscovery,
  learning_tutor: runLearningTutor,
  domain_specialist: runDomainSpecialist,
};

export async function invokeSpecializedAgent(
  rawRequest: AgentRequest,
  signal: AbortSignal,
  attempt = 1
): Promise<AgentResponse> {
  const startedAt = new Date();
  const req = AgentRequestSchema.parse(rawRequest);
  const handler = AGENT_HANDLERS[req.agentId];
  const res = await withAgentTimeout(handler(req, signal), req.executionLimits.timeoutMs, signal);
  const completedAt = new Date();

  // Strictly validate standardized response envelope before handing off downstream
  return AgentResponseSchema.parse({
    taskId: req.taskId,
    stepId: req.stepId,
    agentId: req.agentId,
    status: 'completed',
    structuredOutput: res.output,
    summary: res.summary.slice(0, 4_000),
    evidenceReferences: res.refs.slice(0, 20),
    confidence: {
      score: Math.max(0, Math.min(1, res.confidence)),
      basis: res.basis.slice(0, 300),
    },
    errors: [],
    limitations: res.limitations.slice(0, 10),
    executionMeta: {
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
      estimatedTokens: Math.min(res.tokensEst, req.executionLimits.maxTokens),
      mode: res.mode,
      reusedServices: res.reusedServices,
      attempts: attempt,
    },
  });
}
