import { z } from 'zod';

// =============================================================================
// ALL 31 REQUIRED SCIENTIFIC DISCIPLINES
// =============================================================================

export const DISCIPLINE_IDS = [
  'computer_science',
  'artificial_intelligence',
  'data_science',
  'information_technology',
  'electronics_communication_engineering',
  'electrical_engineering',
  'mechanical_engineering',
  'civil_engineering',
  'chemical_engineering',
  'aerospace_engineering',
  'biomedical_engineering',
  'medicine_healthcare',
  'pharmacy_pharmaceutical_sciences',
  'biotechnology',
  'biology',
  'genetics_molecular_biology',
  'chemistry',
  'physics',
  'mathematics',
  'agriculture',
  'environmental_science',
  'psychology',
  'neuroscience',
  'economics',
  'finance',
  'business_management',
  'education',
  'sociology',
  'political_science',
  'social_sciences',
  'interdisciplinary',
] as const;

export type DisciplineId = (typeof DISCIPLINE_IDS)[number];

export const TEMPLATE_FAMILY_IDS = [
  'medical_healthcare',
  'pharmacy',
  'biotech_biology',
  'engineering',
  'chemistry_physics',
  'agriculture',
  'psychology_neuroscience',
  'economics_finance',
  'social_sciences_education',
  'computing_ai',
] as const;

export type TemplateFamilyId = (typeof TEMPLATE_FAMILY_IDS)[number];

export type EvidenceStudyType =
  | 'preclinical'
  | 'clinical_trial'
  | 'observational'
  | 'systematic_review'
  | 'meta_analysis'
  | 'experimental_lab'
  | 'simulation_computational'
  | 'theoretical_mathematical'
  | 'survey_empirical'
  | 'qualitative'
  | 'mixed_methods'
  | 'not_specified';

// =============================================================================
// TAXONOMY & TEMPLATES
// =============================================================================

export interface DisciplineDefinition {
  id: DisciplineId;
  name: string;
  familyId: TemplateFamilyId;
  groupLabel: string;
  description: string;
  subdisciplines: string[];
  keywords: RegExp;
  isHealthSensitive: boolean;
  defaultOntologies: string[];
  terminology: string[];
  analysisInstructions: string;
  methodologies: string[];
  evaluationCriteria: string[];
  relatedConcepts: string[];
}

export interface DisciplineAssistResult {
  disciplineId: DisciplineId;
  disciplineName: string;
  mode: 'research_questions' | 'explain_concept';
  topic: string;
  summary: string;
  items: Array<{
    title: string;
    detail: string;
    evidenceBasis: 'paper_evidence' | 'general_background';
    documentId?: number | null;
    pageNumber?: number | null;
  }>;
  evidenceCitations: Array<{
    documentId: number;
    documentTitle: string;
    pageNumber: number;
    excerpt: string;
  }>;
  retrievalStatus: 'ok' | 'no_matching_documents' | 'insufficient_evidence' | 'db_unavailable';
  safetyNotice: string;
  generatedAt: string;
}

export const DomainTemplateSchema = z.object({
  familyId: z.enum(TEMPLATE_FAMILY_IDS),
  displayName: z.string().min(2).max(120),
  extractionFields: z.array(z.string().min(2).max(120)).min(2).max(20),
  relevantTerminology: z.array(z.string().min(1).max(100)).max(30),
  expectedMethodologies: z.array(z.string().min(2).max(120)).max(20),
  evaluationCriteria: z.array(z.string().min(2).max(160)).max(20),
  domainLimitations: z.array(z.string().min(2).max(200)).max(15),
  evidenceRequirements: z.array(z.string().min(2).max(220)).max(15),
  safetyNotice: z.string().max(600).default(''),
  updatedAt: z.string().optional(),
  isCustomized: z.boolean().optional(),
});

export type DomainTemplate = z.infer<typeof DomainTemplateSchema>;

// =============================================================================
// MODULE 1: HIERARCHICAL MULTI-LABEL DOMAIN CLASSIFICATION
// =============================================================================

export const DomainScoreSchema = z.object({
  domainId: z.enum(DISCIPLINE_IDS),
  domainName: z.string(),
  score: z.number().min(0).max(1),
  evidenceKeywords: z.array(z.string()).default([]),
});

