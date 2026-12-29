import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRow } from '../dbCompat.ts';
import {
  activityLogs,
  analysisResults,
  documents,
  evidenceVerificationClaims,
  evidenceVerificationRuns,
  type ClaimCategory,
  type EpistemicType,
  type EvidenceQualityAssessment,
  type VerificationClaimMeta,
  type VerificationContradiction,
  type VerificationDomain,
  type VerificationEvidenceRef,
  type VerificationRetrievalStats,
  type VerificationStatus,
} from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import {
  detectResearchDomain,
  getDomainProfile,
  isValidDomain,
} from './domains.ts';
import {
  assessEvidenceQuality,
  inferEpistemicType,
  strengthTierToSortWeightBps,
} from './quality.ts';
import {
  detectNumericDiscrepancies,
  loadDocumentEvidenceIndex,
  retrieveEvidenceForClaims,
  verifySupportingQuote,
  type RetrievedEvidencePassage,
} from './retriever.ts';

const CLAIM_CATEGORIES: ClaimCategory[] = [
  'finding',
  'metric',
  'statistical',
  'methodology',
  'dataset',
  'limitation',
  'comparison',
  'mechanism',
  'clinical_outcome',
  'objective',
  'conclusion',
  'future_recommendation',
];

const EPISTEMIC_TYPES: EpistemicType[] = [
  'demonstrated_finding',
  'hypothesis',
  'author_opinion',
  'methodological_statement',
  'limitation_report',
  'future_recommendation',
];

const VERIFICATION_STATUSES: VerificationStatus[] = [
  'directly_supported',
  'partially_supported',
  'not_supported',
  'conflicting_evidence',
  'insufficient_evidence',
];

const ExtractedClaimSchema = z.object({
  claimStatement: z.string().min(12).max(500),
  claimCategory: z.enum([
    'finding',
    'metric',
    'statistical',
    'methodology',
    'dataset',
    'limitation',
    'comparison',
    'mechanism',
    'clinical_outcome',
    'objective',
    'conclusion',
    'future_recommendation',
  ]),
  epistemicType: z
    .enum([
      'demonstrated_finding',
      'hypothesis',
      'author_opinion',
      'methodological_statement',
      'limitation_report',
      'future_recommendation',
    ])
    .optional(),
  sourceSection: z.string().min(2).max(80),
});

const ExtractionResponseSchema = z.object({
  claims: z.array(ExtractedClaimSchema).max(16),
});

const ClassificationItemSchema = z.object({
  claimId: z.string().min(1),
  status: z.enum([
    'directly_supported',
    'partially_supported',
    'not_supported',
    'conflicting_evidence',
    'insufficient_evidence',
  ]),
  reasoning: z.string().min(5).max(800),
  evidenceLimitations: z.string().max(600).default(''),
  supportingQuotes: z
    .array(
      z.object({
        pageNumber: z.number().int().positive(),
        quote: z.string().min(8).max(700),
        stance: z.enum(['supporting', 'contradicting', 'qualifying', 'context']).optional(),
      })
    )
    .max(4)
    .default([]),
});

const ClassificationResponseSchema = z.object({
  verdicts: z.array(ClassificationItemSchema),
  summary: z.string().max(700).default(''),
});

const ContradictionItemSchema = z.object({
  comparisonType: z.enum([
    'abstract_vs_results',
    'results_vs_conclusion',
    'cross_section',
    'table_vs_narrative',
    'summary_vs_source',
  ]),
  classification: z.enum(['true_contradiction', 'context_difference']),
  severity: z.enum(['high', 'medium', 'low']),
  disagreementAxis: z
    .enum(['outcome', 'conclusion', 'dataset', 'methodology', 'population', 'metric', 'condition'])
    .optional(),
  description: z.string().min(10).max(500),
  statementA: z.string().min(5).max(380),
  sectionA: z.string().min(2).max(80),
  pageA: z.number().int().positive().nullable().optional(),
  statementB: z.string().min(5).max(380),
  sectionB: z.string().min(2).max(80),
  pageB: z.number().int().positive().nullable().optional(),
  contextExplanation: z.string().min(5).max(500),
});

const ContradictionResponseSchema = z.object({
  items: z.array(ContradictionItemSchema).max(10).default([]),
});

export interface ExtractedClaim {
  claimId: string;
  claimStatement: string;
  researchDomain: VerificationDomain;
  claimCategory: ClaimCategory;
  epistemicType: EpistemicType;
  sourceSection: string;
}

export interface VerifiedClaimResult {
  claimId: string;
  claimStatement: string;
  researchDomain: VerificationDomain;
  claimCategory: ClaimCategory;
  epistemicType: EpistemicType;
  sourceSection: string;
  status: VerificationStatus;
  reasoning: string;
  evidenceLimitations: string;
  primaryPageNumber: number | null;
  primarySection: string | null;
  evidenceRefs: VerificationEvidenceRef[];
  numericMismatches: string[];
  quoteVerifiedCount: number;
  downgradedReason: string | null;
  hasConflict: boolean;
  confidenceBps: number;
  qualityAssessment: EvidenceQualityAssessment;
}

export interface GuardrailInput {
  claim: ExtractedClaim;
  rawStatus: VerificationStatus;
  rawReasoning: string;
  rawLimitations: string;
  rawQuotes: Array<{
    pageNumber: number;
    quote: string;
    stance?: 'supporting' | 'contradicting' | 'qualifying' | 'context';
  }>;
  retrieved: RetrievedEvidencePassage[];
  pageTextMap: Map<number, string>;
  ocrCaution: boolean;
}

const GENERIC_SENTENCE_RE =
  /^(this paper|in this study|we present|the authors|not explicitly reported|overview of|as shown above|furthermore|in conclusion)\b/i;

