import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  documentPages,
  documents,
  paperComparisons,
  savedInsights,
} from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import { dashboardCache } from '../perf/cache.ts';
import { validateGroundedAnswer } from '../rag/orchestrator.ts';
import { hybridRetrieve } from '../rag/retriever.ts';
import { getAvailableDashboardColumns } from '../routes.ts';
import { AlgorithmClassificationService } from './algorithmClassificationService.ts';
import { ArchitectureExtractionService } from './architectureExtractionService.ts';
import { DatasetAnalysisService } from './datasetAnalysisService.ts';
import { ExperimentAnalysisService } from './experimentAnalysisService.ts';
import { HyperparameterExtractionService } from './hyperparameterExtractionService.ts';
import { MetricNormalizationService } from './metricNormalizationService.ts';
import { ModelComparisonService } from './modelComparisonService.ts';
import { ReproducibilityAssessmentService } from './reproducibilityAssessmentService.ts';
import {
  ExperimentalAnalysisSchema,
  ExtractedAlgorithmSchema,
  ExtractedArchitectureSchema,
  ExtractedDatasetSchema,
  ExtractedHyperparameterSchema,
  MlIntelligenceProfileSchema,
  NormalizedMetricSchema,
  type MlCitation,
  type MlIntelligenceProfile,
  type ModelComparisonResult,
} from './types.ts';

const INSIGHT_CATEGORY = 'ml_intelligence_profile';
const COMP_PREFIX = 'MLCOMP::';

const RawMlExtractionSchema = z.object({
  isMlFocusedPaper: z.boolean().default(true),
  domainScopeNote: z.string().max(400).default(''),
  summary: z.string().max(1200).default(''),
  architectures: z.array(ExtractedArchitectureSchema).max(12).default([]),
  algorithms: z.array(ExtractedAlgorithmSchema).max(14).default([]),
  datasets: z.array(ExtractedDatasetSchema).max(8).default([]),
  hyperparameters: z.array(ExtractedHyperparameterSchema).max(24).default([]),
  experiments: ExperimentalAnalysisSchema.default({
    experimentalDesign: 'Not reported',
    baselineModels: [],
    proposedModels: [],
    evaluationMethodology: 'Not reported',
    ablationStudies: [],
    validationStrategy: 'Not reported',
    statisticalReporting: 'Not reported',
    computationalEnvironment: null,
    hardwareInfo: null,
    randomSeedInfo: null,
    codeRepository: null,
    keyFindings: [],
  }),
  metrics: z.array(NormalizedMetricSchema).max(30).default([]),
});