export const DomainClassificationSchema = z.object({
  documentId: z.number().int().positive(),
  primaryDomain: z.enum(DISCIPLINE_IDS),
  primaryDomainName: z.string(),
  familyId: z.enum(TEMPLATE_FAMILY_IDS),
  secondaryDomains: z.array(z.enum(DISCIPLINE_IDS)).default([]),
  subdisciplines: z.array(z.string().max(100)).default([]),
  multiLabelScores: z.array(DomainScoreSchema).default([]),
  confidence: z.number().min(0).max(1),
  uncertaintyNote: z.string().max(500).default(''),
  isMultiDisciplinary: z.boolean().default(false),
  source: z.enum(['ai_classified', 'heuristic', 'user_corrected']).default('ai_classified'),
  classifiedAt: z.string(),
});

export type DomainClassification = z.infer<typeof DomainClassificationSchema>;

export interface ClassificationHistoryEntry {
  id: string;
  documentId: number;
  previousPrimaryDomain: DisciplineId | null;
  newPrimaryDomain: DisciplineId;
  previousSecondaryDomains: DisciplineId[];
  newSecondaryDomains: DisciplineId[];
  changedBy: 'ai' | 'user';
  reason: string;
  createdAt: string;
}

// =============================================================================
// MODULE 3 & 4: DOMAIN-AWARE PARSING & ONTOLOGY
// =============================================================================

export interface OntologyStandardStatus {
  id: 'mesh' | 'snomed_ct' | 'gene_ontology' | 'chebi' | 'ieee_taxonomy' | 'naroka_controlled';
  name: string;
  scope: string;
  licenseStatus: 'open_public' | 'license_required' | 'curated_public_subset';
  integrationStatus: 'verified_curated_reference' | 'not_bundled_license_required';
  licenseNote: string;
  officialUrl: string;
}

export interface OntologyTermEntry {
  term: string;
  standardId: OntologyStandardStatus['id'];
  standardName: string;
  referenceNote: string;
  domains: DisciplineId[];
  synonyms: string[];
  abbreviations: string[];
  parentConcept: string | null;
  relatedConcepts: string[];
  crossDomainLinks: Array<{ domain: DisciplineId; equivalentTerm: string; relationship: string }>;
}

export interface ParsedDomainArtifacts {
  documentId: number;
  domainId: DisciplineId;
  terminology: Array<{ term: string; occurrences: number; pageNumbers: number[]; ontologyStandard?: string }>;
  abbreviations: Array<{ abbr: string; expansion: string; pageNumber: number }>;
  scientificNotation: string[];
  equations: Array<{ snippet: string; pageNumber: number }>;
  tablesDetected: Array<{ label: string; pageNumber: number }>;
  figuresDetected: Array<{ label: string; pageNumber: number }>;
  proceduresDetected: Array<{ snippet: string; pageNumber: number }>;
  sectionStructure: Array<{ sectionName: string; canonicalType: string; pageRange: string }>;
  ontologyMatches: Array<{
    term: string;
    standardName: string;
    synonyms: string[];
    relatedConcepts: string[];
    crossDomainLinks: Array<{ domain: DisciplineId; equivalentTerm: string; relationship: string }>;
  }>;
  parsedAt: string;
}

// =============================================================================
// MODULE 2: DOMAIN-SPECIFIC INTELLIGENCE ANALYSIS
// =============================================================================

export const DomainCitationSchema = z.object({
  documentId: z.number().int().positive(),
  pageNumber: z.number().int().positive().nullable(),
  section: z.string().max(120).default('Document Body'),
  quote: z.string().max(500).default(''),
});

export const DomainAnalysisFieldSchema = z.object({
  fieldKey: z.string().max(120),
  label: z.string().max(140),
  value: z.string().max(1200).nullable(),
  status: z.enum(['reported', 'insufficient_evidence', 'not_applicable']).default('insufficient_evidence'),
  sourcePages: z.array(z.number().int().positive()).default([]),
  evidenceQuote: z.string().max(400).default(''),
});

