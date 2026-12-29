import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { hasDocumentsPrimaryDiscipline, normalizeDocumentRows } from '../dbCompat.ts';
import {
  activityLogs,
  analysisResults,
  documents,
  evidenceVerificationClaims,
  evidenceVerificationRuns,
  paperComparisons,
  researchGaps,
  type CrossPaperSynthesisPayload,
  type EvidenceGraphEdge,
  type EvidenceGraphNode,
  type EvidenceGraphPayload,
  type SynthesisGapClassification,
  type SynthesisGapItem,
  type VerificationContradiction,
  type VerificationStatus,
} from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import { hybridRetrieve } from '../rag/retriever.ts';
import { hydrateVerificationClaims } from './engine.ts';

const SYNTHESIS_PREFIX = 'EVSYNTH::';

const SynthesisResponseSchema = z.object({
  overview: z.string().min(10).max(1200),
  commonFindings: z
    .array(
      z.object({
        statement: z.string().min(8).max(400),
        explanation: z.string().min(5).max(500),
        sources: z
          .array(
            z.object({
              documentId: z.number().int().positive(),
              pageNumber: z.number().int().positive().nullable().optional(),
              section: z.string().max(80).default('Analysis'),
            })
          )
          .min(1)
          .max(6),
      })
    )
    .max(8)
    .default([]),
  uniqueFindings: z
    .array(
      z.object({
        statement: z.string().min(8).max(400),
        explanation: z.string().min(5).max(500),
        sources: z
          .array(
            z.object({
              documentId: z.number().int().positive(),
              pageNumber: z.number().int().positive().nullable().optional(),
              section: z.string().max(80).default('Analysis'),
            })
          )
          .min(1)
          .max(3),
      })
    )
    .max(8)
    .default([]),
  conflictingFindings: z
    .array(
      z.object({
        classification: z.enum(['true_contradiction', 'context_difference']),
        severity: z.enum(['high', 'medium', 'low']),
        disagreementAxis: z
          .enum(['outcome', 'conclusion', 'dataset', 'methodology', 'population', 'metric', 'condition'])
          .default('outcome'),
        description: z.string().min(10).max(500),
        documentIdA: z.number().int().positive(),
        statementA: z.string().min(5).max(380),
        sectionA: z.string().max(80).default('Results'),
        pageA: z.number().int().positive().nullable().optional(),
        documentIdB: z.number().int().positive(),
        statementB: z.string().min(5).max(380),
        sectionB: z.string().max(80).default('Results'),
        pageB: z.number().int().positive().nullable().optional(),
        contextExplanation: z.string().min(5).max(500),
      })
    )
    .max(8)
    .default([]),
  methodologicalSimilarities: z.array(z.string().min(5).max(300)).max(6).default([]),
  methodologicalDifferences: z.array(z.string().min(5).max(300)).max(6).default([]),
  unresolvedQuestions: z.array(z.string().min(5).max(300)).max(6).default([]),
  researchGaps: z
    .array(
      z.object({
        title: z.string().min(5).max(160),
        description: z.string().min(10).max(600),
        classification: z.enum([
          'explicitly_reported',
          'evidence_derived',
          'hypothesis_for_investigation',
        ]),
        sourceDocumentIds: z.array(z.number().int().positive()).min(1).max(6),
        potentialDirection: z.string().min(5).max(400),
        rationale: z.string().min(5).max(400),
      })
    )
    .max(8)
    .default([]),
});

function mapGapClassificationToDbCategory(
  cls: SynthesisGapClassification
): 'author_reported' | 'evidence_supported' | 'ai_hypothesis' {
  if (cls === 'explicitly_reported') return 'author_reported';
  if (cls === 'evidence_derived') return 'evidence_supported';
  return 'ai_hypothesis';
}

/**
 * Builds an interactive node-link Evidence Relationship Graph connecting
 * Papers -> Verified Claims -> Source Evidence Passages / Contradictions.
 */