export async function getSavedMlProfile(
  userId: number,
  documentId: number
): Promise<MlIntelligenceProfile | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, INSIGHT_CATEGORY)
      )
    )
    .orderBy(desc(savedInsights.createdAt))
    .limit(1);

  if (!row) return null;
  try {
    const parsed = MlIntelligenceProfileSchema.safeParse(JSON.parse(row.content));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function analyzePaperMlIntelligence(params: {
  userId: number;
  documentId: number;
  force?: boolean;
}): Promise<{ profile: MlIntelligenceProfile; cached: boolean }> {
  const { userId, documentId, force = false } = params;

  const cols = await getAvailableDashboardColumns();
  const hasPrimaryDiscipline = cols.has('documents.primary_discipline');
  const docSelect = {
    id: documents.id,
    title: documents.title,
    authors: documents.authors,
    publicationYear: documents.publicationYear,
    status: documents.status,
    pageCount: documents.pageCount,
    ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
  };

  const [rawDoc] = await db
    .select(docSelect)
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);

  if (!rawDoc) {
    throw new Error('Document not found or access denied.');
  }

  const doc = {
    ...rawDoc,
    primaryDiscipline:
      typeof (rawDoc as { primaryDiscipline?: unknown }).primaryDiscipline === 'string'
        ? (rawDoc as { primaryDiscipline: string }).primaryDiscipline
        : 'interdisciplinary',
  };

  if (!force) {
    const existing = await getSavedMlProfile(userId, documentId);
    if (existing) return { profile: existing, cached: true };
  }

  const [pages, analysisRows, ragChunks] = await Promise.all([
    db
      .select({
        pageNumber: documentPages.pageNumber,
        textContent: documentPages.textContent,
      })
      .from(documentPages)
      .where(eq(documentPages.documentId, documentId))
      .orderBy(asc(documentPages.pageNumber)),
    db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
      .limit(1),
    hybridRetrieve({
      userId,
      documentIds: [documentId],
      query:
        'neural network architecture model algorithm dataset split preprocessing hyperparameter learning rate batch size epochs optimizer loss accuracy F1 AUC RMSE MAE silhouette ablation hardware GPU seed GitHub',
      topK: 10,
      includeParentContext: false,
    }).catch(() => null),
  ]);

  if (pages.length === 0) {
    throw new Error('No extracted pages exist for this document. Reprocess the PDF first.');
  }

  const validPages = new Set(pages.map((p) => p.pageNumber));
  const rawPageText = pages.map((p) => p.textContent).join('\n');

  // Deterministic pre-scan across all pages for grounded candidate hints
  const archHints = ArchitectureExtractionService.detectCandidatesFromPages(pages);
  const algoHints = AlgorithmClassificationService.detectCandidatesFromPages(pages);
  const hpHints = HyperparameterExtractionService.extractRegexHints(pages);

  const analysis = analysisRows[0];
  const excerptParts: string[] = [];
  if (analysis) {
    excerptParts.push(
      `EXISTING ANALYSIS SUMMARY:\nTitle: ${analysis.title}\nAbstract: ${analysis.abstract.slice(0, 600)}\nMethodology: ${analysis.methodology.slice(0, 900)}\nAlgorithms: ${(analysis.algorithms ?? []).join(', ')}\nDatasets: ${(analysis.datasets ?? []).join(', ')}\nExperimental Setup: ${analysis.experimentalSetup.slice(0, 700)}\nResults: ${analysis.results.slice(0, 900)}\nLimitations: ${(analysis.limitations ?? []).join(' | ').slice(0, 500)}`
    );
  }
  if (ragChunks && ragChunks.chunks.length > 0) {
    excerptParts.push(
      `RAG V2 RETRIEVED EVIDENCE PASSAGES:\n${ragChunks.chunks
        .map((c) => `[Page ${c.pageNumber} | ${c.sectionName}]\n${c.content.slice(0, 1200)}`)
        .join('\n\n')}`
    );
  } else {
    // Include representative pages when chunks aren't indexed yet
    excerptParts.push(
      pages
        .slice(0, 10)
        .map((p) => `[Page ${p.pageNumber}]\n${p.textContent.slice(0, 1500)}`)
        .join('\n\n')
    );
  }

  const hintsBlock = [
    `DETERMINISTIC ARCHITECTURE HINTS: ${archHints.map((h) => `${h.name} (p.${h.pages.join(',')})`).join(' | ') || 'None detected'}`,
    `DETERMINISTIC ALGORITHM HINTS: ${algoHints.map((h) => `${h.name} (p.${h.pages.join(',')})`).join(' | ') || 'None detected'}`,
    `DETERMINISTIC HYPERPARAMETER HINTS: ${hpHints.map((h) => `${h.label}=${h.value} (p.${h.pageNumber})`).join(' | ') || 'None detected'}`,
  ].join('\n');

  const raw = await callJsonInteraction<Record<string, unknown>>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are the Deep Learning & Machine Learning Intelligence Engine for NAROKA MIND.
Extract ONLY facts explicitly supported by the provided paper pages and passages.

STRICT SCIENTIFIC INTEGRITY RULES:
- NEVER invent missing layers, input/output dimensions, hyperparameters, datasets, splits, metrics, hardware, seeds, or GitHub URLs.
- If a detail is not explicitly reported, use null, empty array, or "Not reported" / origin: "unavailable".
- Distinguish reported hyperparameters (origin: "reported") from anything inferred (origin: "inferred") or unavailable (origin: "unavailable").
- Distinguish reported metrics (origin: "reported") from calculated (origin: "calculated") or unavailable.
- Preserve REAL page numbers ONLY from the provided [Page N] headers.
- If the paper is NOT primarily ML/DL (e.g. biology, clinical review, physics), set isMlFocusedPaper: false and still extract any ML/statistical/computational modeling elements honestly without forcing irrelevant architectures.
- Valid architectureId values: ann, cnn, rnn, lstm_gru, transformer, vit, gan, vae, gnn, autoencoder, diffusion, transfer_learning, self_supervised, reinforcement_learning.
- Valid algorithmId values: linear_regression, logistic_regression, decision_tree, random_forest, svm, knn, naive_bayes, gradient_boosting, xgboost, lightgbm, catboost, k_means, hierarchical_clustering, dbscan, pca, association_rules, ensemble_learning.
- Valid metric family values: classification, regression, clustering, nlp, segmentation_vision, other.`,
    prompt: `${hintsBlock}\n\nPAPER: "${doc.title}"\n\n${excerptParts.join('\n\n').slice(0, 28000)}`,
    schema: {
      type: 'object',
      properties: {
        isMlFocusedPaper: { type: 'boolean' },
        domainScopeNote: { type: 'string' },
        summary: { type: 'string' },
        architectures: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              architectureId: { type: 'string' },
              architectureName: { type: 'string' },
              coreComponents: { type: 'array', items: { type: 'string' } },
              modelConfiguration: { type: 'string' },
              inputDimensions: { type: 'string', nullable: true },
              outputDimensions: { type: 'string', nullable: true },
              layerInformation: { type: 'string', nullable: true },
              trainingMethodology: { type: 'string' },
              applicationDomain: { type: 'string' },
              advantagesReported: { type: 'array', items: { type: 'string' } },
              limitationsReported: { type: 'array', items: { type: 'string' } },
              missingDetails: { type: 'array', items: { type: 'string' } },
              sourcePages: { type: 'array', items: { type: 'integer' } },
              evidenceQuote: { type: 'string' },
            },
            required: ['architectureId', 'architectureName'],
          },
        },
        algorithms: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              algorithmId: { type: 'string' },
              algorithmName: { type: 'string' },
              role: { type: 'string' },
              configuration: { type: 'string' },
              selectionRationale: { type: 'string', nullable: true },
              rationaleStatus: { type: 'string' },
              sourcePages: { type: 'array', items: { type: 'integer' } },
              evidenceQuote: { type: 'string' },
            },
            required: ['algorithmId', 'algorithmName'],
          },
        },
        datasets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              source: { type: 'string', nullable: true },
              size: { type: 'string', nullable: true },
              numFeatures: { type: 'string', nullable: true },
              numClasses: { type: 'string', nullable: true },
              dataModality: { type: 'string' },
              splits: {
                type: 'object',
                properties: {
                  train: { type: 'string', nullable: true },
                  validation: { type: 'string', nullable: true },
                  test: { type: 'string', nullable: true },
                  strategy: { type: 'string', nullable: true },
                },
              },
              preprocessing: { type: 'array', items: { type: 'string' } },
              augmentation: { type: 'array', items: { type: 'string' } },
              availabilityStatus: { type: 'string' },
              sourcePages: { type: 'array', items: { type: 'integer' } },
              evidenceQuote: { type: 'string' },
            },
            required: ['name'],
          },
        },
        hyperparameters: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              modelName: { type: 'string' },
              parameterKey: { type: 'string' },
              parameterLabel: { type: 'string' },
              value: { type: 'string', nullable: true },
              origin: { type: 'string' },
              notes: { type: 'string' },
              sourcePages: { type: 'array', items: { type: 'integer' } },
            },
            required: ['parameterKey', 'parameterLabel', 'origin'],
          },
        },
        experiments: {
          type: 'object',
          properties: {
            experimentalDesign: { type: 'string' },
            baselineModels: { type: 'array', items: { type: 'string' } },
            proposedModels: { type: 'array', items: { type: 'string' } },
            evaluationMethodology: { type: 'string' },
            ablationStudies: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  description: { type: 'string' },
                  outcome: { type: 'string' },
                  sourcePages: { type: 'array', items: { type: 'integer' } },
                },
                required: ['description', 'outcome'],
              },
            },
            validationStrategy: { type: 'string' },
            statisticalReporting: { type: 'string' },
            computationalEnvironment: { type: 'string', nullable: true },
            hardwareInfo: { type: 'string', nullable: true },
            randomSeedInfo: { type: 'string', nullable: true },
            codeRepository: { type: 'string', nullable: true },
            keyFindings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  finding: { type: 'string' },
                  sourcePages: { type: 'array', items: { type: 'integer' } },
                },
                required: ['finding'],
              },
            },
          },
        },
        metrics: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              modelName: { type: 'string' },
              metricKey: { type: 'string' },
              metricLabel: { type: 'string' },
              family: { type: 'string' },
              rawValue: { type: 'string', nullable: true },
              numericValue: { type: 'number', nullable: true },
              unit: { type: 'string' },
              higherIsBetter: { type: 'boolean', nullable: true },
              origin: { type: 'string' },
              datasetName: { type: 'string' },
              experimentalCondition: { type: 'string' },
              sourcePages: { type: 'array', items: { type: 'integer' } },
            },
            required: ['metricKey', 'metricLabel', 'family'],
          },
        },
      },
      required: ['isMlFocusedPaper', 'summary'],
    },
  });

  const parseArrayItems = <T>(input: unknown, itemSchema: z.ZodType<T>, max: number): T[] => {
    if (!Array.isArray(input)) return [];
    const out: T[] = [];
    for (const item of input) {
      if (out.length >= max) break;
      const res = itemSchema.safeParse(item);
      if (res.success) out.push(res.data);
    }
    return out;
  };

  const fullParsed = RawMlExtractionSchema.safeParse(raw);
  const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const expParsed = ExperimentalAnalysisSchema.safeParse(rawObj.experiments);
  const safeRaw = fullParsed.success
    ? fullParsed.data
    : {
        isMlFocusedPaper:
          typeof rawObj.isMlFocusedPaper === 'boolean'
            ? rawObj.isMlFocusedPaper
            : archHints.length > 0 || algoHints.length > 0,
        domainScopeNote:
          typeof rawObj.domainScopeNote === 'string' ? rawObj.domainScopeNote.slice(0, 400) : '',
        summary:
          typeof rawObj.summary === 'string' && rawObj.summary.trim().length > 0
            ? rawObj.summary.slice(0, 1200)
            : 'Structured ML extraction completed with partial normalization.',
        architectures: parseArrayItems(rawObj.architectures, ExtractedArchitectureSchema, 12),
        algorithms: parseArrayItems(rawObj.algorithms, ExtractedAlgorithmSchema, 14),
        datasets: parseArrayItems(
          Array.isArray(rawObj.datasets)
            ? rawObj.datasets.map((d) =>
                d && typeof d === 'object'
                  ? { splits: { train: null, validation: null, test: null, strategy: null }, ...(d as Record<string, unknown>) }
                  : d
              )
            : [],
          ExtractedDatasetSchema,
          8
        ),
        hyperparameters: parseArrayItems(rawObj.hyperparameters, ExtractedHyperparameterSchema, 24),
        experiments: expParsed.success
          ? expParsed.data
          : ExperimentalAnalysisSchema.parse({}),
        metrics: parseArrayItems(rawObj.metrics, NormalizedMetricSchema, 30),
      };

  const architectures = ArchitectureExtractionService.normalize(safeRaw.architectures, validPages);
  const algorithms = AlgorithmClassificationService.normalize(safeRaw.algorithms, validPages);
  const datasets = DatasetAnalysisService.normalize(safeRaw.datasets, validPages);
  const hyperparameters = HyperparameterExtractionService.normalize(safeRaw.hyperparameters, validPages, true);
  const experiments = ExperimentAnalysisService.normalize(safeRaw.experiments, validPages);
  const metrics = MetricNormalizationService.normalize(safeRaw.metrics, validPages);
  const reproducibility = ReproducibilityAssessmentService.assess({
    architectures,
    datasets,
    hyperparameters,
    experiments,
    rawPageText,
  });

  const citedPages = new Set<number>([
    ...architectures.flatMap((a) => a.sourcePages),
    ...algorithms.flatMap((a) => a.sourcePages),
    ...datasets.flatMap((d) => d.sourcePages),
    ...metrics.flatMap((m) => m.sourcePages),
    ...experiments.keyFindings.flatMap((f) => f.sourcePages),
  ]);
  const sourceCitations: MlCitation[] = [...citedPages]
    .sort((a, b) => a - b)
    .slice(0, 20)
    .map((p) => ({
      documentId,
      pageNumber: p,
      section: 'Extracted ML/DL Evidence',
      quote: pages.find((pg) => pg.pageNumber === p)?.textContent.slice(0, 220).replace(/\s+/g, ' ').trim() ?? '',
    }));

  const profile: MlIntelligenceProfile = MlIntelligenceProfileSchema.parse({
    schemaVersion: '1.0',
    documentId,
    documentTitle: doc.title,
    authors: doc.authors ?? [],
    publicationYear: doc.publicationYear ?? null,
    primaryDiscipline: doc.primaryDiscipline,
    isMlFocusedPaper: safeRaw.isMlFocusedPaper,
    domainScopeNote: safeRaw.domainScopeNote,
    summary: safeRaw.summary,
    architectures,
    algorithms,
    datasets,
    hyperparameters,
    experiments,
    metrics,
    reproducibility,
    sourceCitations,
    ragEngineUsed: ragChunks && ragChunks.chunks.length > 0 ? 'rag_v2_hybrid_rrf' : 'full_page_fallback',
    modelUsed: 'gemini-helium',
    extractedAt: new Date().toISOString(),
  });

  // Persist inside existing `saved_insights` (replace previous profile for this user+doc)
  await db
    .delete(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.documentId, documentId),
        eq(savedInsights.category, INSIGHT_CATEGORY)
      )
    );

  await db.insert(savedInsights).values({
    userId,
    documentId,
    title: `ML Profile: ${doc.title.slice(0, 140)}`,
    content: JSON.stringify(profile),
    category: INSIGHT_CATEGORY,
    sourceRef: 'ml_v1',
  });

  await db
    .insert(activityLogs)
    .values({
      userId,
      actionType: 'ml_intelligence_completed',
      description: `Extracted ML/DL profile (${architectures.length} architectures, ${algorithms.length} algorithms, ${metrics.length} metrics) for "${doc.title}"`,
      documentId,
    })
    .catch(() => {});

  dashboardCache.invalidateUser(userId);
  return { profile, cached: false };
}

export async function comparePaperModels(params: {
  userId: number;
  documentIds: number[];
  title?: string;
}): Promise<ModelComparisonResult> {
  const uniqueIds = [...new Set(params.documentIds)].filter((n) => Number.isInteger(n) && n > 0).slice(0, 6);
  if (uniqueIds.length < 2) {
    throw new Error('Select at least 2 papers to compare ML models.');
  }

  const owned = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.userId, params.userId), inArray(documents.id, uniqueIds)));
  if (owned.length < 2) {
    throw new Error('At least 2 selected papers must belong to your library.');
  }

  const profiles: MlIntelligenceProfile[] = [];
  for (const d of owned) {
    const { profile } = await analyzePaperMlIntelligence({
      userId: params.userId,
      documentId: d.id,
      force: false,
    });
    profiles.push(profile);
  }

  const result = ModelComparisonService.compare(profiles, params.title);

  const [saved] = await db
    .insert(paperComparisons)
    .values({
      userId: params.userId,
      title: `${COMP_PREFIX}${result.title}`,
      documentIds: result.documentIds,
      matrix: [],
      summary: JSON.stringify(result),
      reviewStatus: 'ai_generated',
    })
    .returning({ id: paperComparisons.id, createdAt: paperComparisons.createdAt });

  result.id = saved.id;
  result.createdAt = saved.createdAt.toISOString();
  dashboardCache.invalidateUser(params.userId);
  return result;
}

export async function listMlComparisons(userId: number): Promise<ModelComparisonResult[]> {
  const rows = await db
    .select()
    .from(paperComparisons)
    .where(eq(paperComparisons.userId, userId))
    .orderBy(desc(paperComparisons.createdAt))
    .limit(40);

  const out: ModelComparisonResult[] = [];
  for (const row of rows) {
    if (!row.title.startsWith(COMP_PREFIX)) continue;
    try {
      const parsed = JSON.parse(row.summary) as ModelComparisonResult;
      out.push({ ...parsed, id: row.id, createdAt: row.createdAt.toISOString() });
    } catch {
      // ignore malformed rows
    }
  }
  return out.slice(0, 12);
}

/**
 * Evidence-linked AI Research Explainer reusing Stage 2 RAG v2 `hybridRetrieve()`
 * and `validateGroundedAnswer()` + the extracted ML Intelligence profile.
 */
export async function askMlResearchExplainer(params: {
  userId: number;
  documentId: number;
  question: string;
}) {
  const [doc] = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  if (!doc) {
    throw new Error('Document not found or access denied.');
  }

  const [profile, retrieval] = await Promise.all([
    getSavedMlProfile(params.userId, params.documentId),
    hybridRetrieve({
      userId: params.userId,
      documentIds: [params.documentId],
      query: params.question,
      topK: 6,
      includeParentContext: true,
    }),
  ]);

  const sourcesText = retrieval.chunks
    .map(
      (c, idx) =>
        `[SOURCE ${idx + 1} | Page ${c.pageNumber} | ${c.sectionName}]\n${(c.parentContent ?? c.content).slice(0, 1300)}`
    )
    .join('\n\n');

  const profileNote = profile
    ? `\nEXTRACTED ML PROFILE SUMMARY:\nArchitectures: ${profile.architectures.map((a) => a.architectureName).join(', ') || 'None'}\nAlgorithms: ${profile.algorithms.map((a) => a.algorithmName).join(', ') || 'None'}\nDatasets: ${profile.datasets.map((d) => d.name).join(', ') || 'None'}\nReproducibility: ${profile.reproducibility.classification} (${profile.reproducibility.documentedCount}/${profile.reproducibility.totalCriteria})`
    : '';

  const llmRes = await callJsonInteraction<{ answer: string; followUps?: string[] }>({
    task: 'normal_explanation',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Deep Learning & ML Research Explainer.
Answer strictly from the provided [SOURCE N] excerpts and extracted ML profile summary.
Cite every factual claim inline as [SOURCE N].
Separate explicitly reported evidence from interpretation.
Never invent unreported hyperparameters, metrics, hardware, or repositories.
If evidence is missing for reproducibility or comparison fairness, state that explicitly.`,
    prompt: `PAPER: "${doc.title}"${profileNote}\n\nSOURCES:\n${sourcesText || '(No matching chunks retrieved.)'}\n\nQUESTION: ${params.question}`,
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        followUps: { type: 'array', items: { type: 'string' } },
      },
      required: ['answer'],
    },
  });

  const validation = validateGroundedAnswer(llmRes.answer ?? '', retrieval.chunks);
  const citations = validation.validSourceNumbers.map((num) => {
    const c = retrieval.chunks[num - 1];
    return {
      sourceNumber: num,
      documentId: c.documentId,
      title: c.title,
      pageNumber: c.pageNumber,
      sectionName: c.sectionName,
      excerpt: c.content.slice(0, 260),
    };
  });

  return {
    answer: validation.cleanedAnswer,
    citations,
    validation: validation.report,
    followUps: llmRes.followUps ?? [
      'Which baseline models were evaluated?',
      'What information is missing for full reproducibility?',
    ],
  };
}