export const DomainAnalysisResultSchema = z.object({
  documentId: z.number().int().positive(),
  documentTitle: z.string(),
  domainId: z.enum(DISCIPLINE_IDS),
  domainName: z.string(),
  familyId: z.enum(TEMPLATE_FAMILY_IDS),
  evidenceStudyType: z.enum([
    'preclinical',
    'clinical_trial',
    'observational',
    'systematic_review',
    'meta_analysis',
    'experimental_lab',
    'simulation_computational',
    'theoretical_mathematical',
    'survey_empirical',
    'qualitative',
    'mixed_methods',
    'not_specified',
  ]).default('not_specified'),
  executiveSummary: z.string().max(1600),
  authorClaimsSummary: z.string().max(900).default(''),
  aiInterpretationNote: z.string().max(700).default(''),
  fields: z.array(DomainAnalysisFieldSchema).default([]),
  limitations: z.array(z.string().max(350)).default([]),
  insufficientEvidenceItems: z.array(z.string().max(240)).default([]),
  safetyNotice: z.string().max(600).default(''),
  isHealthEducationalOnly: z.boolean().default(false),
  citations: z.array(DomainCitationSchema).default([]),
  ragEngineUsed: z.string().default('rag_v2_hybrid_rrf'),
  analyzedAt: z.string(),
});

export type DomainAnalysisResult = z.infer<typeof DomainAnalysisResultSchema>;

// =============================================================================
// MODULE 5: CROSS-DISCIPLINARY INTELLIGENCE
// =============================================================================

export interface CrossDomainEvidenceRef {
  documentId: number;
  documentTitle: string;
  discipline: DisciplineId;
  pageNumber: number | null;
  excerpt: string;
}

export interface CrossDomainSynthesisResult {
  id?: number;
  title: string;
  synthesisMode?: 'papers' | 'disciplines';
  documentIds: number[];
  domainsInvolved: Array<{ domainId: DisciplineId; domainName: string; paperCount: number }>;
  executiveSynthesis: string;
  sharedResearchProblem?: string;
  disciplineContributions?: Array<{
    domainId: DisciplineId;
    domainName: string;
    contribution: string;
    evidenceBasis: 'paper_evidence' | 'general_background';
  }>;
  methodsUsed?: Array<{
    method: string;
    disciplines: DisciplineId[];
    evidenceBasis: 'paper_evidence' | 'general_background';
  }>;
  supportingEvidence?: CrossDomainEvidenceRef[];
  sharedMethodologies: Array<{ methodology: string; evidence: CrossDomainEvidenceRef[] }>;
  commonConcepts: Array<{ concept: string; evidence: CrossDomainEvidenceRef[] }>;
  terminologyBridges: Array<{
    concept: string;
    equivalents: Array<{ domain: DisciplineId; term: string }>;
    note: string;
  }>;
  crossDisciplinaryApplications: Array<{ application: string; disciplines: DisciplineId[]; evidence: CrossDomainEvidenceRef[] }>;
  conflictingFindings: Array<{ topic: string; description: string; evidence: CrossDomainEvidenceRef[] }>;
  researchOpportunities: Array<{ opportunity: string; rationale: string; status: 'evidence_supported' | 'hypothesis_for_investigation' }>;
  unansweredQuestions?: string[];
  limitationsNote: string;
  retrievalStatus?: 'ok' | 'no_matching_documents' | 'insufficient_evidence' | 'db_unavailable';
  createdAt: string;
}

// =============================================================================
// MODULE 9: EXTENDED DOMAIN KNOWLEDGE GRAPH
// =============================================================================

export type DomainGraphNodeType =
  | 'paper'
  | 'author'
  | 'domain'
  | 'concept'
  | 'methodology'
  | 'dataset'
  | 'algorithm'
  | 'finding';

export interface DomainGraphNode {
  id: string;
  label: string;
  type: DomainGraphNodeType;
  documentId?: number;
  domainId?: DisciplineId;
  weight: number;
  detail?: string;
}

export interface DomainGraphEdge {
  source: string;
  target: string;
  relation: string;
  crossDomain?: boolean;
  sourceDocumentId?: number;
}

export interface DomainKnowledgeGraphResponse {
  nodes: DomainGraphNode[];
  edges: DomainGraphEdge[];
  paperCount: number;
  domainCount: number;
  crossDomainEdgeCount: number;
}