export function buildEvidenceRelationshipGraph(params: {
  docs: Array<{ id: number; title: string }>;
  claims: Array<{
    claimId: string;
    documentId: number;
    claimStatement: string;
    status: VerificationStatus;
    epistemicType: string;
    primaryPageNumber: number | null;
    primarySection: string | null;
    evidenceRefs: Array<{
      pageNumber: number;
      paperSection: string;
      quote: string;
      quoteVerified: boolean;
      stance?: string;
    }>;
  }>;
  contradictions: VerificationContradiction[];
}): EvidenceGraphPayload {
  const nodes: EvidenceGraphNode[] = [];
  const edges: EvidenceGraphEdge[] = [];
  const nodeIds = new Set<string>();

  const addNode = (node: EvidenceGraphNode) => {
    if (!nodeIds.has(node.id)) {
      nodeIds.add(node.id);
      nodes.push(node);
    }
  };

  for (const d of params.docs) {
    addNode({
      id: `paper-${d.id}`,
      type: 'paper',
      label: d.title.length > 42 ? `${d.title.slice(0, 39)}…` : d.title,
      documentId: d.id,
    });
  }

  for (const c of params.claims.slice(0, 18)) {
    const claimNodeId = `claim-${c.documentId}-${c.claimId}`;
    addNode({
      id: claimNodeId,
      type: 'claim',
      label: c.claimStatement.length > 56 ? `${c.claimStatement.slice(0, 53)}…` : c.claimStatement,
      documentId: c.documentId,
      pageNumber: c.primaryPageNumber,
      status: c.status,
      epistemicType: c.epistemicType as EvidenceGraphNode['epistemicType'],
      excerpt: c.claimStatement,
    });
    edges.push({
      id: `edge-p-c-${claimNodeId}`,
      source: `paper-${c.documentId}`,
      target: claimNodeId,
      relation: 'contains_claim',
      label: c.claimId,
    });

    const topRef = c.evidenceRefs.find((r) => r.quoteVerified) ?? c.evidenceRefs[0];
    if (topRef) {
      const evNodeId = `ev-${c.documentId}-p${topRef.pageNumber}-${c.claimId}`;
      addNode({
        id: evNodeId,
        type: 'evidence',
        label: `p.${topRef.pageNumber} · ${topRef.paperSection}`,
        documentId: c.documentId,
        pageNumber: topRef.pageNumber,
        excerpt: topRef.quote,
      });
      const relation =
        c.status === 'not_supported' || topRef.stance === 'contradicting'
          ? 'contradicts'
          : c.status === 'conflicting_evidence' || topRef.stance === 'qualifying'
            ? 'qualifies'
            : 'supports';
      edges.push({
        id: `edge-c-e-${evNodeId}`,
        source: claimNodeId,
        target: evNodeId,
        relation,
        label: relation,
      });
    }
  }

  for (const con of params.contradictions.slice(0, 10)) {
    const conId = `con-${con.id}`;
    addNode({
      id: conId,
      type: 'contradiction',
      label: con.description.length > 52 ? `${con.description.slice(0, 49)}…` : con.description,
      documentId: con.documentIdA,
      pageNumber: con.pageA,
      status: con.classification,
      excerpt: `${con.statementA} VS ${con.statementB}`,
    });
    if (con.documentIdA && nodeIds.has(`paper-${con.documentIdA}`)) {
      edges.push({
        id: `edge-con-a-${con.id}`,
        source: `paper-${con.documentIdA}`,
        target: conId,
        relation: 'conflicts_with',
        label: con.disagreementAxis ?? 'conflict',
      });
    }
    if (con.documentIdB && nodeIds.has(`paper-${con.documentIdB}`)) {
      edges.push({
        id: `edge-con-b-${con.id}`,
        source: conId,
        target: `paper-${con.documentIdB}`,
        relation: 'conflicts_with',
        label: con.classification === 'true_contradiction' ? 'contradicts' : 'context diff',
      });
    }
  }

  return { nodes, edges };
}

/**
 * Generates and persists a cross-paper evidence synthesis & research gap intelligence report
 * across 2 to 8 user-owned documents. Reuses existing `analysis_results`, latest
 * `evidence_verification_claims`, RAG v2 `hybridRetrieve()`, and stores the snapshot inside
 * the existing `paper_comparisons` table (zero DDL required).
 */
