import { z } from 'zod';

// =============================================================================
// CANONICAL ENUMS & SOURCE CITATION
// =============================================================================

export const DL_ARCHITECTURE_IDS = [
  'ann',
  'cnn',
  'rnn',
  'lstm_gru',
  'transformer',
  'vit',
  'gan',
  'vae',
  'gnn',
  'autoencoder',
  'diffusion',
  'transfer_learning',
  'self_supervised',
  'reinforcement_learning',
] as const;

export type DlArchitectureId = (typeof DL_ARCHITECTURE_IDS)[number];

export const ML_ALGORITHM_IDS = [
  'linear_regression',
  'logistic_regression',
  'decision_tree',
  'random_forest',
  'svm',
  'knn',
  'naive_bayes',
  'gradient_boosting',
  'xgboost',
  'lightgbm',
  'catboost',
  'k_means',
  'hierarchical_clustering',
  'dbscan',
  'pca',
  'association_rules',
  'ensemble_learning',
] as const;

export type MlAlgorithmId = (typeof ML_ALGORITHM_IDS)[number];

export type MetricFamily =
  | 'classification'
  | 'regression'
  | 'clustering'
  | 'nlp'
  | 'segmentation_vision'
  | 'other';

export type ValueOrigin = 'reported' | 'inferred' | 'calculated' | 'unavailable';

export type ReproducibilityClass =
  | 'sufficiently_documented'
  | 'partially_documented'
  | 'insufficiently_documented'
  | 'not_reported';

export const MlCitationSchema = z.object({
  documentId: z.number().int().positive(),
  pageNumber: z.number().int().positive().nullable(),
  section: z.string().max(120).default('Document Body'),
  quote: z.string().max(500).default(''),
});

export type MlCitation = z.infer<typeof MlCitationSchema>;

// =============================================================================
// MODULE 1: DEEP LEARNING ARCHITECTURE INTELLIGENCE
// =============================================================================

export const ExtractedArchitectureSchema = z.object({
  architectureId: z.enum(DL_ARCHITECTURE_IDS),
  architectureName: z.string().min(2).max(160),
  coreComponents: z.array(z.string().max(200)).default([]),
  modelConfiguration: z.string().max(600).default('Not reported'),
  inputDimensions: z.string().max(160).nullable().default(null),
  outputDimensions: z.string().max(160).nullable().default(null),
  layerInformation: z.string().max(500).nullable().default(null),
  trainingMethodology: z.string().max(500).default('Not reported'),
  applicationDomain: z.string().max(200).default('General'),
  advantagesReported: z.array(z.string().max(300)).default([]),
  limitationsReported: z.array(z.string().max(300)).default([]),
  missingDetails: z.array(z.string().max(200)).default([]),
  sourcePages: z.array(z.number().int().positive()).default([]),
  evidenceQuote: z.string().max(500).default(''),
});

export type ExtractedArchitecture = z.infer<typeof ExtractedArchitectureSchema>;

// =============================================================================
// MODULE 2: MACHINE LEARNING ALGORITHM INTELLIGENCE
// =============================================================================

export const ExtractedAlgorithmSchema = z.object({
  algorithmId: z.enum(ML_ALGORITHM_IDS),
  algorithmName: z.string().min(2).max(160),
  role: z.enum(['proposed', 'baseline', 'hybrid_component', 'feature_reduction', 'mentioned']).default('mentioned'),
  configuration: z.string().max(500).default('Not reported'),
  selectionRationale: z.string().max(500).nullable().default(null),
  rationaleStatus: z.enum(['reported', 'insufficient_evidence']).default('insufficient_evidence'),
  sourcePages: z.array(z.number().int().positive()).default([]),
  evidenceQuote: z.string().max(500).default(''),
});

export type ExtractedAlgorithm = z.infer<typeof ExtractedAlgorithmSchema>;

// =============================================================================
// MODULE 3: DATASET INTELLIGENCE
// =============================================================================