/**
 * Deterministic fallback claim extractor used only if structured LLM extraction fails.
 * Pulls specific factual sentences containing metrics, methods, findings, limitations, or future directions.
 */
export function extractClaimsFallback(
  analysis: {
    abstract: string;
    researchProblem: string;
    methodology: string;
    experimentalSetup: string;
    results: string;
    limitations: string[];
    objectives: string[];
    futureDirections?: string[];
  },
  domain: VerificationDomain
): ExtractedClaim[] {
  const candidates: Array<{ text: string; section: string; category: ClaimCategory }> = [];

  const pushSentences = (block: string, section: string, defaultCat: ClaimCategory) => {
    const sentences = block
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 35 && s.length <= 360 && !GENERIC_SENTENCE_RE.test(s));

    for (const s of sentences.slice(0, 3)) {
      const cat: ClaimCategory = /\b(\d+%|\bp\s*[<=>]|ci\b|±|f1|accuracy|auc|hazard|odds)\b/i.test(s)
        ? 'statistical'
        : /\b(outperform|compar|baseline|higher than|lower than|versus|vs\.)\b/i.test(s)
          ? 'comparison'
          : defaultCat;
      candidates.push({ text: s, section, category: cat });
    }
  };

  pushSentences(analysis.results, 'Results & Findings', 'finding');
  pushSentences(analysis.methodology, 'Methodology', 'methodology');
  pushSentences(analysis.experimentalSetup, 'Experimental Setup', 'dataset');
  pushSentences(analysis.abstract, 'Abstract', 'conclusion');
  for (const lim of (analysis.limitations ?? []).slice(0, 2)) {
    if (lim.trim().length >= 25) {
      candidates.push({ text: lim.trim(), section: 'Limitations', category: 'limitation' });
    }
  }
  for (const fd of (analysis.futureDirections ?? []).slice(0, 1)) {
    if (fd.trim().length >= 25) {
      candidates.push({
        text: fd.trim(),
        section: 'Future Work',
        category: 'future_recommendation',
      });
    }
  }

  return candidates.slice(0, 12).map((c, idx) => ({
    claimId: `CLM-${String(idx + 1).padStart(3, '0')}`,
    claimStatement: c.text,
    researchDomain: domain,
    claimCategory: c.category,
    epistemicType: inferEpistemicType(c.text, c.category),
    sourceSection: c.section,
  }));
}

/**
 * Pure deterministic safety & grounding guardrail applied to every LLM verdict.
 * Guarantees:
 * 1. Fabricated quotes or non-existent pages are rejected (never stored as verified).
 * 2. "directly_supported" with zero verified quotes is downgraded to "insufficient_evidence".
 * 3. "directly_supported" with unmatched claim numbers/stats is downgraded to "partially_supported".
 * 4. Missing evidence NEVER silently flips to "not_supported" or "conflicting_evidence".
 * 5. Structured scientific quality rubric distinguishes evidence strength from statistical significance.
 */
