import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db, isDatabaseConnectivityError, withDbRetry } from '../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  documentPages,
  documentSections,
  documents,
  paperComparisons,
  savedInsights,
} from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import {
  getSafeDocumentSelectAsync,
  hasDocumentsPrimaryDiscipline,
  normalizeDocumentRow,
  normalizeDocumentRows,
} from '../dbCompat.ts';
import { CrossDomainIntelligenceService } from './crossDomainIntelligenceService.ts';
import { DomainAnalysisService } from './domainAnalysisService.ts';
import { DomainAwareRetrievalService } from './domainAwareRetrievalService.ts';
import { DomainClassificationService } from './domainClassificationService.ts';
import { DomainParserService } from './domainParserService.ts';
import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import {
  DEFAULT_DOMAIN_TEMPLATES,
  DISCIPLINE_CATALOG,
  DISCIPLINE_MAP,
  HEALTH_SAFETY_NOTICE,
  normalizeDisciplineId,
  paperMatchesDiscipline,
} from './taxonomy.ts';
import {
  DISCIPLINE_IDS,
  DomainAnalysisFieldSchema,
  DomainAnalysisResultSchema,
  DomainClassificationSchema,
  DomainTemplateSchema,
  type ClassificationHistoryEntry,
  type CrossDomainEvidenceRef,
  type CrossDomainSynthesisResult,
  type DisciplineAssistResult,
  type DisciplineId,
  type DomainAnalysisResult,
  type DomainClassification,
  type DomainGraphEdge,
  type DomainGraphNode,
  type DomainKnowledgeGraphResponse,
  type DomainTemplate,
  type TemplateFamilyId,
} from './types.ts';

const CAT_CLASSIFICATION = 'domain_classification';
const CAT_HISTORY = 'domain_classification_history';
const CAT_ANALYSIS = 'domain_analysis';
const CAT_TEMPLATE = 'domain_template_override';
const XDOMAIN_PREFIX = 'XDOMAIN::';

function isValidDiscipline(val: string): val is DisciplineId {
  return (DISCIPLINE_IDS as readonly string[]).includes(val);
}

// =============================================================================
// DISCIPLINE WORKSPACE & ASSIST (RESEARCH QUESTIONS / CONCEPT EXPLANATION)
// =============================================================================

export async function getDisciplineWorkspace(userId: number, disciplineId: DisciplineId) {
  const def = DISCIPLINE_MAP.get(disciplineId);
  if (!def) {
    throw new Error(`Invalid discipline ID: ${disciplineId}`);
  }

  const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
  const [rawDocs, analyses, template] = await Promise.all([
    withDbRetry(() =>
      db
        .select({
          id: documents.id,
          title: documents.title,
          authors: documents.authors,
          publicationYear: documents.publicationYear,
          ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
          secondaryDisciplines: documents.secondaryDisciplines,
          subfield: documents.subfield,
          status: documents.status,
          pageCount: documents.pageCount,
          indexedChunkCount: documents.indexedChunkCount,
          embeddedChunkCount: documents.embeddedChunkCount,
        })
        .from(documents)
        .where(eq(documents.userId, userId))
        .orderBy(desc(documents.createdAt))
    ),
    withDbRetry(() =>
      db
        .select({ documentId: savedInsights.documentId })
        .from(savedInsights)
        .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_ANALYSIS)))
    ),
    getDomainTemplateByFamily(def.familyId),
  ]);

  const docs = normalizeDocumentRows(rawDocs);
  const analyzedSet = new Set(analyses.map((a) => a.documentId).filter((id): id is number => id != null));
  const matchingPapers = docs
    .filter((d) => paperMatchesDiscipline(d, disciplineId))
    .map((d) => ({
      ...d,
      primaryDiscipline: normalizeDisciplineId(d.primaryDiscipline),
      secondaryDisciplines: (d.secondaryDisciplines ?? []).map((s) => normalizeDisciplineId(s)),
      hasDomainAnalysis: analyzedSet.has(d.id),
      matchType: normalizeDisciplineId(d.primaryDiscipline) === disciplineId ? 'primary' : 'secondary',
    }));

  const ontologyTerms = OntologyIntegrationService.searchTerms('', disciplineId);
  const { keywords: _kw, ...safeDef } = def;

  return {
    discipline: {
      ...safeDef,
      safetyNotice: def.isHealthSensitive ? HEALTH_SAFETY_NOTICE : template.safetyNotice || '',
    },
    template,
    ontologyTerms,
    matchingPapers,
    totalLibraryPapers: docs.length,
    supportedOperations: [
      { id: 'analyze_paper', label: 'Analyze Paper with Discipline Lens', requiresPaper: true },
      { id: 'research_questions', label: 'Generate Domain Research Questions', requiresPaper: false },
      { id: 'explain_concept', label: 'Explain Technical Concept', requiresPaper: false },
      { id: 'rag_retrieve', label: 'Retrieve Discipline Evidence (RAG v2)', requiresPaper: false },
      { id: 'cross_domain', label: 'Cross-Disciplinary Synthesis', requiresPaper: false },
    ],
    storageNote:
      'Matches authenticated user papers indexed in PostgreSQL/pgvector (including secondary disciplines). Standalone Document Analyzer files stored in Firestore are separate.',
  };
}