export async function runCrossPaperSynthesis(params: {
  userId: number;
  documentIds: number[];
  title?: string;
}): Promise<CrossPaperSynthesisPayload> {
  const uniqueIds = [...new Set(params.documentIds)].filter((n) => Number.isInteger(n) && n > 0).slice(0, 8);
  if (uniqueIds.length < 2) {
    throw new Error('Select at least 2 research papers to run cross-paper evidence synthesis.');
  }

  const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
  const ownedDocs = normalizeDocumentRows(
    await db
      .select({
        id: documents.id,
        title: documents.title,
        authors: documents.authors,
        publicationYear: documents.publicationYear,
        ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
      })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, uniqueIds)))
  );

  if (ownedDocs.length < 2) {
    throw new Error('At least 2 selected papers must exist in your library.');
  }

  const validDocIds = ownedDocs.map((d) => d.id);
  const docMap = new Map(ownedDocs.map((d) => [d.id, d]));

  const [analyses, runs] = await Promise.all([
    db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.userId, params.userId), inArray(analysisResults.documentId, validDocIds))),
    db
      .select()
      .from(evidenceVerificationRuns)
      .where(
        and(
          eq(evidenceVerificationRuns.userId, params.userId),
          inArray(evidenceVerificationRuns.documentId, validDocIds)
        )
      )
      .orderBy(desc(evidenceVerificationRuns.createdAt)),
  ]);

  const analysisMap = new Map(analyses.map((a) => [a.documentId, a]));

  // Keep latest verification run per document
  const latestRunByDoc = new Map<number, typeof evidenceVerificationRuns.$inferSelect>();
  for (const r of runs) {
    if (!latestRunByDoc.has(r.documentId)) latestRunByDoc.set(r.documentId, r);
  }

  const latestRunIds = [...latestRunByDoc.values()].map((r) => r.id);
  const rawClaims =
    latestRunIds.length > 0
      ? await db
          .select()
          .from(evidenceVerificationClaims)
          .where(
            and(
              eq(evidenceVerificationClaims.userId, params.userId),
              inArray(evidenceVerificationClaims.runId, latestRunIds)
            )
          )
      : [];

  const hydratedClaims = rawClaims.flatMap((c) => {
    const run = latestRunByDoc.get(c.documentId);
    return run ? hydrateVerificationClaims(run, [c]) : [];
  });

  // Compute 5-category evidence distribution from verified claims
  const evidenceDistribution: Record<VerificationStatus, number> = {
    directly_supported: 0,
    partially_supported: 0,
    not_supported: 0,
    conflicting_evidence: 0,
    insufficient_evidence: 0,
  };
  for (const c of hydratedClaims) {
    const st = c.status as VerificationStatus;
    if (st in evidenceDistribution) evidenceDistribution[st] += 1;
  }

  // Pull cross-paper methodology / limitation / finding passages via RAG v2 hybridRetrieve
  const ragSamples = await hybridRetrieve({
    userId: params.userId,
    documentIds: validDocIds,
    query: 'main experimental findings accuracy results methodology dataset limitations future work',
    topK: 8,
    includeParentContext: false,
  }).catch(() => null);

  const dossierLines = ownedDocs.map((d) => {
    const a = analysisMap.get(d.id);
    const docClaims = hydratedClaims.filter((c) => c.documentId === d.id).slice(0, 8);
    const claimsText =
      docClaims.length > 0
        ? docClaims
            .map(
              (c) =>
                `  - [${c.claimId} | ${c.status} | ${c.epistemicType} | p.${c.primaryPageNumber ?? '?'}] ${c.claimStatement}`
            )
            .join('\n')
        : '  (No claim verification run yet — use analysis & passages below.)';

    return [
      `=== PAPER ID: ${d.id} | TITLE: ${d.title} (${d.publicationYear ?? 'n.d.'}) | DISCIPLINE: ${d.primaryDiscipline} ===`,
      a
        ? `ABSTRACT: ${a.abstract.slice(0, 500)}\nMETHODOLOGY: ${a.methodology.slice(0, 500)}\nDATASETS: ${(a.datasets ?? []).join(', ')}\nALGORITHMS: ${(a.algorithms ?? []).join(', ')}\nRESULTS: ${a.results.slice(0, 600)}\nLIMITATIONS: ${(a.limitations ?? []).join(' | ').slice(0, 400)}\nFUTURE DIRECTIONS: ${(a.futureDirections ?? []).join(' | ').slice(0, 350)}`
        : '(Analysis not yet run; rely on retrieved passages.)',
      `VERIFIED CLAIMS:\n${claimsText}`,
    ].join('\n');
  });

  const ragSnippet =
    ragSamples && ragSamples.chunks.length > 0
      ? `\n\nKEY RETRIEVED CROSS-PAPER PASSAGES:\n${ragSamples.chunks
          .map(
            (c) =>
              `[Paper ID ${c.documentId} | p.${c.pageNumber} | ${c.sectionName}] ${c.content.slice(0, 420)}`
          )
          .join('\n\n')}`
      : '';

  const raw = await callJsonInteraction<unknown>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are the Cross-Paper Evidence Synthesis & Research Gap Intelligence Engine for NAROKA MIND.