export const ExtractedDatasetSchema = z.object({
  name: z.string().min(2).max(200),
  source: z.string().max(300).nullable().default(null),
  size: z.string().max(200).nullable().default(null),
  numFeatures: z.string().max(120).nullable().default(null),
  numClasses: z.string().max(120).nullable().default(null),
  dataModality: z.string().max(160).default('Not reported'),
  splits: z.object({
    train: z.string().max(100).nullable().default(null),
    validation: z.string().max(100).nullable().default(null),
    test: z.string().max(100).nullable().default(null),
    strategy: z.string().max(200).nullable().default(null),
  }),
  preprocessing: z.array(z.string().max(200)).default([]),
  augmentation: z.array(z.string().max(200)).default([]),
  missingValueHandling: z.string().max(240).nullable().default(null),
  classImbalanceHandling: z.string().max(240).nullable().default(null),
  limitations: z.array(z.string().max(300)).default([]),
  missingMetadataFields: z.array(z.string().max(100)).default([]),
  availabilityStatus: z.enum(['public', 'restricted', 'private', 'not_reported']).default('not_reported'),
  sourcePages: z.array(z.number().int().positive()).default([]),
  evidenceQuote: z.string().max(500).default(''),
});

export type ExtractedDataset = z.infer<typeof ExtractedDatasetSchema>;

// =============================================================================
// MODULE 4: HYPERPARAMETER INTELLIGENCE
// =============================================================================

export const ExtractedHyperparameterSchema = z.object({
  modelName: z.string().max(160).default('Primary Model'),
  parameterKey: z.string().min(2).max(120),
  parameterLabel: z.string().min(2).max(140),
  value: z.string().max(200).nullable().default(null),
  origin: z.enum(['reported', 'inferred', 'unavailable']).default('unavailable'),
  notes: z.string().max(300).default(''),
  sourcePages: z.array(z.number().int().positive()).default([]),
});

export type ExtractedHyperparameter = z.infer<typeof ExtractedHyperparameterSchema>;

// =============================================================================
// MODULE 5: EXPERIMENTAL ANALYSIS ENGINE
// =============================================================================

export const ExperimentalAnalysisSchema = z.object({
  experimentalDesign: z.string().max(800).default('Not reported'),
  baselineModels: z.array(z.string().max(160)).default([]),
  proposedModels: z.array(z.string().max(160)).default([]),
  evaluationMethodology: z.string().max(600).default('Not reported'),
  ablationStudies: z.array(z.object({
    description: z.string().max(400),
    outcome: z.string().max(400),
    sourcePages: z.array(z.number().int().positive()).default([]),
  })).default([]),
  validationStrategy: z.string().max(300).default('Not reported'),
  statisticalReporting: z.string().max(500).default('Not reported'),
  computationalEnvironment: z.string().max(400).nullable().default(null),
  hardwareInfo: z.string().max(400).nullable().default(null),
  randomSeedInfo: z.string().max(200).nullable().default(null),
  codeRepository: z.string().max(300).nullable().default(null),
  keyFindings: z.array(z.object({
    finding: z.string().max(450),
    sourcePages: z.array(z.number().int().positive()).default([]),
  })).default([]),
});

export type ExperimentalAnalysis = z.infer<typeof ExperimentalAnalysisSchema>;

// =============================================================================
// MODULE 6: PERFORMANCE METRICS INTELLIGENCE
// =============================================================================

export const NormalizedMetricSchema = z.object({
  modelName: z.string().max(160).default('Primary Model'),
  metricKey: z.string().min(1).max(80),
  metricLabel: z.string().min(1).max(100),
  family: z.enum(['classification', 'regression', 'clustering', 'nlp', 'segmentation_vision', 'other']),
  rawValue: z.string().max(80).nullable().default(null),
  numericValue: z.number().finite().nullable().default(null),
  unit: z.enum(['ratio_0_1', 'percent', 'raw', 'none']).default('raw'),
  higherIsBetter: z.boolean().nullable().default(true),
  origin: z.enum(['reported', 'calculated', 'unavailable']).default('reported'),
  datasetName: z.string().max(160).default('Not specified'),
  experimentalCondition: z.string().max(240).default('Default reported split'),
  sourcePages: z.array(z.number().int().positive()).default([]),
});

export type NormalizedMetric = z.infer<typeof NormalizedMetricSchema>;