export async function runDisciplineAssist(params: {
  userId: number;
  disciplineId: DisciplineId;
  mode: 'research_questions' | 'explain_concept';
  topic?: string;
  documentIds?: number[];
}): Promise<DisciplineAssistResult> {
  const def = DISCIPLINE_MAP.get(params.disciplineId);
  if (!def) throw new Error(`Invalid discipline ID: ${params.disciplineId}`);

  const topic =
    params.topic?.trim() ||
    (params.mode === 'research_questions'
      ? `Core research gaps and evaluation questions in ${def.name}`
      : def.terminology[0] || def.name);

  const retrieval = await DomainAwareRetrievalService.retrieve({
    userId: params.userId,
    query: `${def.name} ${topic}`,
    discipline: params.disciplineId,
    documentIds: params.documentIds,
    includeCrossDomain: true,
    topK: 8,
  });

  const validDocPages = new Map<number, Set<number>>();
  for (const ch of retrieval.chunks) {
    const set = validDocPages.get(ch.documentId) ?? new Set<number>();
    set.add(ch.pageNumber);
    validDocPages.set(ch.documentId, set);
  }

  const evidenceBlock =
    retrieval.chunks.length > 0
      ? retrieval.chunks
          .map(
            (c) =>
              `[Doc ${c.documentId} | "${c.title}" | Page ${c.pageNumber} | ${c.discipline}]\n${c.content.slice(0, 900)}`
          )
          .join('\n\n')
      : 'NO_RETRIEVED_PAPER_EVIDENCE_IN_USER_LIBRARY';

  const llm = await callJsonInteraction<{
    summary?: string;
    items?: Array<{
      title?: string;
      detail?: string;
      evidenceBasis?: string;
      documentId?: number | null;
      pageNumber?: number | null;
    }>;
  }>({
    task: 'normal_explanation',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Scientific Research Assistant specialized in ${def.name}.
DOMAIN INSTRUCTIONS: ${def.analysisInstructions}
METHODOLOGIES: ${def.methodologies.join('; ')}.
EVALUATION CRITERIA: ${def.evaluationCriteria.join('; ')}.

STRICT GROUNDING RULES:
- Never fabricate experimental findings, sample sizes, citations, DOIs, or paper claims.
- If RETRIEVED EVIDENCE contains excerpts, cite ONLY real documentId and pageNumber pairs present in [Doc N | ... | Page P] headers and set evidenceBasis: "paper_evidence".
- If no retrieved excerpts support an item, set evidenceBasis: "general_background", documentId: null, pageNumber: null, and frame it strictly as general disciplinary methodology/concepts or a proposed research question (never as a reported paper result).
${def.isHealthSensitive ? `- HEALTH SAFETY: Educational research information only. Never provide medical advice or treatment recommendations.` : ''}`,
    prompt: `MODE: ${params.mode === 'research_questions' ? 'Generate 4-6 rigorous domain-specific research questions' : `Explain the technical concept "${topic}" clearly from the perspective of ${def.name}`}\nTOPIC: ${topic}\n\nRETRIEVED USER LIBRARY EVIDENCE:\n${evidenceBlock.slice(0, 18000)}`,
    schema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              detail: { type: 'string' },
              evidenceBasis: { type: 'string' },
              documentId: { type: ['number', 'null'] },
              pageNumber: { type: ['number', 'null'] },
            },
            required: ['title', 'detail'],
          },
        },
      },
      required: ['summary', 'items'],
    },
  });

  const safeItems: DisciplineAssistResult['items'] = (llm.items ?? []).slice(0, 8).map((item) => {
    const docId = typeof item.documentId === 'number' && Number.isInteger(item.documentId) ? item.documentId : null;
    const pageNum = typeof item.pageNumber === 'number' && Number.isInteger(item.pageNumber) ? item.pageNumber : null;
    const validRef = docId !== null && pageNum !== null && (validDocPages.get(docId)?.has(pageNum) ?? false);
    return {
      title: String(item.title ?? '').trim() || def.name,
      detail: String(item.detail ?? '').trim(),
      evidenceBasis: validRef ? 'paper_evidence' : 'general_background',
      documentId: validRef ? docId : null,
      pageNumber: validRef ? pageNum : null,
    };
  });

  const evidenceCitations = retrieval.chunks.slice(0, 6).map((c) => ({
    documentId: c.documentId,
    documentTitle: c.title,
    pageNumber: c.pageNumber,
    excerpt: c.content.slice(0, 260).replace(/\s+/g, ' ').trim(),
  }));

  return {
    disciplineId: def.id,
    disciplineName: def.name,
    mode: params.mode,
    topic,
    summary: (llm.summary ?? '').trim() || `${def.name} guidance prepared for "${topic}".`,
    items: safeItems.filter((i) => i.detail.length > 0),
    evidenceCitations,
    retrievalStatus: retrieval.retrievalStatus,
    safetyNotice: def.isHealthSensitive ? HEALTH_SAFETY_NOTICE : '',
    generatedAt: new Date().toISOString(),
  };
}

// =============================================================================
// TEMPLATES (ADMIN-CONFIGURABLE, PERSISTED IN saved_insights)
// =============================================================================

export async function getAllDomainTemplates(): Promise<DomainTemplate[]> {
  const overrides = await db
    .select()
    .from(savedInsights)
    .where(eq(savedInsights.category, CAT_TEMPLATE))
    .orderBy(desc(savedInsights.createdAt));

  const overrideMap = new Map<string, DomainTemplate>();
  for (const row of overrides) {
    if (!row.sourceRef || overrideMap.has(row.sourceRef)) continue;
    try {
      const parsed = DomainTemplateSchema.safeParse(JSON.parse(row.content));
      if (parsed.success) {
        overrideMap.set(row.sourceRef, {
          ...parsed.data,
          isCustomized: true,
          updatedAt: row.createdAt.toISOString(),
        });
      }
    } catch {
      // ignore malformed override
    }
  }

  return Object.values(DEFAULT_DOMAIN_TEMPLATES).map((tpl) => overrideMap.get(tpl.familyId) ?? tpl);
}

export async function getDomainTemplateByFamily(familyId: TemplateFamilyId): Promise<DomainTemplate> {
  const all = await getAllDomainTemplates();
  return all.find((t) => t.familyId === familyId) ?? DEFAULT_DOMAIN_TEMPLATES[familyId];
}

export async function saveDomainTemplateOverride(userId: number, template: DomainTemplate): Promise<DomainTemplate> {
  const validated = DomainTemplateSchema.parse(template);
  await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.category, CAT_TEMPLATE), eq(savedInsights.sourceRef, validated.familyId)));

  const [saved] = await db
    .insert(savedInsights)
    .values({
      userId,
      documentId: null,
      title: `Domain Template: ${validated.displayName}`,
      content: JSON.stringify(validated),
      category: CAT_TEMPLATE,
      sourceRef: validated.familyId,
    })
    .returning({ createdAt: savedInsights.createdAt });

  return {
    ...validated,
    isCustomized: true,
    updatedAt: saved.createdAt.toISOString(),
  };
}

// =============================================================================
// CLASSIFICATION, USER CORRECTION & HISTORY
// =============================================================================

export async function getSavedClassification(userId: number, documentId: number): Promise<DomainClassification | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, CAT_CLASSIFICATION)
      )
    )
    .orderBy(desc(savedInsights.createdAt))
    .limit(1);

  if (!row) return null;
  try {
    const parsed = DomainClassificationSchema.safeParse(JSON.parse(row.content));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function getClassificationHistory(
  userId: number,
  documentId: number
): Promise<ClassificationHistoryEntry[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, CAT_HISTORY)
      )
    )
    .orderBy(desc(savedInsights.createdAt))
    .limit(25);

  const out: ClassificationHistoryEntry[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.content) as ClassificationHistoryEntry);
    } catch {
      // ignore malformed
    }
  }
  return out;
}

async function persistClassificationAndHistory(params: {
  userId: number;
  documentId: number;
  classification: DomainClassification;
  previous: DomainClassification | null;
  changedBy: 'ai' | 'user';
  reason: string;
}) {
  const { userId, documentId, classification, previous, changedBy, reason } = params;

  await db
    .delete(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, CAT_CLASSIFICATION)
      )
    );

  await db.insert(savedInsights).values({
    userId,
    documentId,
    title: `Domain Classification: ${classification.primaryDomainName}`,
    content: JSON.stringify(classification),
    category: CAT_CLASSIFICATION,
    sourceRef: 'domain_v1',
  });

  // Update existing documents columns for RAG v2 filtering & library consistency
  const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
  await db
    .update(documents)
    .set({
      ...(hasPrimaryDiscipline ? { primaryDiscipline: classification.primaryDomain } : {}),
      secondaryDisciplines: classification.secondaryDomains,
      subfield: classification.subdisciplines[0] ?? '',
      updatedAt: new Date(),
    })
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));

  const historyEntry: ClassificationHistoryEntry = {
    id: crypto.randomUUID(),
    documentId,
    previousPrimaryDomain: previous?.primaryDomain ?? null,
    newPrimaryDomain: classification.primaryDomain,
    previousSecondaryDomains: previous?.secondaryDomains ?? [],
    newSecondaryDomains: classification.secondaryDomains,
    changedBy,
    reason,
    createdAt: new Date().toISOString(),
  };

  await db.insert(savedInsights).values({
    userId,
    documentId,
    title: `Classification Change: ${historyEntry.newPrimaryDomain}`,
    content: JSON.stringify(historyEntry),
    category: CAT_HISTORY,
    sourceRef: changedBy,
  });
}

export async function classifyDocument(params: {
  userId: number;
  documentId: number;
  useAiRefinement?: boolean;
}): Promise<DomainClassification> {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;

  if (!doc) throw new Error('Document not found or access denied.');

  const pages = await db
    .select({ pageNumber: documentPages.pageNumber, textContent: documentPages.textContent })
    .from(documentPages)
    .where(eq(documentPages.documentId, doc.id))
    .orderBy(asc(documentPages.pageNumber))
    .limit(10);

  const textSample = pages.map((p) => p.textContent).join('\n\n').slice(0, 14000);
  const heuristic = DomainClassificationService.classifyDeterministic({
    documentId: doc.id,
    title: doc.title,
    abstract: doc.abstract,
    topics: doc.topics ?? [],
    textSample,
  });

  let finalClassification = heuristic;

  const docAbstract = doc.abstract ?? '';
  if (params.useAiRefinement !== false && (docAbstract.length > 20 || textSample.length > 80)) {
    try {
      const llm = await callJsonInteraction<{
        primaryDomain: string;
        secondaryDomains?: string[];
        subdisciplines?: string[];
        confidence?: number;
        uncertaintyNote?: string;
      }>({
        task: 'normal_explanation',
        thinkingLevel: 'low',
        systemInstruction: `You are the NAROKA MIND Hierarchical Domain Classifier.
Classify the research paper using ONLY these exact discipline IDs:
${DISCIPLINE_IDS.join(', ')}.
Never force an ambiguous or multidisciplinary paper into a wrong single label — assign secondaryDomains and explain uncertainty honestly.`,
        prompt: `TITLE: ${doc.title}\nABSTRACT: ${docAbstract.slice(0, 1200)}\nHEURISTIC TOP CANDIDATES: ${heuristic.multiLabelScores.map((s) => `${s.domainId}(${s.score})`).join(', ')}\nEXCERPT:\n${textSample.slice(0, 4500)}`,
        schema: {
          type: 'object',
          properties: {
            primaryDomain: { type: 'string' },
            secondaryDomains: { type: 'array', items: { type: 'string' } },
            subdisciplines: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'number' },
            uncertaintyNote: { type: 'string' },
          },
          required: ['primaryDomain'],
        },
      });

      if (llm.primaryDomain && isValidDiscipline(llm.primaryDomain)) {
        const primaryDef = DISCIPLINE_MAP.get(llm.primaryDomain)!;
        const secondary = [...new Set((llm.secondaryDomains ?? []).filter((d): d is DisciplineId => isValidDiscipline(d) && d !== primaryDef.id))].slice(0, 4);
        finalClassification = {
          ...heuristic,
          primaryDomain: primaryDef.id,
          primaryDomainName: primaryDef.name,
          familyId: primaryDef.familyId,
          secondaryDomains: secondary,
          subdisciplines: (llm.subdisciplines ?? heuristic.subdisciplines).slice(0, 5),
          confidence: Math.min(0.98, Math.max(0.25, Number(llm.confidence ?? heuristic.confidence))),
          uncertaintyNote: llm.uncertaintyNote?.trim() || heuristic.uncertaintyNote,
          isMultiDisciplinary: secondary.length > 0 || primaryDef.id === 'interdisciplinary',
          source: 'ai_classified',
          classifiedAt: new Date().toISOString(),
        };
      }
    } catch {
      // Deterministic heuristic classification stays intact if LLM is unavailable
    }
  }

  const previous = await getSavedClassification(params.userId, doc.id);
  await persistClassificationAndHistory({
    userId: params.userId,
    documentId: doc.id,
    classification: finalClassification,
    previous,
    changedBy: 'ai',
    reason: finalClassification.source === 'ai_classified' ? 'Automated multi-label domain classification' : 'Deterministic heuristic classification',
  });

  return finalClassification;
}

export async function correctDocumentClassification(params: {
  userId: number;
  documentId: number;
  primaryDomain: DisciplineId;
  secondaryDomains?: DisciplineId[];
  subdisciplines?: string[];
  reason?: string;
}): Promise<DomainClassification> {
  const [doc] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  if (!doc) throw new Error('Document not found or access denied.');

  const previous = await getSavedClassification(params.userId, doc.id);
  const corrected = DomainClassificationService.buildUserCorrection({
    documentId: doc.id,
    primaryDomain: params.primaryDomain,
    secondaryDomains: params.secondaryDomains,
    subdisciplines: params.subdisciplines,
  });

  await persistClassificationAndHistory({
    userId: params.userId,
    documentId: doc.id,
    classification: corrected,
    previous,
    changedBy: 'user',
    reason: params.reason?.trim() || 'Manual researcher correction',
  });

  return corrected;
}

// =============================================================================
// DOMAIN-AWARE PARSING & DOMAIN-SPECIFIC INTELLIGENCE ANALYSIS
// =============================================================================

export async function parseDocumentWithDomain(params: { userId: number; documentId: number }) {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;
  if (!doc) throw new Error('Document not found or access denied.');

  const [pages, sections] = await Promise.all([
    db
      .select({ pageNumber: documentPages.pageNumber, textContent: documentPages.textContent })
      .from(documentPages)
      .where(eq(documentPages.documentId, doc.id))
      .orderBy(asc(documentPages.pageNumber)),
    db
      .select({
        sectionName: documentSections.sectionName,
        canonicalType: documentSections.canonicalType,
        startPage: documentSections.startPage,
        endPage: documentSections.endPage,
      })
      .from(documentSections)
      .where(eq(documentSections.documentId, doc.id))
      .orderBy(asc(documentSections.sectionOrder)),
  ]);

  const domainId: DisciplineId = normalizeDisciplineId(doc.primaryDiscipline);
  return DomainParserService.parse({
    documentId: doc.id,
    domainId,
    pages,
    sections,
  });
}

export async function getSavedDomainAnalysis(userId: number, documentId: number): Promise<DomainAnalysisResult | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, CAT_ANALYSIS)
      )
    )
    .orderBy(desc(savedInsights.createdAt))
    .limit(1);
  if (!row) return null;
  try {
    const parsed = DomainAnalysisResultSchema.safeParse(JSON.parse(row.content));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function runDomainSpecificAnalysis(params: {
  userId: number;
  documentId: number;
  disciplineOverride?: DisciplineId;
  force?: boolean;
}): Promise<{ analysis: DomainAnalysisResult; cached: boolean }> {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await withDbRetry(() =>
    db
      .select(safeDocSelect)
      .from(documents)
      .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
      .limit(1)
  );
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;
  if (!doc) throw new Error('Document not found or access denied.');

  const overrideDef = params.disciplineOverride ? DISCIPLINE_MAP.get(params.disciplineOverride) : undefined;

  if (!params.force && !overrideDef) {
    const existing = await getSavedDomainAnalysis(params.userId, doc.id);
    if (existing) return { analysis: existing, cached: true };
  }

  let classification = await getSavedClassification(params.userId, doc.id);
  if (!classification) {
    classification = await classifyDocument({ userId: params.userId, documentId: doc.id, useAiRefinement: false });
  }

  const targetDomainId: DisciplineId = overrideDef ? overrideDef.id : normalizeDisciplineId(classification.primaryDomain);
  const targetDomainDef = DISCIPLINE_MAP.get(targetDomainId) ?? DISCIPLINE_MAP.get('interdisciplinary')!;
  const template = await getDomainTemplateByFamily(targetDomainDef.familyId);
  const pages = await withDbRetry(() =>
    db
      .select({ pageNumber: documentPages.pageNumber, textContent: documentPages.textContent })
      .from(documentPages)
      .where(eq(documentPages.documentId, doc.id))
      .orderBy(asc(documentPages.pageNumber))
  );
  if (pages.length === 0) throw new Error('No extracted pages exist for this document.');

  const validPages = new Set(pages.map((p) => p.pageNumber));
  const rawText = pages.map((p) => p.textContent).join('\n');

  let retrieval: Awaited<ReturnType<typeof DomainAwareRetrievalService.retrieve>> | null = null;
  try {
    retrieval = await DomainAwareRetrievalService.retrieve({
      userId: params.userId,
      documentIds: [doc.id],
      discipline: targetDomainId,
      query: `${targetDomainDef.name} ${template.extractionFields.join(' ')} ${targetDomainDef.terminology.slice(0, 6).join(' ')}`,
      topK: 10,
      includeCrossDomain: true,
    });
  } catch (err) {
    if (isDatabaseConnectivityError(err)) throw err;
    console.warn('[domains] Retrieval degraded to page excerpts for document', doc.id, err instanceof Error ? err.message : err);
  }

  const evidenceBlock =
    retrieval && retrieval.chunks.length > 0
      ? retrieval.chunks.map((c) => `[Page ${c.pageNumber} | ${c.sectionName}]\n${c.content.slice(0, 1100)}`).join('\n\n')
      : pages.slice(0, 8).map((p) => `[Page ${p.pageNumber}]\n${p.textContent.slice(0, 1400)}`).join('\n\n');

  const rawSchema = z.object({
    evidenceStudyType: z.string().optional(),
    executiveSummary: z.string().default(''),
    authorClaimsSummary: z.string().default(''),
    aiInterpretationNote: z.string().default(''),
    fields: z.array(DomainAnalysisFieldSchema).default([]),
    limitations: z.array(z.string()).default([]),
    insufficientEvidenceItems: z.array(z.string()).default([]),
  });

  const llm = await callJsonInteraction<unknown>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Domain-Specific Scientific Intelligence Engine analyzing through the lens of ${targetDomainDef.name}.
DISCIPLINE INSTRUCTIONS: ${targetDomainDef.analysisInstructions}
EXPECTED METHODOLOGIES: ${targetDomainDef.methodologies.join('; ')}.
EVALUATION CRITERIA: ${targetDomainDef.evaluationCriteria.join('; ')}.
Extract ONLY facts explicitly supported by the paper excerpts.
STRICT RULES:
- Never fabricate findings, sample sizes, statistical values, pathways, dosages, equations, or outcomes.
- Clearly separate author claims (authorClaimsSummary) from AI interpretation (aiInterpretationNote).
- If a template field is missing from the paper, set value: null and status: "insufficient_evidence".
- Preserve REAL page numbers only from [Page N] headers.
- For medical/pharmacy/psychology studies, distinguish preclinical, clinical_trial, observational, systematic_review, or meta_analysis evidence — never output treatment advice.`,
    prompt: `DOMAIN: ${targetDomainDef.name}\nKEY TERMINOLOGY: ${targetDomainDef.terminology.join(', ')}\nTEMPLATE FIELDS TO EXTRACT:\n${template.extractionFields.map((f) => `- ${f}`).join('\n')}\n\nPAPER: "${doc.title}"\n\nEVIDENCE:\n${evidenceBlock.slice(0, 24000)}`,
    schema: {
      type: 'object',
      properties: {
        evidenceStudyType: { type: 'string' },
        executiveSummary: { type: 'string' },
        authorClaimsSummary: { type: 'string' },
        aiInterpretationNote: { type: 'string' },
        fields: { type: 'array', items: { type: 'object' } },
        limitations: { type: 'array', items: { type: 'string' } },
        insufficientEvidenceItems: { type: 'array', items: { type: 'string' } },
      },
      required: ['executiveSummary', 'fields'],
    },
  });

  const parsed = rawSchema.safeParse(llm);
  const safe = parsed.success ? parsed.data : { executiveSummary: 'Partial extraction completed.', authorClaimsSummary: '', aiInterpretationNote: '', fields: [], limitations: [], insufficientEvidenceItems: [] };

  const citedPages = [...new Set(safe.fields.flatMap((f) => f.sourcePages.filter((p) => validPages.has(p))))].sort((a, b) => a - b);
  const citations = citedPages.slice(0, 16).map((p) => ({
    documentId: doc.id,
    pageNumber: p,
    section: template.displayName,
    quote: pages.find((pg) => pg.pageNumber === p)?.textContent.slice(0, 220).replace(/\s+/g, ' ').trim() ?? '',
  }));

  const analysis = DomainAnalysisService.normalizeAnalysis({
    documentId: doc.id,
    documentTitle: doc.title,
    domainId: targetDomainDef.id,
    template,
    validPages,
    rawText,
    rawResult: {
      evidenceStudyType: safe.evidenceStudyType as DomainAnalysisResult['evidenceStudyType'],
      executiveSummary: safe.executiveSummary,
      authorClaimsSummary: safe.authorClaimsSummary,
      aiInterpretationNote: safe.aiInterpretationNote,
      fields: safe.fields,
      limitations: safe.limitations,
      insufficientEvidenceItems: safe.insufficientEvidenceItems,
      citations,
    },
    ragEngineUsed: retrieval && retrieval.chunks.length > 0 ? 'domain_aware_rag_v2' : 'page_fallback',
  });

  await db
    .delete(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, params.userId),
        eq(savedInsights.documentId, doc.id),
        eq(savedInsights.category, CAT_ANALYSIS)
      )
    );

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: doc.id,
    title: `${analysis.domainName} Analysis: ${doc.title.slice(0, 120)}`,
    content: JSON.stringify(analysis),
    category: CAT_ANALYSIS,
    sourceRef: analysis.familyId,
  });

  await db
    .insert(activityLogs)
    .values({
      userId: params.userId,
      actionType: 'domain_analysis_completed',
      description: `Completed ${analysis.domainName} domain analysis for "${doc.title}"`,
      documentId: doc.id,
    })
    .catch(() => {});

  return { analysis, cached: false };
}