Synthesize the provided research papers rigorously with FULL source attribution (use ONLY the provided numeric documentId values and real page numbers from the input — NEVER fabricate IDs, citations, or page numbers).

STRICT RULES:
1. Common Findings: Only list findings supported across >=2 papers.
2. Unique Findings: Findings specific to 1 paper.
3. Conflicting Findings:
   - Distinguish "true_contradiction" (direct conflict on same metric/outcome/condition) from "context_difference" (explained by different datasets, populations, methods, metrics, or conditions).
   - Do NOT treat wording differences alone as contradictions.
4. Research Gap Intelligence — classify every gap accurately:
   - "explicitly_reported": Explicitly stated by the paper authors in limitations or future directions.
   - "evidence_derived": Inferred from comparing datasets, missing evaluations, inconsistencies, or underexplored methods across these papers.
   - "hypothesis_for_investigation": Exploratory hypothesis requiring further experimental validation (NEVER state as established fact).
5. Preserve honest scientific neutrality when papers come from different disciplines or lack overlapping benchmarks.`,
    prompt: `${dossierLines.join('\n\n')}${ragSnippet}`.slice(0, 28000),
    schema: {
      type: 'object',
      properties: {
        overview: { type: 'string' },
        commonFindings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              statement: { type: 'string' },
              explanation: { type: 'string' },
              sources: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    documentId: { type: 'integer' },
                    pageNumber: { type: ['integer', 'null'] },
                    section: { type: 'string' },
                  },
                  required: ['documentId', 'section'],
                },
              },
            },
            required: ['statement', 'explanation', 'sources'],
          },
        },
        uniqueFindings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              statement: { type: 'string' },
              explanation: { type: 'string' },
              sources: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    documentId: { type: 'integer' },
                    pageNumber: { type: ['integer', 'null'] },
                    section: { type: 'string' },
                  },
                  required: ['documentId', 'section'],
                },
              },
            },
            required: ['statement', 'explanation', 'sources'],
          },
        },
        conflictingFindings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              classification: { type: 'string', enum: ['true_contradiction', 'context_difference'] },
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              disagreementAxis: {
                type: 'string',
                enum: ['outcome', 'conclusion', 'dataset', 'methodology', 'population', 'metric', 'condition'],
              },
              description: { type: 'string' },
              documentIdA: { type: 'integer' },
              statementA: { type: 'string' },
              sectionA: { type: 'string' },
              pageA: { type: ['integer', 'null'] },
              documentIdB: { type: 'integer' },
              statementB: { type: 'string' },
              sectionB: { type: 'string' },
              pageB: { type: ['integer', 'null'] },
              contextExplanation: { type: 'string' },
            },
            required: [
              'classification',
              'severity',
              'description',
              'documentIdA',
              'statementA',
              'documentIdB',
              'statementB',
              'contextExplanation',
            ],
          },
        },
        methodologicalSimilarities: { type: 'array', items: { type: 'string' } },
        methodologicalDifferences: { type: 'array', items: { type: 'string' } },
        unresolvedQuestions: { type: 'array', items: { type: 'string' } },
        researchGaps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              classification: {
                type: 'string',
                enum: ['explicitly_reported', 'evidence_derived', 'hypothesis_for_investigation'],
              },
              sourceDocumentIds: { type: 'array', items: { type: 'integer' } },
              potentialDirection: { type: 'string' },
              rationale: { type: 'string' },
            },
            required: [
              'title',
              'description',
              'classification',
              'sourceDocumentIds',
              'potentialDirection',
              'rationale',
            ],
          },
        },
      },
      required: [
        'overview',
        'commonFindings',
        'uniqueFindings',
        'conflictingFindings',
        'methodologicalSimilarities',
        'methodologicalDifferences',
        'unresolvedQuestions',
        'researchGaps',
      ],
    },
  });

  const parsed = SynthesisResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Malformed synthesis output: ${parsed.error.message}`);
  }

  const filterValidDocId = (id: number) => docMap.has(id);

  const commonFindings = parsed.data.commonFindings.map((f) => ({
    statement: f.statement.trim(),
    explanation: f.explanation.trim(),
    sources: f.sources
      .filter((s) => filterValidDocId(s.documentId))
      .map((s) => ({
        documentId: s.documentId,
        documentTitle: docMap.get(s.documentId)!.title,
        pageNumber: s.pageNumber ?? null,
        section: s.section,
      })),
  })).filter((f) => f.sources.length > 0);

  const uniqueFindings = parsed.data.uniqueFindings.map((f) => ({
    statement: f.statement.trim(),
    explanation: f.explanation.trim(),
    sources: f.sources
      .filter((s) => filterValidDocId(s.documentId))
      .map((s) => ({
        documentId: s.documentId,
        documentTitle: docMap.get(s.documentId)!.title,
        pageNumber: s.pageNumber ?? null,
        section: s.section,
      })),
  })).filter((f) => f.sources.length > 0);

  const conflictingFindings: VerificationContradiction[] = parsed.data.conflictingFindings
    .filter((c) => filterValidDocId(c.documentIdA) && filterValidDocId(c.documentIdB))
    .map((c, idx) => ({
      id: `XCON-${String(idx + 1).padStart(3, '0')}`,
      comparisonType: 'cross_paper',
      classification: c.classification,
      severity: c.severity,
      disagreementAxis: c.disagreementAxis,
      description: c.description.trim(),
      documentIdA: c.documentIdA,
      documentTitleA: docMap.get(c.documentIdA)!.title,
      statementA: c.statementA.trim(),
      sectionA: c.sectionA,
      pageA: c.pageA ?? null,
      documentIdB: c.documentIdB,
      documentTitleB: docMap.get(c.documentIdB)!.title,
      statementB: c.statementB.trim(),
      sectionB: c.sectionB,
      pageB: c.pageB ?? null,
      contextExplanation: c.contextExplanation.trim(),
    }));

  const researchGapsList: SynthesisGapItem[] = parsed.data.researchGaps
    .map((g, idx): SynthesisGapItem | null => {
      const validSources = g.sourceDocumentIds.filter(filterValidDocId);
      if (validSources.length === 0) return null;
      return {
        id: `GAP-${String(idx + 1).padStart(3, '0')}`,
        title: g.title.trim(),
        description: g.description.trim(),
        classification: g.classification,
        dbCategory: mapGapClassificationToDbCategory(g.classification),
        sourceDocumentIds: validSources,
        sourceReferences: validSources.map((docId) => ({
          documentId: docId,
          documentTitle: docMap.get(docId)!.title,
          pageNumber: null as number | null,
          section:
            g.classification === 'explicitly_reported'
              ? 'Limitations / Future Work'
              : 'Cross-Paper Synthesis',
          quote: g.rationale.slice(0, 220),
        })),
        potentialDirection: g.potentialDirection.trim(),
        rationale: g.rationale.trim(),
      };
    })
    .filter((x): x is SynthesisGapItem => x !== null);

  const evidenceGraph = buildEvidenceRelationshipGraph({
    docs: ownedDocs.map((d) => ({ id: d.id, title: d.title })),
    claims: hydratedClaims.map((c) => ({
      claimId: c.claimId,
      documentId: c.documentId,
      claimStatement: c.claimStatement,
      status: c.status as VerificationStatus,
      epistemicType: c.epistemicType,
      primaryPageNumber: c.primaryPageNumber,
      primarySection: c.primarySection,
      evidenceRefs: c.evidenceRefs ?? [],
    })),
    contradictions: conflictingFindings,
  });

  const synthesisTitle =
    params.title?.trim() ||
    `Evidence Synthesis (${ownedDocs.length} papers): ${ownedDocs.map((d) => d.title.slice(0, 24)).join(' vs ')}`;

  const payload: CrossPaperSynthesisPayload = {
    title: synthesisTitle,
    documentIds: validDocIds,
    documents: ownedDocs.map((d) => ({
      id: d.id,
      title: d.title,
      authors: d.authors ?? [],
      publicationYear: d.publicationYear ?? null,
      discipline: d.primaryDiscipline,
    })),
    overview: parsed.data.overview.trim(),
    commonFindings,
    uniqueFindings,
    conflictingFindings,
    methodologicalComparison: {
      similarities: parsed.data.methodologicalSimilarities,
      differences: parsed.data.methodologicalDifferences,
      byDocument: ownedDocs.map((d) => {
        const a = analysisMap.get(d.id);
        return {
          documentId: d.id,
          documentTitle: d.title,
          methodology: a?.methodology ?? 'Not yet analyzed',
          datasets: a?.datasets ?? [],
          algorithms: a?.algorithms ?? [],
          limitations: a?.limitations ?? [],
        };
      }),
    },
    evidenceDistribution,
    unresolvedQuestions: parsed.data.unresolvedQuestions,
    researchGaps: researchGapsList,
    evidenceGraph,
    createdAt: new Date().toISOString(),
  };

  // Persist inside existing `paper_comparisons` table using structured summary JSON envelope (zero DDL!)
  const [saved] = await db
    .insert(paperComparisons)
    .values({
      userId: params.userId,
      title: `${SYNTHESIS_PREFIX}${synthesisTitle}`,
      documentIds: validDocIds,
      matrix: [],
      summary: JSON.stringify(payload),
      reviewStatus: 'ai_generated',
    })
    .returning({ id: paperComparisons.id, createdAt: paperComparisons.createdAt });

  payload.id = saved.id;
  payload.createdAt = saved.createdAt.toISOString();

  await db
    .insert(activityLogs)
    .values({
      userId: params.userId,
      actionType: 'evidence_synthesis_completed',
      description: `Synthesized evidence across ${ownedDocs.length} papers (${conflictingFindings.length} conflicts, ${researchGapsList.length} research gaps)`,
    })
    .catch(() => {});

  return payload;
}