// =============================================================================
// MODULE 8: REPRODUCIBILITY INTELLIGENCE
// =============================================================================

export const ReproducibilityCriterionSchema = z.object({
  id: z.enum([
    'dataset_availability',
    'source_code_availability',
    'architecture_details',
    'hyperparameters',
    'training_procedure',
    'evaluation_protocol',
    'random_seed',
    'software_hardware',
  ]),
  label: z.string(),
  status: z.enum(['sufficiently_documented', 'partially_documented', 'insufficiently_documented', 'not_reported']),
  evidence: z.string().max(400),
  sourcePages: z.array(z.number().int().positive()).default([]),
});

export type ReproducibilityCriterion = z.infer<typeof ReproducibilityCriterionSchema>;

export const ReproducibilityAssessmentSchema = z.object({
  classification: z.enum([
    'sufficiently_documented',
    'partially_documented',
    'insufficiently_documented',
    'not_reported',
  ]),
  summary: z.string().max(600),
  criteria: z.array(ReproducibilityCriterionSchema),
  missingItems: z.array(z.string().max(220)),
  documentedCount: z.number().int().min(0),
  totalCriteria: z.number().int().positive(),
});

export type ReproducibilityAssessment = z.infer<typeof ReproducibilityAssessmentSchema>;

// =============================================================================
// COMPLETE PER-PAPER ML INTELLIGENCE PROFILE
// =============================================================================

export const MlIntelligenceProfileSchema = z.object({
  schemaVersion: z.string().default('1.0'),
  documentId: z.number().int().positive(),
  documentTitle: z.string(),
  authors: z.array(z.string()).default([]),
  publicationYear: z.number().int().nullable().default(null),
  primaryDiscipline: z.string().default('interdisciplinary'),
  isMlFocusedPaper: z.boolean().default(true),
  domainScopeNote: z.string().max(400).default(''),
  summary: z.string().max(1200).default(''),
  architectures: z.array(ExtractedArchitectureSchema).default([]),
  algorithms: z.array(ExtractedAlgorithmSchema).default([]),
  datasets: z.array(ExtractedDatasetSchema).default([]),
  hyperparameters: z.array(ExtractedHyperparameterSchema).default([]),
  experiments: ExperimentalAnalysisSchema,
  metrics: z.array(NormalizedMetricSchema).default([]),
  reproducibility: ReproducibilityAssessmentSchema,
  sourceCitations: z.array(MlCitationSchema).default([]),
  ragEngineUsed: z.string().default('rag_v2_hybrid_rrf'),
  modelUsed: z.string().default('gemini-helium'),
  extractedAt: z.string(),
  disclaimer: z
    .string()
    .default(
      'Extracted solely from uploaded paper contents. Unreported architectures, hyperparameters, and metrics are flagged as unavailable—no models were trained or benchmarked.'
    ),
});

export type MlIntelligenceProfile = z.infer<typeof MlIntelligenceProfileSchema>;

// =============================================================================
// MODULE 7: MODEL COMPARISON ENGINE
// =============================================================================

export interface ModelComparisonRow {
  documentId: number;
  documentTitle: string;
  publicationYear: number | null;
  architectures: string[];
  algorithms: string[];
  datasets: string[];
  preprocessing: string[];
  keyHyperparameters: Record<string, string>;
  metricsByFamily: Record<MetricFamily, NormalizedMetric[]>;
  hardware: string;
  limitations: string[];
  reproducibility: ReproducibilityClass;
}

export interface ComparisonFairnessIssue {
  severity: 'high' | 'medium' | 'info';
  category: 'dataset_mismatch' | 'split_mismatch' | 'metric_incompatibility' | 'missing_details' | 'condition_mismatch';
  description: string;
}

export interface ModelComparisonResult {
  id?: number;
  title: string;
  documentIds: number[];
  fairnessStatus: 'fair' | 'partial' | 'incompatible';
  fairnessSummary: string;
  fairnessIssues: ComparisonFairnessIssue[];
  comparableMetricKeys: string[];
  incompatibleMetricFamilies: MetricFamily[];
  rows: ModelComparisonRow[];
  createdAt: string;
}