// =============================================================================
// CROSS-DISCIPLINARY INTELLIGENCE SYNTHESIS
// =============================================================================

export async function listCrossDomainSyntheses(userId: number): Promise<CrossDomainSynthesisResult[]> {
  const rows = await db
    .select()
    .from(paperComparisons)
    .where(eq(paperComparisons.userId, userId))
    .orderBy(desc(paperComparisons.createdAt))
    .limit(40);

  const out: CrossDomainSynthesisResult[] = [];
  for (const r of rows) {
    if (!r.title.startsWith(XDOMAIN_PREFIX)) continue;
    try {
      const parsed = JSON.parse(r.summary) as CrossDomainSynthesisResult;
      out.push({ ...parsed, id: r.id, createdAt: r.createdAt.toISOString() });
    } catch {
      // ignore malformed
    }
  }
  return out.slice(0, 12);
}

export async function runCrossDomainSynthesis(params: {
  userId: number;
  documentIds?: number[];
  disciplineIds?: DisciplineId[];
  title?: string;
  focusQuestion?: string;
}): Promise<CrossDomainSynthesisResult> {
  const uniqueDisciplines = [...new Set(params.disciplineIds ?? [])].filter(isValidDiscipline).slice(0, 6);
  const uniqueIds = [...new Set(params.documentIds ?? [])].filter((n) => Number.isInteger(n) && n > 0).slice(0, 6);

  // Mode A: Synthesize 2+ disciplines directly using user's indexed library evidence (with honest fallback)
  if (uniqueDisciplines.length >= 2 && uniqueIds.length < 2) {
    const selectedDefs = uniqueDisciplines.map((id) => DISCIPLINE_MAP.get(id)!);
    const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
    const allUserDocs = normalizeDocumentRows(
      await withDbRetry(() =>
        db
          .select({
            id: documents.id,
            title: documents.title,
            ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
            secondaryDisciplines: documents.secondaryDisciplines,
            abstract: documents.abstract,
          })
          .from(documents)
          .where(eq(documents.userId, params.userId))
      )
    );

    const matchedDocsByDiscipline = new Map<DisciplineId, typeof allUserDocs>();
    const supportingEvidence: CrossDomainEvidenceRef[] = [];
    const seenEvidenceKey = new Set<string>();
    const docIdSet = new Set<number>();

    const perDisciplineRetrievals = await Promise.all(
      selectedDefs.map(async (def) => {
        const matchedDocs = allUserDocs.filter((d) => paperMatchesDiscipline(d, def.id));
        matchedDocsByDiscipline.set(def.id, matchedDocs);
        matchedDocs.forEach((d) => docIdSet.add(d.id));
        const res = await DomainAwareRetrievalService.retrieve({
          userId: params.userId,
          query: params.focusQuestion?.trim() || `${def.name} ${def.terminology.slice(0, 4).join(' ')}`,
          discipline: def.id,
          includeCrossDomain: false,
          topK: 4,
        });
        for (const ch of res.chunks.slice(0, 3)) {
          const key = `${ch.documentId}:${ch.pageNumber}`;
          if (seenEvidenceKey.has(key)) continue;
          seenEvidenceKey.add(key);
          supportingEvidence.push({
            documentId: ch.documentId,
            documentTitle: ch.title,
            discipline: def.id,
            pageNumber: ch.pageNumber,
            excerpt: ch.content.slice(0, 260).replace(/\s+/g, ' ').trim(),
          });
        }
        return { def, matchedDocs, chunks: res.chunks.slice(0, 3) };
      })
    );

    const ontologyBridges: CrossDomainSynthesisResult['terminologyBridges'] = [];
    const seenBridge = new Set<string>();
    for (const def of selectedDefs) {
      for (const term of OntologyIntegrationService.searchTerms('', def.id)) {
        if (seenBridge.has(term.term)) continue;
        const connectsSelected = term.crossDomainLinks.some((l) => uniqueDisciplines.includes(l.domain));
        if (!connectsSelected) continue;
        seenBridge.add(term.term);
        ontologyBridges.push({
          concept: term.term,
          equivalents: [
            { domain: term.domains[0], term: term.term },
            ...term.crossDomainLinks.map((l) => ({ domain: l.domain, term: l.equivalentTerm })),
          ],
          note: `${term.standardName}: ${term.crossDomainLinks.map((l) => l.relationship).join('; ')}.`,
        });
      }
    }

    const evidenceContext =
      supportingEvidence.length > 0
        ? supportingEvidence
            .map(
              (ev) =>
                `[Doc ${ev.documentId} | "${ev.documentTitle}" | ${DISCIPLINE_MAP.get(ev.discipline)?.name ?? ev.discipline} | Page ${ev.pageNumber ?? 'n/a'}]\n${ev.excerpt}`
            )
            .join('\n\n')
        : 'NO_MATCHING_PAPER_EVIDENCE_IN_USER_LIBRARY';

    const llm = await callJsonInteraction<{
      executiveSynthesis?: string;
      sharedResearchProblem?: string;
      disciplineContributions?: Array<{ domainId?: string; contribution?: string; evidenceBasis?: string }>;
      methodsUsed?: Array<{ method?: string; disciplines?: string[]; evidenceBasis?: string }>;
      opportunities?: Array<{ opportunity?: string; rationale?: string; status?: string }>;
      unansweredQuestions?: string[];
    }>({
      task: 'complex_reasoning',
      thinkingLevel: 'low',
      systemInstruction: `You are the NAROKA MIND Cross-Disciplinary Synthesis Engine.
Synthesize these disciplines: ${selectedDefs.map((d) => `${d.id} (${d.name})`).join(', ')}.
STRICT GROUNDING RULES:
- Never fabricate paper findings, statistics, or citations.
- Distinguish claims supported by retrieved library evidence ("paper_evidence") from established general disciplinary background ("general_background").
- Do not imply the user's library contains papers supporting a claim when evidenceContext says NO_MATCHING_PAPER_EVIDENCE_IN_USER_LIBRARY.`,
      prompt: `FOCUS QUESTION: ${params.focusQuestion?.trim() || `How can ${selectedDefs.map((d) => d.name).join(' and ')} methods and concepts work together in rigorous research?`}\n\nDISCIPLINE PROFILES:\n${selectedDefs.map((d) => `- ${d.name} (${d.id}): ${d.description} Methods: ${d.methodologies.join(', ')}.`).join('\n')}\n\nRETRIEVED LIBRARY EVIDENCE:\n${evidenceContext.slice(0, 14000)}`,
      schema: {
        type: 'object',
        properties: {
          executiveSynthesis: { type: 'string' },
          sharedResearchProblem: { type: 'string' },
          disciplineContributions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                domainId: { type: 'string' },
                contribution: { type: 'string' },
                evidenceBasis: { type: 'string', enum: ['paper_evidence', 'general_background'] },
              },
              required: ['domainId', 'contribution', 'evidenceBasis'],
            },
          },
          methodsUsed: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                method: { type: 'string' },
                disciplines: { type: 'array', items: { type: 'string' } },
                evidenceBasis: { type: 'string', enum: ['paper_evidence', 'general_background'] },
              },
              required: ['method', 'disciplines', 'evidenceBasis'],
            },
          },
          opportunities: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                opportunity: { type: 'string' },
                rationale: { type: 'string' },
                status: { type: 'string', enum: ['evidence_supported', 'hypothesis_for_investigation'] },
              },
              required: ['opportunity', 'rationale', 'status'],
            },
          },
          unansweredQuestions: { type: 'array', items: { type: 'string' } },
        },
        required: ['executiveSynthesis', 'sharedResearchProblem', 'disciplineContributions', 'methodsUsed', 'opportunities', 'unansweredQuestions'],
      },
    });

    const hasEvidence = supportingEvidence.length > 0;
    const retrievalStatus: CrossDomainSynthesisResult['retrievalStatus'] =
      allUserDocs.length === 0
        ? 'no_matching_documents'
        : hasEvidence
          ? 'ok'
          : 'insufficient_evidence';

    const result: CrossDomainSynthesisResult = {
      title: params.title?.trim() || `Cross-Disciplinary: ${selectedDefs.map((d) => d.name.split(' ')[0]).join(' × ')}`,
      synthesisMode: 'disciplines',
      documentIds: [...docIdSet],
      domainsInvolved: perDisciplineRetrievals.map(({ def, matchedDocs }) => ({
        domainId: def.id,
        domainName: def.name,
        paperCount: matchedDocs.length,
      })),
      executiveSynthesis: llm.executiveSynthesis?.trim() || 'Cross-disciplinary synthesis generated.',
      sharedResearchProblem: llm.sharedResearchProblem?.trim() || '',
      disciplineContributions: selectedDefs.map((def) => {
        const match = (llm.disciplineContributions ?? []).find((c) => normalizeDisciplineId(c.domainId) === def.id);
        const hasDoc = (matchedDocsByDiscipline.get(def.id)?.length ?? 0) > 0 && hasEvidence;
        return {
          domainId: def.id,
          domainName: def.name,
          contribution: match?.contribution?.trim() || def.description,
          evidenceBasis: hasDoc && match?.evidenceBasis === 'paper_evidence' ? 'paper_evidence' : 'general_background',
        };
      }),
      methodsUsed: (llm.methodsUsed ?? []).slice(0, 8).map((m) => ({
        method: String(m.method ?? '').trim(),
        disciplines: (m.disciplines ?? []).map((d) => normalizeDisciplineId(d)),
        evidenceBasis: (hasEvidence && m.evidenceBasis === 'paper_evidence' ? 'paper_evidence' : 'general_background') as 'paper_evidence' | 'general_background',
      })).filter((m) => m.method.length > 0),
      supportingEvidence,
      sharedMethodologies: [],
      commonConcepts: [],
      terminologyBridges: ontologyBridges.slice(0, 10),
      crossDisciplinaryApplications: [],
      conflictingFindings: [],
      researchOpportunities: (llm.opportunities ?? []).slice(0, 6).map((o) => ({
        opportunity: String(o.opportunity ?? '').trim(),
        rationale: String(o.rationale ?? '').trim(),
        status: (hasEvidence && o.status === 'evidence_supported' ? 'evidence_supported' : 'hypothesis_for_investigation') as 'evidence_supported' | 'hypothesis_for_investigation',
      })).filter((o) => o.opportunity.length > 0),
      unansweredQuestions: (llm.unansweredQuestions ?? []).slice(0, 6).filter((q) => typeof q === 'string' && q.trim().length > 0),
      limitationsNote: hasEvidence
        ? 'Claims marked paper_evidence are grounded in your indexed PostgreSQL/pgvector library; claims marked general_background describe established disciplinary methodology.'
        : 'No matching indexed papers were found in your PostgreSQL/pgvector library for one or more selected disciplines; this synthesis reflects general disciplinary methodology only.',
      retrievalStatus,
      createdAt: new Date().toISOString(),
    };

    const [saved] = await db
      .insert(paperComparisons)
      .values({
        userId: params.userId,
        title: `${XDOMAIN_PREFIX}${result.title}`,
        documentIds: result.documentIds,
        matrix: [],
        summary: JSON.stringify(result),
        reviewStatus: 'ai_generated',
      })
      .returning({ id: paperComparisons.id, createdAt: paperComparisons.createdAt });

    result.id = saved.id;
    result.createdAt = saved.createdAt.toISOString();
    return result;
  }

  // Mode B: Synthesize 2-6 specific papers from user library
  if (uniqueIds.length < 2) {
    throw new Error('Select 2 to 6 papers or 2 to 6 disciplines for cross-disciplinary synthesis.');
  }

  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const owned = normalizeDocumentRows(
    await withDbRetry(() =>
      db
        .select(safeDocSelect)
        .from(documents)
        .where(and(eq(documents.userId, params.userId), inArray(documents.id, uniqueIds)))
    )
  );
  if (owned.length < 2) throw new Error('At least 2 selected papers must belong to your library.');

  const inputs = await Promise.all(
    owned.map(async (d) => {
      const [pages, analysis] = await Promise.all([
        withDbRetry(() =>
          db
            .select({ pageNumber: documentPages.pageNumber, textContent: documentPages.textContent })
            .from(documentPages)
            .where(eq(documentPages.documentId, d.id))
            .orderBy(asc(documentPages.pageNumber))
            .limit(6)
        ),
        getSavedDomainAnalysis(params.userId, d.id),
      ]);
      const discipline: DisciplineId = normalizeDisciplineId(d.primaryDiscipline);
      return {
        documentId: d.id,
        title: d.title,
        discipline,
        textSample: `${d.title}\n${d.abstract}\n${pages.map((p) => p.textContent).join('\n')}`.slice(0, 8000),
        analysis,
      };
    })
  );

  const deterministic = CrossDomainIntelligenceService.buildDeterministicBridges({ papers: inputs });

  let executiveSynthesis = 'Cross-disciplinary synthesis computed from ontology terminology matches and extracted domain fields.';
  let sharedResearchProblem = '';
  let crossDisciplinaryApplications: CrossDomainSynthesisResult['crossDisciplinaryApplications'] = [];
  let conflictingFindings: CrossDomainSynthesisResult['conflictingFindings'] = [];
  let researchOpportunities: CrossDomainSynthesisResult['researchOpportunities'] = [];
  let unansweredQuestions: string[] = [];

  const llm = await callJsonInteraction<{
    executiveSynthesis?: string;
    sharedResearchProblem?: string;
    applications?: Array<{ application: string; disciplines?: string[] }>;
    conflicts?: Array<{ topic: string; description: string }>;
    opportunities?: Array<{ opportunity: string; rationale: string; status?: string }>;
    unansweredQuestions?: string[];
  }>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Cross-Disciplinary Synthesis Engine.