export function applyDeterministicGuardrails(input: GuardrailInput): {
  result: VerifiedClaimResult;
  verifiedQuotes: number;
  rejectedQuotes: number;
  validPageRefs: number;
  totalPageRefs: number;
} {
  const { claim, retrieved, pageTextMap, ocrCaution } = input;
  const refs: VerificationEvidenceRef[] = [];
  let verifiedQuotes = 0;
  let rejectedQuotes = 0;
  let validPageRefs = 0;
  let totalPageRefs = 0;

  const findPassageForPage = (pageNum: number): RetrievedEvidencePassage | undefined => {
    return (
      retrieved.find((p) => p.pageNumber === pageNum) ??
      retrieved.find((p) => Math.abs(p.pageNumber - pageNum) <= 1) ??
      retrieved[0]
    );
  };

  for (const q of input.rawQuotes) {
    totalPageRefs += 1;
    const check = verifySupportingQuote(q.quote, q.pageNumber, pageTextMap);
    const resolvedPage = check.matchedPageNumber ?? q.pageNumber;
    const pageExists = pageTextMap.has(resolvedPage);
    if (pageExists) validPageRefs += 1;

    if (check.verified && pageExists) {
      verifiedQuotes += 1;
      const passage = findPassageForPage(resolvedPage);
      refs.push({
        pageNumber: resolvedPage,
        paperSection: passage?.paperSection ?? 'Document Body',
        quote: q.quote.trim(),
        surroundingContext:
          passage?.surroundingContext ??
          pageTextMap.get(resolvedPage)?.slice(0, 1200) ??
          q.quote.trim(),
        chunkIndex: passage?.chunkIndex ?? null,
        retrievalScore: passage?.retrievalScore ?? 0,
        semanticScore: passage?.semanticScore ?? 0,
        lexicalScore: passage?.lexicalScore ?? 0,
        quoteVerified: true,
        quoteMatchType: check.matchType,
        quoteOverlap: check.overlap,
        hasTableCue: passage?.hasTableCue ?? /\btable\s+\d+\b/i.test(q.quote),
        hasStatisticalCue:
          passage?.hasStatisticalCue ??
          /(?:\bp\s*[<=>]|%|\bci\b|±|\bn\s*=)/i.test(q.quote),
        ocrUncertain: ocrCaution,
        documentId: passage?.documentId,
        documentTitle: passage?.documentTitle,
        authors: passage?.authors,
        publicationYear: passage?.publicationYear,
        stance:
          q.stance ??
          (passage?.stanceHint === 'counter_cue' ? 'qualifying' : 'supporting'),
        rerankMethod: passage?.rerankMethod,
      });
    } else {
      rejectedQuotes += 1;
    }
  }

  // If no valid quotes returned, preserve top retrieved passage strictly as unverified inspection context
  if (refs.length === 0 && retrieved.length > 0) {
    const top = retrieved[0];
    totalPageRefs += 1;
    if (pageTextMap.has(top.pageNumber)) validPageRefs += 1;
    refs.push({
      pageNumber: top.pageNumber,
      paperSection: top.paperSection,
      quote: top.content.slice(0, input.rawStatus === 'insufficient_evidence' ? 320 : 420).trim(),
      surroundingContext: top.surroundingContext,
      chunkIndex: top.chunkIndex,
      retrievalScore: top.retrievalScore,
      semanticScore: top.semanticScore,
      lexicalScore: top.lexicalScore,
      quoteVerified: false,
      quoteMatchType: 'unverified',
      quoteOverlap: top.lexicalScore,
      hasTableCue: top.hasTableCue,
      hasStatisticalCue: top.hasStatisticalCue,
      ocrUncertain: ocrCaution,
      documentId: top.documentId,
      documentTitle: top.documentTitle,
      authors: top.authors,
      publicationYear: top.publicationYear,
      stance: 'context',
      rerankMethod: top.rerankMethod,
    });
  }

  // Numeric/statistical discrepancy check against verified quotes (or top retrieved passages)
  const evidenceTexts =
    verifiedQuotes > 0
      ? refs.filter((r) => r.quoteVerified).map((r) => `${r.quote} ${r.surroundingContext}`)
      : retrieved.slice(0, 2).map((p) => p.content);
  const numericMismatches = detectNumericDiscrepancies(claim.claimStatement, evidenceTexts);

  let status: VerificationStatus = input.rawStatus;
  let downgradedReason: string | null = null;
  let limitations = input.rawLimitations.trim();

  // Guardrail 1: Never label directly_supported without at least one verified quote from the source paper
  if (status === 'directly_supported' && verifiedQuotes === 0) {
    status = 'insufficient_evidence';
    downgradedReason =
      'Automatically downgraded from Directly Supported because no exact supporting quote matched the source paper text.';
  }

  // Guardrail 2: Absence of retrieved evidence must stay insufficient_evidence (never not_supported / conflicting)
  if (
    (status === 'partially_supported' ||
      status === 'not_supported' ||
      status === 'conflicting_evidence') &&
    retrieved.length === 0 &&
    verifiedQuotes === 0
  ) {
    status = 'insufficient_evidence';
    downgradedReason =
      'Reclassified to Insufficient Evidence because no relevant source passages were retrieved. Absence of evidence does not prove a claim false.';
  }

  // Guardrail 3: If both supporting and contradicting verified quotes exist, classify as conflicting_evidence
  const hasSupportingQuote = refs.some((r) => r.quoteVerified && r.stance === 'supporting');
  const hasContradictingQuote = refs.some((r) => r.quoteVerified && r.stance === 'contradicting');
  if (hasSupportingQuote && hasContradictingQuote && status !== 'conflicting_evidence') {
    status = 'conflicting_evidence';
    downgradedReason =
      'Classified as Conflicting Evidence because verified passages include both supporting and contradicting statements.';
  }

  // Guardrail 4: If claim asserts specific numbers/metrics absent from cited evidence, downgrade directly_supported -> partially_supported
  if (status === 'directly_supported' && numericMismatches.length > 0) {
    status = 'partially_supported';
    downgradedReason = `Numeric value(s) [${numericMismatches.join(', ')}] in the claim were not matched verbatim in the retrieved evidence passage(s).`;
  }

  if (ocrCaution) {
    const ocrNote =
      'Extracted via OCR/hybrid fallback — verify digits, units, symbols, and table cells directly against the original PDF.';
    limitations = limitations ? `${limitations} ${ocrNote}` : ocrNote;
  }

  if (rejectedQuotes > 0) {
    const rejNote = `${rejectedQuotes} proposed quote(s) failed verbatim source-page verification and were excluded.`;
    limitations = limitations ? `${limitations} ${rejNote}` : rejNote;
  }

  const finalLimitations =
    limitations ||
    (status === 'insufficient_evidence'
      ? 'Missing evidence in the retrieved passages does not prove the claim is false; it may reside in an unread figure, appendix, or external reference.'
      : '');

  const epistemicType = inferEpistemicType(
    claim.claimStatement,
    claim.claimCategory,
    claim.epistemicType
  );
  const hasConflict = status === 'conflicting_evidence' || hasContradictingQuote;
  const qualityAssessment = assessEvidenceQuality({
    claimStatement: claim.claimStatement,
    claimCategory: claim.claimCategory,
    epistemicType,
    status,
    evidenceRefs: refs,
    numericMismatches,
    quoteVerifiedCount: verifiedQuotes,
    hasConflict,
    ocrCaution,
    limitationsText: finalLimitations,
  });

  const primaryRef = refs.find((r) => r.quoteVerified) ?? refs[0] ?? null;

  return {
    result: {
      claimId: claim.claimId,
      claimStatement: claim.claimStatement,
      researchDomain: claim.researchDomain,
      claimCategory: claim.claimCategory,
      epistemicType,
      sourceSection: claim.sourceSection,
      status,
      reasoning: input.rawReasoning.trim(),
      evidenceLimitations: finalLimitations,
      primaryPageNumber: primaryRef?.pageNumber ?? null,
      primarySection: primaryRef?.paperSection ?? null,
      evidenceRefs: refs,
      numericMismatches,
      quoteVerifiedCount: verifiedQuotes,
      downgradedReason,
      hasConflict,
      confidenceBps: strengthTierToSortWeightBps(qualityAssessment.strengthTier, verifiedQuotes),
      qualityAssessment,
    },
    verifiedQuotes,
    rejectedQuotes,
    validPageRefs,
    totalPageRefs,
  };
}