export async function listSynthesisHistory(userId: number): Promise<CrossPaperSynthesisPayload[]> {
  const rows = await db
    .select()
    .from(paperComparisons)
    .where(eq(paperComparisons.userId, userId))
    .orderBy(desc(paperComparisons.createdAt))
    .limit(40);

  const syntheses: CrossPaperSynthesisPayload[] = [];
  for (const row of rows) {
    if (!row.title.startsWith(SYNTHESIS_PREFIX)) continue;
    try {
      const parsed = JSON.parse(row.summary) as CrossPaperSynthesisPayload;
      syntheses.push({
        ...parsed,
        id: row.id,
        createdAt: row.createdAt.toISOString(),
      });
    } catch {
      // skip malformed legacy rows
    }
  }
  return syntheses.slice(0, 12);
}

export async function saveSynthesisGapToLibrary(params: {
  userId: number;
  gap: SynthesisGapItem;
}) {
  const ownedDocs = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(
      and(
        eq(documents.userId, params.userId),
        inArray(documents.id, params.gap.sourceDocumentIds)
      )
    );
  if (ownedDocs.length === 0) {
    throw new Error('None of the referenced papers belong to your account.');
  }
  const ownedIds = new Set(ownedDocs.map((d) => d.id));
  const titleById = new Map(ownedDocs.map((d) => [d.id, d.title]));

  const [saved] = await db
    .insert(researchGaps)
    .values({
      userId: params.userId,
      title: params.gap.title.slice(0, 180),
      description: `${params.gap.description}\n\nRationale: ${params.gap.rationale}`,
      category: params.gap.dbCategory,
      evidence: params.gap.sourceReferences
        .filter((r) => ownedIds.has(r.documentId))
        .map((r) => ({
          documentId: r.documentId,
          title: titleById.get(r.documentId) ?? r.documentTitle,
          pageNumber: r.pageNumber ?? 1,
          quote: r.quote || params.gap.rationale.slice(0, 220),
        })),
      sourceDocumentIds: [...ownedIds],
      potentialDirection: params.gap.potentialDirection,
      verificationStatus: 'ai_generated',
    })
    .returning();

  return saved;
}