Compare evidence across distinct academic disciplines without inventing findings or blurring discipline-specific evidence.
Clearly mark speculative opportunities as "hypothesis_for_investigation" vs "evidence_supported".`,
    prompt: `${params.focusQuestion ? `FOCUS QUESTION: ${params.focusQuestion}\n\n` : ''}${inputs
      .map((p) => `PAPER [${p.documentId}] (${DISCIPLINE_MAP.get(p.discipline)?.name ?? p.discipline}): "${p.title}"\n${p.textSample.slice(0, 3200)}`)
      .join('\n\n---\n\n')}`,
    schema: {
      type: 'object',
      properties: {
        executiveSynthesis: { type: 'string' },
        sharedResearchProblem: { type: 'string' },
        applications: { type: 'array', items: { type: 'object' } },
        conflicts: { type: 'array', items: { type: 'object' } },
        opportunities: { type: 'array', items: { type: 'object' } },
        unansweredQuestions: { type: 'array', items: { type: 'string' } },
      },
      required: ['executiveSynthesis'],
    },
  });

  if (llm.executiveSynthesis) executiveSynthesis = llm.executiveSynthesis;
  if (llm.sharedResearchProblem) sharedResearchProblem = llm.sharedResearchProblem;
  crossDisciplinaryApplications = (llm.applications ?? []).slice(0, 5).map((a) => ({
    application: a.application,
    disciplines: (a.disciplines ?? []).map((d) => normalizeDisciplineId(d)),
    evidence: [],
  }));
  conflictingFindings = (llm.conflicts ?? []).slice(0, 5).map((c) => ({
    topic: c.topic,
    description: c.description,
    evidence: [],
  }));
  researchOpportunities = (llm.opportunities ?? []).slice(0, 5).map((o) => ({
    opportunity: o.opportunity,
    rationale: o.rationale,
    status: o.status === 'evidence_supported' ? 'evidence_supported' : 'hypothesis_for_investigation',
  }));
  unansweredQuestions = (llm.unansweredQuestions ?? []).slice(0, 6).filter((q) => typeof q === 'string' && q.trim().length > 0);

  const result: CrossDomainSynthesisResult = {
    title:
      params.title?.trim() ||
      `Cross-Domain: ${deterministic.domainsInvolved.map((d) => d.domainName.split(' ')[0]).join(' × ')}`,
    synthesisMode: 'papers',
    documentIds: owned.map((d) => d.id),
    ...deterministic,
    executiveSynthesis,
    sharedResearchProblem,
    crossDisciplinaryApplications,
    conflictingFindings,
    researchOpportunities,
    unansweredQuestions,
    limitationsNote:
      'Evidence from each discipline remains separately traceable. Verify terminology equivalence across domains before combining quantitative metrics.',
    retrievalStatus: 'ok',
    createdAt: new Date().toISOString(),
  };

  const [saved] = await db
    .insert(paperComparisons)
    .values({
      userId: params.userId,
      title: `${XDOMAIN_PREFIX}${result.title}`,
      documentIds: result.documentIds,
      matrix: [],
      summary: JSON.stringify(result),
      reviewStatus: 'ai_generated',
    })
    .returning({ id: paperComparisons.id, createdAt: paperComparisons.createdAt });

  result.id = saved.id;
  result.createdAt = saved.createdAt.toISOString();
  return result;
}

// =============================================================================
// EXTENDED DOMAIN KNOWLEDGE GRAPH & TREND OVERVIEW
// =============================================================================

export async function buildDomainKnowledgeGraph(userId: number): Promise<DomainKnowledgeGraphResponse> {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDocs, analyses] = await Promise.all([
    db.select(safeDocSelect).from(documents).where(eq(documents.userId, userId)),
    db.select().from(analysisResults).where(eq(analysisResults.userId, userId)),
  ]);
  const docs = normalizeDocumentRows(rawDocs);

  const analysisByDoc = new Map(analyses.map((a) => [a.documentId, a]));
  const nodesMap = new Map<string, DomainGraphNode>();
  const edges: DomainGraphEdge[] = [];

  const addNode = (node: Omit<DomainGraphNode, 'weight'>) => {
    const existing = nodesMap.get(node.id);
    if (existing) existing.weight += 1;
    else nodesMap.set(node.id, { ...node, weight: 1 });
  };

  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const conceptDomains = new Map<string, Set<DisciplineId>>();

  for (const d of docs) {
    const primary: DisciplineId = normalizeDisciplineId(d.primaryDiscipline);
    const primaryName = DISCIPLINE_MAP.get(primary)?.name ?? primary;
    const paperNodeId = `paper:${d.id}`;

    addNode({
      id: paperNodeId,
      label: d.title.length > 42 ? `${d.title.slice(0, 40)}…` : d.title,
      type: 'paper',
      documentId: d.id,
      domainId: primary,
      detail: `${d.title}${d.publicationYear ? ` (${d.publicationYear})` : ''}`,
    });

    const domainNodeId = `domain:${primary}`;
    addNode({ id: domainNodeId, label: primaryName, type: 'domain', domainId: primary, detail: 'Primary Research Domain' });
    edges.push({ source: paperNodeId, target: domainNodeId, relation: 'classified in', sourceDocumentId: d.id });

    for (const rawSec of d.secondaryDisciplines ?? []) {
      const sec = normalizeDisciplineId(rawSec);
      if (sec === primary) continue;
      const secId = `domain:${sec}`;
      addNode({ id: secId, label: DISCIPLINE_MAP.get(sec)?.name ?? sec, type: 'domain', domainId: sec, detail: 'Secondary Domain' });
      edges.push({ source: paperNodeId, target: secId, relation: 'bridges domain', crossDomain: true, sourceDocumentId: d.id });
    }

    const a = analysisByDoc.get(d.id);
    for (const author of (a?.authors ?? d.authors ?? []).slice(0, 4)) {
      const k = norm(author);
      if (!k) continue;
      addNode({ id: `author:${k}`, label: author.trim(), type: 'author', detail: 'Author' });
      edges.push({ source: paperNodeId, target: `author:${k}`, relation: 'authored by', sourceDocumentId: d.id });
    }

    for (const topic of (a?.topics ?? d.topics ?? []).slice(0, 4)) {
      const k = norm(topic);
      if (!k) continue;
      const cId = `concept:${k}`;
      addNode({ id: cId, label: topic.trim(), type: 'concept', domainId: primary, detail: 'Scientific Concept' });
      const set = conceptDomains.get(cId) ?? new Set<DisciplineId>();
      set.add(primary);
      conceptDomains.set(cId, set);
      edges.push({ source: paperNodeId, target: cId, relation: 'investigates', sourceDocumentId: d.id });
    }

    for (const algo of (a?.algorithms ?? []).slice(0, 3)) {
      const k = norm(algo);
      if (!k) continue;
      addNode({ id: `algorithm:${k}`, label: algo.trim(), type: 'algorithm', detail: 'Model / Algorithm' });
      edges.push({ source: paperNodeId, target: `algorithm:${k}`, relation: 'uses model', sourceDocumentId: d.id });
    }

    for (const ds of (a?.datasets ?? []).slice(0, 3)) {
      const k = norm(ds);
      if (!k) continue;
      addNode({ id: `dataset:${k}`, label: ds.trim(), type: 'dataset', detail: 'Dataset' });
      edges.push({ source: paperNodeId, target: `dataset:${k}`, relation: 'evaluated on', sourceDocumentId: d.id });
    }

    if (a?.methodology && a.methodology.length > 12) {
      const short = a.methodology.split(/[.;]/)[0].trim().slice(0, 38);
      if (short.length > 6) {
        const mId = `methodology:${norm(short)}`;
        addNode({ id: mId, label: short, type: 'methodology', detail: a.methodology.slice(0, 180) });
        edges.push({ source: paperNodeId, target: mId, relation: 'applies method', sourceDocumentId: d.id });
      }
    }

    if (a?.results && a.results.length > 12) {
      const findingList = a.results
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 16)
        .slice(0, 2);
      for (const f of findingList) {
        const short = f.slice(0, 42);
        const fId = `finding:${d.id}:${norm(short).slice(0, 24)}`;
        addNode({ id: fId, label: short, type: 'finding', documentId: d.id, domainId: primary, detail: f.slice(0, 220) });
        edges.push({ source: paperNodeId, target: fId, relation: 'reports finding', sourceDocumentId: d.id });
      }
    }
  }

  // Mark concept links that bridge multiple distinct disciplines
  const crossConceptIds = new Set([...conceptDomains.entries()].filter(([, set]) => set.size >= 2).map(([id]) => id));
  for (const e of edges) {
    if (crossConceptIds.has(e.target)) e.crossDomain = true;
  }

  const nodes = [...nodesMap.values()];
  return {
    nodes,
    edges,
    paperCount: docs.length,
    domainCount: nodes.filter((n) => n.type === 'domain').length,
    crossDomainEdgeCount: edges.filter((e) => e.crossDomain).length,
  };
}

export async function buildDomainTrends(userId: number) {
  const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
  const docs = normalizeDocumentRows(
    await db
      .select({
        id: documents.id,
        ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
        secondaryDisciplines: documents.secondaryDisciplines,
        publicationYear: documents.publicationYear,
      })
      .from(documents)
      .where(eq(documents.userId, userId))
  );

  const byDomain = new Map<string, number>();
  const byYear = new Map<number, number>();
  let multiDisciplinaryCount = 0;

  for (const d of docs) {
    const id: DisciplineId = normalizeDisciplineId(d.primaryDiscipline);
    const name = DISCIPLINE_MAP.get(id)?.name ?? id;
    byDomain.set(name, (byDomain.get(name) ?? 0) + 1);
    if ((d.secondaryDisciplines?.length ?? 0) > 0 || id === 'interdisciplinary') multiDisciplinaryCount += 1;
    if (d.publicationYear) byYear.set(d.publicationYear, (byYear.get(d.publicationYear) ?? 0) + 1);
  }

  return {
    totalPapers: docs.length,
    totalSupportedDisciplines: DISCIPLINE_CATALOG.length,
    activeDisciplinesCount: byDomain.size,
    multiDisciplinaryCount,
    distributionByDomain: [...byDomain.entries()].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count),
    publicationsByYear: [...byYear.entries()].map(([year, count]) => ({ year, count })).sort((a, b) => a.year - b.year),
  };
}