async function extractClaimsFromAnalysis(
  analysis: {
    title: string;
    abstract: string;
    researchProblem: string;
    objectives: string[];
    methodology: string;
    datasets: string[];
    algorithms: string[];
    experimentalSetup: string;
    results: string;
    limitations: string[];
    futureDirections: string[];
  },
  domain: VerificationDomain
): Promise<ExtractedClaim[]> {
  const profile = getDomainProfile(domain);

  const analysisPayload = [
    `TITLE: ${analysis.title}`,
    `ABSTRACT: ${analysis.abstract}`,
    `RESEARCH PROBLEM: ${analysis.researchProblem}`,
    `OBJECTIVES: ${(analysis.objectives ?? []).join(' | ')}`,
    `METHODOLOGY: ${analysis.methodology}`,
    `ALGORITHMS/METHODS: ${(analysis.algorithms ?? []).join(', ')}`,
    `DATASETS/SAMPLES: ${(analysis.datasets ?? []).join(', ')}`,
    `EXPERIMENTAL SETUP: ${analysis.experimentalSetup}`,
    `RESULTS & FINDINGS: ${analysis.results}`,
    `LIMITATIONS: ${(analysis.limitations ?? []).join(' | ')}`,
    `FUTURE DIRECTIONS: ${(analysis.futureDirections ?? []).join(' | ')}`,
  ].join('\n\n');

  try {
    const raw = await callJsonInteraction<unknown>({
      task: 'research_analysis',
      thinkingLevel: 'low',
      systemInstruction: `You are the Scientific Claim Extraction Engine for NAROKA MIND.
Domain: ${profile.label} (${profile.description}).
Extract 6 to 12 specific, verifiable, scientifically meaningful claims from the analysis below.
Prioritize: ${profile.claimFocus.join(', ')}.
Include key claims across: hypotheses, experimental findings, statistical observations, methodological claims, limitations, conclusions, and future research recommendations.
Rules:
- Each claim MUST be concrete and traceable (metrics, sample sizes, comparisons, causal outcomes, methodologies, datasets, limitations, conclusions, or recommendations).
- Distinguish epistemicType carefully:
  * "demonstrated_finding": experimentally or empirically demonstrated result
  * "hypothesis": proposed hypothesis, tentative interpretation, or unproven mechanism
  * "author_opinion": subjective judgment, evaluative praise, or editorial perspective
  * "methodological_statement": method, dataset, protocol, or experimental setup claim
  * "limitation_report": acknowledged study limitation or caveat
  * "future_recommendation": proposed future research direction
- Do NOT extract generic fluff or placeholders like "Not explicitly reported".
- Record the exact original analysis section (e.g., "Abstract", "Methodology", "Experimental Setup", "Results & Findings", "Limitations", "Future Directions").`,
      prompt: `Extract verifiable scientific claims from this structured research analysis:\n\n${analysisPayload.slice(0, 16000)}`,
      schema: {
        type: 'object',
        properties: {
          claims: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                claimStatement: { type: 'string' },
                claimCategory: { type: 'string', enum: CLAIM_CATEGORIES },
                epistemicType: { type: 'string', enum: EPISTEMIC_TYPES },
                sourceSection: { type: 'string' },
              },
              required: ['claimStatement', 'claimCategory', 'epistemicType', 'sourceSection'],
            },
          },
        },
        required: ['claims'],
      },
    });

    const parsed = ExtractionResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.claims.length === 0) {
      return extractClaimsFallback(analysis, domain);
    }

    const filtered = parsed.data.claims.filter(
      (c) => !GENERIC_SENTENCE_RE.test(c.claimStatement.trim())
    );
    const chosen = filtered.length > 0 ? filtered : parsed.data.claims;

    return chosen.slice(0, 12).map((c, idx) => ({
      claimId: `CLM-${String(idx + 1).padStart(3, '0')}`,
      claimStatement: c.claimStatement.trim(),
      researchDomain: domain,
      claimCategory: c.claimCategory,
      epistemicType: inferEpistemicType(c.claimStatement, c.claimCategory, c.epistemicType),
      sourceSection: c.sourceSection.trim(),
    }));
  } catch (err) {
    console.warn('[verification] LLM claim extraction failed; using deterministic fallback:', err);
    return extractClaimsFallback(analysis, domain);
  }
}

async function classifyClaimsWithEvidence(params: {
  claims: ExtractedClaim[];
  retrievedByClaim: Map<string, RetrievedEvidencePassage[]>;
  domain: VerificationDomain;
  ocrCaution: boolean;
}): Promise<{
  verdicts: Map<string, z.infer<typeof ClassificationItemSchema>>;
  summary: string;
}> {
  const profile = getDomainProfile(params.domain);
  const verdictMap = new Map<string, z.infer<typeof ClassificationItemSchema>>();

  const dossier = params.claims
    .map((c) => {
      const passages = params.retrievedByClaim.get(c.claimId) ?? [];
      const passageText =
        passages.length === 0
          ? '  (No passages retrieved from the document.)'
          : passages
              .map(
                (p, idx) =>
                  `  [P${idx + 1} | Page ${p.pageNumber} | Section: ${p.paperSection}${p.stanceHint === 'counter_cue' ? ' | Counter/Limitation Cue' : ''}${p.hasTableCue ? ' | Table/Figure cue' : ''}${p.hasStatisticalCue ? ' | Statistical cue' : ''} | Score: ${p.retrievalScore}]\n  ${p.surroundingContext.slice(0, 1400)}`
              )
              .join('\n\n');
      return `CLAIM ${c.claimId} [${c.claimCategory} | Epistemic: ${c.epistemicType} | From: ${c.sourceSection}]\nStatement: ${c.claimStatement}\nRetrieved Passages:\n${passageText}`;
    })
    .join('\n\n---\n\n');

  const criteriaBullets = profile.verificationCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n');

  const raw = await callJsonInteraction<unknown>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are a rigorous Scientific Evidence Verification Engine operating under ${profile.label} research standards.

DOMAIN-SPECIFIC VERIFICATION CRITERIA (${profile.label}):
${criteriaBullets}

CLASSIFICATION DEFINITIONS (5 CATEGORIES):
- "directly_supported": Explicit, verbatim source passage(s) directly confirm the claim including key quantities, conditions, and scope.
- "partially_supported": Source supports the core direction but omits, differs slightly on, or qualifies a number, condition, subgroup, or scope.
- "not_supported": Source passages clearly refute the claim OR explicitly report a different/opposite result. Do NOT use this simply because evidence is missing.
- "conflicting_evidence": Retrieved source passages contain BOTH supporting and contradicting statements on the same metric, condition, or outcome.
- "insufficient_evidence": Retrieved passages do not contain enough evidence to confirm or refute the claim. Missing evidence does NOT prove a claim is false.

CRITICAL INTEGRITY RULES:
- NEVER invent, paraphrase as verbatim, or fabricate supporting quotes. Every entry in supportingQuotes MUST be copied verbatim from the provided Retrieved Passages with its exact Page number.
- Label each quote's stance: "supporting", "contradicting", "qualifying", or "context".
- If no verbatim passage supports or refutes the claim, return supportingQuotes: [] and classify as "insufficient_evidence".
- Note OCR uncertainty if present: ${params.ocrCaution ? 'YES (scanned/hybrid PDF).' : 'NO.'}
- Keep reasoning concise (1-3 sentences) and scientific.`,
    prompt: `Verify every claim strictly against its retrieved passages and return one verdict per claimId:\n\n${dossier.slice(0, 32000)}`,
    schema: {
      type: 'object',
      properties: {
        verdicts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              claimId: { type: 'string' },
              status: { type: 'string', enum: VERIFICATION_STATUSES },
              reasoning: { type: 'string' },
              evidenceLimitations: { type: 'string' },
              supportingQuotes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    pageNumber: { type: 'integer' },
                    quote: { type: 'string' },
                    stance: { type: 'string', enum: ['supporting', 'contradicting', 'qualifying', 'context'] },
                  },
                  required: ['pageNumber', 'quote'],
                },
              },
            },
            required: ['claimId', 'status', 'reasoning', 'evidenceLimitations', 'supportingQuotes'],
          },
        },
        summary: { type: 'string' },
      },
      required: ['verdicts', 'summary'],
    },
  });

  const parsed = ClassificationResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Malformed evidence classification output: ${parsed.error.message}`);
  }

  for (const v of parsed.data.verdicts) {
    verdictMap.set(v.claimId.trim(), v);
  }
  return { verdicts: verdictMap, summary: parsed.data.summary.trim() };
}

async function detectSectionContradictions(params: {
  pages: Array<{ pageNumber: number; textContent: string }>;
  analysis: { abstract: string; results: string; limitations: string[] };
  domain: VerificationDomain;
  pageTextMap: Map<number, string>;
}): Promise<VerificationContradiction[]> {
  if (params.pages.length === 0) return [];
  const profile = getDomainProfile(params.domain);

  const selectedPages: Array<{ pageNumber: number; textContent: string }> = [];
  const seen = new Set<number>();
  const addPage = (p: { pageNumber: number; textContent: string } | undefined) => {
    if (p && !seen.has(p.pageNumber)) {
      seen.add(p.pageNumber);
      selectedPages.push(p);
    }
  };
  addPage(params.pages[0]);
  addPage(params.pages[1]);
  const mid = Math.floor(params.pages.length / 2);
  addPage(params.pages[mid - 1]);
  addPage(params.pages[mid]);
  addPage(params.pages[params.pages.length - 2]);
  addPage(params.pages[params.pages.length - 1]);
  selectedPages.sort((a, b) => a.pageNumber - b.pageNumber);

  const excerpt = selectedPages
    .map((p) => `--- PAGE ${p.pageNumber} ---\n${p.textContent.slice(0, 2200)}`)
    .join('\n\n')
    .slice(0, 14000);

  const summaryBlock = `AI SUMMARY ABSTRACT: ${params.analysis.abstract.slice(0, 800)}\nAI SUMMARY RESULTS: ${params.analysis.results.slice(0, 1200)}\nAI SUMMARY LIMITATIONS: ${(params.analysis.limitations ?? []).join(' | ').slice(0, 600)}`;

  try {
    const raw = await callJsonInteraction<unknown>({
      task: 'complex_reasoning',
      thinkingLevel: 'low',
      systemInstruction: `You are a scientific consistency and contradiction auditor for ${profile.label} research papers.
Inspect the AI-generated summary and representative source pages for genuine inconsistencies between:
- abstract_vs_results
- results_vs_conclusion
- cross_section
- table_vs_narrative
- summary_vs_source

CRITICAL DISTINCTION:
- "true_contradiction": Statements directly conflict on the SAME metric, population, condition, or finding (e.g., Abstract claims statistically significant reduction while Results table shows p = 0.42).
- "context_difference": Apparent tension explained by different populations, subgroups, datasets, dosages, timepoints, or methods — do NOT inflate wording differences alone into contradictions.

If there are NO meaningful inconsistencies or context differences, return items: []. Never fabricate conflicts or page numbers.`,
      prompt: `${summaryBlock}\n\nSOURCE PAGES:\n${excerpt}`,
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                comparisonType: {
                  type: 'string',
                  enum: [
                    'abstract_vs_results',
                    'results_vs_conclusion',
                    'cross_section',
                    'table_vs_narrative',
                    'summary_vs_source',
                  ],
                },
                classification: {
                  type: 'string',
                  enum: ['true_contradiction', 'context_difference'],
                },
                severity: { type: 'string', enum: ['high', 'medium', 'low'] },
                disagreementAxis: {
                  type: 'string',
                  enum: ['outcome', 'conclusion', 'dataset', 'methodology', 'population', 'metric', 'condition'],
                },
                description: { type: 'string' },
                statementA: { type: 'string' },
                sectionA: { type: 'string' },
                pageA: { type: ['integer', 'null'] },
                statementB: { type: 'string' },
                sectionB: { type: 'string' },
                pageB: { type: ['integer', 'null'] },
                contextExplanation: { type: 'string' },
              },
              required: [
                'comparisonType',
                'classification',
                'severity',
                'description',
                'statementA',
                'sectionA',
                'statementB',
                'sectionB',
                'contextExplanation',
              ],
            },
          },
        },
        required: ['items'],
      },
    });

    const parsed = ContradictionResponseSchema.safeParse(raw);
    if (!parsed.success) return [];

    return parsed.data.items.map((item, idx) => ({
      id: `CON-${String(idx + 1).padStart(3, '0')}`,
      comparisonType: item.comparisonType,
      classification: item.classification,
      severity: item.severity,
      disagreementAxis: item.disagreementAxis ?? 'outcome',
      description: item.description.trim(),
      statementA: item.statementA.trim(),
      sectionA: item.sectionA.trim(),
      pageA: item.pageA && params.pageTextMap.has(item.pageA) ? item.pageA : null,
      statementB: item.statementB.trim(),
      sectionB: item.sectionB.trim(),
      pageB: item.pageB && params.pageTextMap.has(item.pageB) ? item.pageB : null,
      contextExplanation: item.contextExplanation.trim(),
    }));
  } catch (err) {
    console.warn('[verification] Contradiction detection skipped:', err);
    return [];
  }
}

/**
 * Hydrates persisted claim rows with epistemicType and structured qualityAssessment
 * (stored inside run.retrievalStats.claimMetaByClaimId, or synthesized deterministically
 * for legacy runs created before Stage 3).
 */
export function hydrateVerificationClaims(
  run: typeof evidenceVerificationRuns.$inferSelect,
  rawClaims: Array<typeof evidenceVerificationClaims.$inferSelect>
) {
  const metaMap = run.retrievalStats?.claimMetaByClaimId ?? {};
  return rawClaims.map((c) => {
    const meta = metaMap[c.claimId];
    const epistemicType =
      meta?.epistemicType ??
      inferEpistemicType(c.claimStatement, c.claimCategory as ClaimCategory);
    const qualityAssessment =
      meta?.qualityAssessment ??
      assessEvidenceQuality({
        claimStatement: c.claimStatement,
        claimCategory: c.claimCategory as ClaimCategory,
        epistemicType,
        status: c.status as VerificationStatus,
        evidenceRefs: c.evidenceRefs ?? [],
        numericMismatches: c.numericMismatches ?? [],
        quoteVerifiedCount: c.quoteVerifiedCount,
        hasConflict: c.hasConflict,
        ocrCaution: run.ocrCaution,
        limitationsText: c.evidenceLimitations,
      });

    return {
      ...c,
      epistemicType,
      qualityAssessment,
    };
  });
}

export async function getLatestVerificationReport(userId: number, documentId: number) {
  const [doc] = await db
    .select({
      id: documents.id,
      title: documents.title,
      extractionMethod: documents.extractionMethod,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);

  if (!doc) return null;

  const [analysis] = await db
    .select({
      id: analysisResults.id,
      updatedAt: analysisResults.updatedAt,
    })
    .from(analysisResults)
    .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
    .limit(1);

  const [latestRun] = await db
    .select()
    .from(evidenceVerificationRuns)
    .where(
      and(
        eq(evidenceVerificationRuns.documentId, documentId),
        eq(evidenceVerificationRuns.userId, userId)
      )
    )
    .orderBy(desc(evidenceVerificationRuns.createdAt))
    .limit(1);

  if (!latestRun) {
    return {
      run: null,
      claims: [],
      isStale: false,
      hasAnalysis: Boolean(analysis),
    };
  }

  const rawClaims = await db
    .select()
    .from(evidenceVerificationClaims)
    .where(
      and(
        eq(evidenceVerificationClaims.runId, latestRun.id),
        eq(evidenceVerificationClaims.userId, userId)
      )
    )
    .orderBy(evidenceVerificationClaims.claimId);

  const claims = hydrateVerificationClaims(latestRun, rawClaims);
  const conflictingEvidenceCount =
    latestRun.retrievalStats?.conflictingEvidenceCount ??
    claims.filter((c) => c.status === 'conflicting_evidence').length;

  const isStale = Boolean(
    analysis &&
      latestRun.analysisUpdatedAt &&
      analysis.updatedAt.getTime() > latestRun.analysisUpdatedAt.getTime()
  );

  return {
    run: {
      ...latestRun,
      conflictingEvidenceCount,
    },
    claims,
    isStale,
    hasAnalysis: Boolean(analysis),
  };
}

export async function runEvidenceVerification(params: {
  userId: number;
  documentId: number;
  domainOverride?: string;
  force?: boolean;
}) {
  const start = Date.now();
  const { userId, documentId, domainOverride, force = false } = params;

  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;

  if (!doc) {
    throw new Error('Document not found or access denied.');
  }

  const [analysis] = await db
    .select()
    .from(analysisResults)
    .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
    .limit(1);

  if (!analysis) {
    throw new Error('Paper analysis must complete before running evidence verification.');
  }

  if (!force && !domainOverride) {
    const existing = await getLatestVerificationReport(userId, documentId);
    if (existing?.run && !existing.isStale) {
      return { ...existing, cached: true };
    }
  }

  const index = await loadDocumentEvidenceIndex(userId, documentId);
  if (index.pages.length === 0) {
    throw new Error('No extracted source pages exist for this paper. Reprocess the PDF first.');
  }

  const ocrCaution = doc.extractionMethod !== 'text';

  const detected = detectResearchDomain({
    title: analysis.title || doc.title,
    topics: analysis.topics ?? [],
    abstract: analysis.abstract ?? '',
    methodology: analysis.methodology ?? '',
    algorithms: analysis.algorithms ?? [],
    datasets: analysis.datasets ?? [],
  });
  const domain: VerificationDomain =
    domainOverride && isValidDomain(domainOverride) ? domainOverride : detected.domain;
  const profile = getDomainProfile(domain);

  const prevRuns = await db
    .select({ analysisVersion: evidenceVerificationRuns.analysisVersion })
    .from(evidenceVerificationRuns)
    .where(
      and(
        eq(evidenceVerificationRuns.documentId, documentId),
        eq(evidenceVerificationRuns.userId, userId)
      )
    )
    .orderBy(desc(evidenceVerificationRuns.analysisVersion))
    .limit(1);
  const analysisVersion = (prevRuns[0]?.analysisVersion ?? 0) + 1;

  // Phase 2: Extract scientific claims with epistemic type
  const extractedClaims = await extractClaimsFromAnalysis(
    {
      title: analysis.title || doc.title,
      abstract: analysis.abstract ?? '',
      researchProblem: analysis.researchProblem ?? '',
      objectives: analysis.objectives ?? [],
      methodology: analysis.methodology ?? '',
      datasets: analysis.datasets ?? [],
      algorithms: analysis.algorithms ?? [],
      experimentalSetup: analysis.experimentalSetup ?? '',
      results: analysis.results ?? '',
      limitations: analysis.limitations ?? [],
      futureDirections: analysis.futureDirections ?? [],
    },
    domain
  );

  // Phase 3: Reuse RAG v2 hybridRetrieve() + counter-evidence cue retrieval
  const retrieval = await retrieveEvidenceForClaims({
    userId,
    documentIds: [documentId],
    claims: extractedClaims,
    chunks: index.chunks,
    embeddingsAvailable: index.embeddingsAvailable,
    topK: 4,
    includeCounterCueSearch: true,
  });

  // Phase 4 & 5: Parallel 5-category classification + intra-paper contradiction detection
  const [classification, contradictions] = await Promise.all([
    classifyClaimsWithEvidence({
      claims: extractedClaims,
      retrievedByClaim: retrieval.resultsByClaim,
      domain,
      ocrCaution,
    }),
    detectSectionContradictions({
      pages: index.pages,
      analysis: {
        abstract: analysis.abstract ?? '',
        results: analysis.results ?? '',
        limitations: analysis.limitations ?? [],
      },
      domain,
      pageTextMap: index.pageTextMap,
    }),
  ]);

  let totalVerifiedQuotes = 0;
  let totalRejectedQuotes = 0;
  let totalValidPages = 0;
  let totalPageRefs = 0;
  let retrievalScoreSum = 0;
  let retrievalScoreCount = 0;
  const claimMetaByClaimId: Record<string, VerificationClaimMeta> = {};
  const epistemicBreakdown: Record<string, number> = {};
  const qualityBreakdown: Record<string, number> = {};

  const verifiedClaims: VerifiedClaimResult[] = extractedClaims.map((claim) => {
    const verdict = classification.verdicts.get(claim.claimId);
    const retrieved = retrieval.resultsByClaim.get(claim.claimId) ?? [];

    if (retrieved[0]) {
      retrievalScoreSum += retrieved[0].retrievalScore;
      retrievalScoreCount += 1;
    }

    const guarded = applyDeterministicGuardrails({
      claim,
      rawStatus: verdict?.status ?? 'insufficient_evidence',
      rawReasoning:
        verdict?.reasoning ??
        'No verdict returned by the verifier; treated as insufficient evidence pending manual review.',
      rawLimitations: verdict?.evidenceLimitations ?? '',
      rawQuotes: verdict?.supportingQuotes ?? [],
      retrieved,
      pageTextMap: index.pageTextMap,
      ocrCaution,
    });

    totalVerifiedQuotes += guarded.verifiedQuotes;
    totalRejectedQuotes += guarded.rejectedQuotes;
    totalValidPages += guarded.validPageRefs;
    totalPageRefs += guarded.totalPageRefs;

    // Cross-link any true contradiction whose page overlaps this claim's primary page
    const hasLinkedContradiction = contradictions.some(
      (con) =>
        con.classification === 'true_contradiction' &&
        guarded.result.primaryPageNumber != null &&
        (con.pageA === guarded.result.primaryPageNumber ||
          con.pageB === guarded.result.primaryPageNumber)
    );
    if (hasLinkedContradiction) {
      guarded.result.hasConflict = true;
      if (
        guarded.result.status === 'directly_supported' ||
        guarded.result.status === 'partially_supported'
      ) {
        guarded.result.status = 'conflicting_evidence';
        guarded.result.downgradedReason =
          guarded.result.downgradedReason ??
          'Flagged as Conflicting Evidence due to a detected true contradiction on the cited page.';
        guarded.result.qualityAssessment = assessEvidenceQuality({
          claimStatement: guarded.result.claimStatement,
          claimCategory: guarded.result.claimCategory,
          epistemicType: guarded.result.epistemicType,
          status: 'conflicting_evidence',
          evidenceRefs: guarded.result.evidenceRefs,
          numericMismatches: guarded.result.numericMismatches,
          quoteVerifiedCount: guarded.result.quoteVerifiedCount,
          hasConflict: true,
          ocrCaution,
          limitationsText: guarded.result.evidenceLimitations,
        });
      }
    }

    claimMetaByClaimId[claim.claimId] = {
      epistemicType: guarded.result.epistemicType,
      qualityAssessment: guarded.result.qualityAssessment,
      hasCounterEvidence: retrieved.some((r) => r.stanceHint === 'counter_cue'),
    };
    epistemicBreakdown[guarded.result.epistemicType] =
      (epistemicBreakdown[guarded.result.epistemicType] ?? 0) + 1;
    qualityBreakdown[guarded.result.qualityAssessment.strengthTier] =
      (qualityBreakdown[guarded.result.qualityAssessment.strengthTier] ?? 0) + 1;

    return guarded.result;
  });

  const directlySupportedCount = verifiedClaims.filter((c) => c.status === 'directly_supported').length;
  const partiallySupportedCount = verifiedClaims.filter((c) => c.status === 'partially_supported').length;
  const notSupportedCount = verifiedClaims.filter((c) => c.status === 'not_supported').length;
  const conflictingEvidenceCount = verifiedClaims.filter((c) => c.status === 'conflicting_evidence').length;
  const insufficientEvidenceCount = verifiedClaims.filter((c) => c.status === 'insufficient_evidence').length;
  const contradictionCount = contradictions.filter((c) => c.classification === 'true_contradiction').length;
  const contextDifferenceCount = contradictions.filter((c) => c.classification === 'context_difference').length;

  const avgRetrievalScoreBps =
    retrievalScoreCount > 0 ? Math.round((retrievalScoreSum / retrievalScoreCount) * 10000) : 0;

  const retrievalStats: VerificationRetrievalStats = {
    totalChunksSearched: index.chunks.length,
    embeddingsAvailable: index.embeddingsAvailable,
    lexicalFallbackUsed: retrieval.lexicalFallbackUsed,
    avgRetrievalMs: retrieval.avgRetrievalMs,
    verifiedQuotesCount: totalVerifiedQuotes,
    unverifiedQuotesRejected: totalRejectedQuotes,
    ocrPagesPresent: ocrCaution,
    pageReferenceValidityRate:
      totalPageRefs > 0 ? Math.round((totalValidPages / totalPageRefs) * 1000) / 1000 : 1,
    ragEngine: retrieval.ragEngine,
    vectorBackend: retrieval.vectorBackend,
    conflictingEvidenceCount,
    epistemicBreakdown,
    qualityBreakdown,
    claimMetaByClaimId,
  };

  const latencyMs = Date.now() - start;

  const savedRun = await db.transaction(async (tx) => {
    const [insertedRun] = await tx
      .insert(evidenceVerificationRuns)
      .values({
        documentId,
        userId,
        analysisId: analysis.id,
        analysisVersion,
        analysisUpdatedAt: analysis.updatedAt,
        detectedDomain: domain,
        domainCriteria: profile.verificationCriteria,
        extractionMethod: doc.extractionMethod,
        ocrCaution,
        modelUsed: 'gemini-helium',
        totalClaims: verifiedClaims.length,
        directlySupportedCount,
        partiallySupportedCount,
        notSupportedCount,
        insufficientEvidenceCount,
        contradictionCount,
        contextDifferenceCount,
        avgRetrievalScoreBps,
        latencyMs,
        contradictions,
        summary:
          classification.summary ||
          `Verified ${verifiedClaims.length} ${profile.label.toLowerCase()} claims against ${index.pages.length} extracted paper pages.`,
        retrievalStats,
        status: 'completed',
      })
      .returning();

    if (verifiedClaims.length > 0) {
      await tx.insert(evidenceVerificationClaims).values(
        verifiedClaims.map((c) => ({
          runId: insertedRun.id,
          documentId,
          userId,
          claimId: c.claimId,
          claimStatement: c.claimStatement,
          researchDomain: c.researchDomain,
          claimCategory: c.claimCategory,
          sourceSection: c.sourceSection,
          status: c.status,
          reasoning: c.reasoning,
          evidenceLimitations: c.evidenceLimitations,
          primaryPageNumber: c.primaryPageNumber,
          primarySection: c.primarySection,
          evidenceRefs: c.evidenceRefs,
          numericMismatches: c.numericMismatches,
          quoteVerifiedCount: c.quoteVerifiedCount,
          downgradedReason: c.downgradedReason,
          hasConflict: c.hasConflict,
          confidenceBps: c.confidenceBps,
        }))
      );
    }

    return insertedRun;
  });

  const rawSavedClaims = await db
    .select()
    .from(evidenceVerificationClaims)
    .where(eq(evidenceVerificationClaims.runId, savedRun.id))
    .orderBy(evidenceVerificationClaims.claimId);

  const hydratedClaims = hydrateVerificationClaims(savedRun, rawSavedClaims);

  await db
    .insert(activityLogs)
    .values({
      userId,
      actionType: 'evidence_verification_completed',
      description: `Verified ${verifiedClaims.length} claims (${directlySupportedCount} supported, ${conflictingEvidenceCount} conflicting, ${contradictionCount} contradiction${contradictionCount === 1 ? '' : 's'}) for "${doc.title}"`,
      documentId,
    })
    .catch(() => {});

  return {
    run: {
      ...savedRun,
      conflictingEvidenceCount,
    },
    claims: hydratedClaims,
    isStale: false,
    hasAnalysis: true,
    cached: false,
  };
}
