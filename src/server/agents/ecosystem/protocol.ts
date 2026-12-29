import { z } from 'zod';

// =============================================================================
// STAGE 10: STANDARDIZED MULTI-AGENT COMMUNICATION PROTOCOL
// =============================================================================

export const AGENT_IDS = [
  'research_discovery',
  'literature_review',
  'evidence_verification',
  'scientific_writing',
  'ml_dl_research',
  'citation_reference',
  'research_gap_discovery',
  'learning_tutor',
  'domain_specialist',
] as const;

export type AgentId = (typeof AGENT_IDS)[number];
export const AgentIdSchema = z.enum(AGENT_IDS);

export const AGENT_TASK_STATUSES = [
  'queued',
  'planning',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
] as const;
export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];

export const STEP_STATUSES = ['pending', 'running', 'completed', 'failed', 'skipped', 'cancelled'] as const;
export type AgentStepStatus = (typeof STEP_STATUSES)[number];

export const CitationStyleSchema = z.enum(['apa', 'mla', 'ieee', 'chicago', 'harvard', 'vancouver']);
export const KnowledgeLevelSchema = z.enum(['beginner', 'intermediate', 'advanced']);
export const ScriptModeSchema = z.enum(['native', 'transliteration', 'mixed']);
export const ExecutionModeSchema = z.enum(['auto', 'deterministic']);

export const AgentEvidenceRefSchema = z.object({
  documentId: z.number().int().positive().nullable().default(null),
  sourceType: z.enum(['library_paper', 'external_api', 'verification_claim', 'reference', 'analysis', 'system']).default('library_paper'),
  title: z.string().min(1).max(400),
  pageNumber: z.number().int().positive().nullable().default(null),
  sectionName: z.string().max(160).nullable().default(null),
  excerpt: z.string().max(1200),
  url: z.string().max(500).nullable().default(null),
  doi: z.string().max(160).nullable().default(null),
  verified: z.boolean().default(false),
});
export type AgentEvidenceRef = z.infer<typeof AgentEvidenceRefSchema>;

export const ExecutionBudgetSchema = z.object({
  maxTokens: z.number().int().min(500).max(100_000).default(24_000),
  maxDurationMs: z.number().int().min(2_000).max(180_000).default(90_000),
  maxRetriesPerStep: z.number().int().min(0).max(2).default(1),
  maxSteps: z.number().int().min(1).max(9).default(6),
});
export type ExecutionBudget = z.infer<typeof ExecutionBudgetSchema>;

/**
 * Standardized request envelope passed into EVERY specialized agent.
 */
export const AgentRequestSchema = z.object({
  taskId: z.string().min(1).max(64),
  stepId: z.string().min(1).max(64),
  userId: z.number().int().positive(),
  agentId: AgentIdSchema,
  taskType: z.string().min(1).max(80),
  prompt: z.string().min(1).max(6_000),
  inputContext: z.object({
    authorizedDocumentIds: z.array(z.number().int().positive()).default([]),
    domain: z.string().max(100).default('interdisciplinary'),
    knowledgeLevel: KnowledgeLevelSchema.default('intermediate'),
    language: z.string().min(2).max(12).default('en'),
    scriptMode: ScriptModeSchema.default('native'),
    citationStyle: CitationStyleSchema.default('apa'),
    writingSection: z.string().max(100).default('Literature Review'),
    executionMode: ExecutionModeSchema.default('auto'),
    upstreamOutputs: z.record(z.string(), z.unknown()).default({}),
  }),
  requiredOutputSchema: z.string().min(1).max(80),
  sourceReferences: z.array(AgentEvidenceRefSchema).default([]),
  executionLimits: z.object({
    timeoutMs: z.number().int().min(1_000).max(90_000).default(30_000),
    maxTokens: z.number().int().min(200).max(30_000).default(6_000),
  }),
});
export type AgentRequest = z.infer<typeof AgentRequestSchema>;

/**
 * Standardized response envelope returned by EVERY specialized agent
 * and strictly validated before passing downstream to another agent.
 */
export const AgentResponseSchema = z.object({
  taskId: z.string().min(1),
  stepId: z.string().min(1),
  agentId: AgentIdSchema,
  status: z.enum(['completed', 'partial', 'failed', 'cancelled']),
  structuredOutput: z.record(z.string(), z.unknown()),
  summary: z.string().max(4_000),
  evidenceReferences: z.array(AgentEvidenceRefSchema).default([]),
  confidence: z.object({
    score: z.number().min(0).max(1),
    basis: z.string().max(300),
  }),
  errors: z.array(z.string().max(400)).default([]),
  limitations: z.array(z.string().max(400)).default([]),
  executionMeta: z.object({
    startedAt: z.string(),
    completedAt: z.string(),
    durationMs: z.number().int().min(0),
    estimatedTokens: z.number().int().min(0),
    mode: z.enum(['ai_grounded', 'deterministic_grounded', 'hybrid']),
    reusedServices: z.array(z.string()).default([]),
    attempts: z.number().int().min(1).default(1),
  }),
});
export type AgentResponse = z.infer<typeof AgentResponseSchema>;

export interface AgentConflictItem {
  id: string;
  betweenAgents: [AgentId, AgentId];
  severity: 'info' | 'warning' | 'critical';
  description: string;
  resolution: string;
}

export interface ApprovalGate {
  id: string;
  actionType: 'external_publish' | 'submit_research' | 'share_document' | 'delete_data' | 'expensive_operation';
  description: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  decidedAt?: string;
  decisionNote?: string;
}

export interface OrchestratorStep {
  stepId: string;
  agentId: AgentId;
  taskType: string;
  title: string;
  objective: string;
  dependsOn: string[];
  requiredOutputSchema: string;
  status: AgentStepStatus;
  attempts: number;
  maxAttempts: number;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number;
  estimatedTokens: number;
  errorMessage: string | null;
  response: AgentResponse | null;
}

export interface OrchestratorAuditEvent {
  timestamp: string;
  actor: 'user' | 'orchestrator' | AgentId;
  action: string;
  detail: string;
}

export interface OrchestratorTask {
  id: string;
  userId: number;
  requestHash: string;
  prompt: string;
  detectedIntent: string;
  language: string;
  scriptMode: 'native' | 'transliteration' | 'mixed';
  domain: string;
  knowledgeLevel: 'beginner' | 'intermediate' | 'advanced';
  citationStyle: 'apa' | 'mla' | 'ieee' | 'chicago' | 'harvard' | 'vancouver';
  authorizedDocumentIds: number[];
  rejectedDocumentIds: number[];
  executionMode: 'auto' | 'deterministic';
  status: AgentTaskStatus;
  progressPercent: number;
  currentStage: string;
  budget: ExecutionBudget;
  tokensUsedEst: number;
  planRationale: string;
  steps: OrchestratorStep[];
  conflicts: AgentConflictItem[];
  approvalGate: ApprovalGate | null;
  finalSynthesis: {
    executiveSummary: string;
    keyFindings: string[];
    citations: AgentEvidenceRef[];
    limitations: string[];
    nextSteps: string[];
  } | null;
  errorMessage: string | null;
  auditLog: OrchestratorAuditEvent[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AgentCapabilitySpec {
  id: AgentId;
  name: string;
  shortRole: string;
  description: string;
  requiredOutputSchema: string;
  permissions: string[];
  reusedServices: string[];
  defaultTimeoutMs: number;
  defaultMaxTokens: number;
  triggerKeywords: string[];
  canBeConsequential: boolean;
}

export const AGENT_CATALOG: AgentCapabilitySpec[] = [
  {
    id: 'research_discovery',
    name: 'Research Discovery Agent',
    shortRole: 'Topic scoping & source discovery',
    description:
      'Parses research topics, discovers relevant open literature via approved connectors (OpenAlex, Crossref, arXiv, PubMed), extracts research questions, objectives, and key concepts.',
    requiredOutputSchema: 'ResearchDiscoveryOutputV1',
    permissions: ['read:user_library', 'read:approved_external_connectors', 'rag:retrieve'],
    reusedServices: ['RESEARCH_CONNECTORS', 'deduplicatePapers', 'hybridRetrieve'],
    defaultTimeoutMs: 25_000,
    defaultMaxTokens: 4_500,
    triggerKeywords: ['discover', 'find paper', 'search', 'literature search', 'topic', 'research question', 'objective', 'keyword', 'related work', 'sources'],
    canBeConsequential: false,
  },
  {
    id: 'literature_review',
    name: 'Literature Review Agent',
    shortRole: 'Multi-paper comparative synthesis',
    description:
      'Analyzes multiple papers in the researcher library, extracts methodologies, findings, and limitations, highlights agreements and divergences, and drafts structured reviews with source-level citations.',
    requiredOutputSchema: 'LiteratureReviewOutputV1',
    permissions: ['read:user_library', 'read:paper_analyses', 'rag:retrieve'],
    reusedServices: ['buildLiteratureReviewDraft', 'hybridRetrieve', 'analysisResults'],
    defaultTimeoutMs: 35_000,
    defaultMaxTokens: 6_500,
    triggerKeywords: ['literature review', 'review', 'survey', 'compare papers', 'multiple papers', 'synthesize', 'synthesis', 'similarities', 'differences'],
    canBeConsequential: false,
  },
  {
    id: 'evidence_verification',
    name: 'Evidence Verification Agent',
    shortRole: 'Claim checking & quote grounding',
    description:
      'Verifies scientific claims against retrieved passages, flags supporting vs conflicting evidence, validates supporting quotes and numeric values, classifies evidence strength, and surfaces unsupported claims.',
    requiredOutputSchema: 'EvidenceVerificationOutputV1',
    permissions: ['read:user_library', 'read:verification_reports', 'rag:retrieve'],
    reusedServices: ['getLatestVerificationReport', 'retrieveEvidenceForClaims', 'verifySupportingQuote', 'detectNumericDiscrepancies'],
    defaultTimeoutMs: 30_000,
    defaultMaxTokens: 5_000,
    triggerKeywords: ['verify', 'verification', 'evidence', 'fact check', 'support', 'conflict', 'contradict', 'unsupported', 'claim', 'prove', 'validate claim'],
    canBeConsequential: false,
  },
  {
    id: 'scientific_writing',
    name: 'Scientific Writing Agent',
    shortRole: 'Evidence-grounded academic drafting',
    description:
      'Drafts and refines abstracts, introductions, methodologies, discussions, and conclusions while maintaining formal academic style and never fabricating experimental results or citations.',
    requiredOutputSchema: 'ScientificWritingOutputV1',
    permissions: ['read:user_library', 'read:upstream_verified_evidence', 'rag:retrieve'],
    reusedServices: ['assistWritingSection', 'buildVerifiedProvenanceEnvelope'],
    defaultTimeoutMs: 30_000,
    defaultMaxTokens: 6_000,
    triggerKeywords: ['write', 'draft', 'abstract', 'introduction', 'methodology section', 'discussion', 'conclusion', 'paraphrase', 'rewrite', 'manuscript', 'paper section', 'polish'],
    canBeConsequential: false,
  },
  {
    id: 'ml_dl_research',
    name: 'ML/DL Research Agent',
    shortRole: 'Architectures, metrics & experiments',
    description:
      'Extracts neural architectures, algorithms, datasets, hyperparameters, and evaluation metrics, compares models only when conditions are compatible, and explains technical ML/DL methods.',
    requiredOutputSchema: 'MlDlResearchOutputV1',
    permissions: ['read:user_library', 'read:ml_profiles', 'rag:retrieve'],
    reusedServices: ['getSavedMlProfile', 'listMlComparisons', 'hybridRetrieve'],
    defaultTimeoutMs: 30_000,
    defaultMaxTokens: 5_500,
    triggerKeywords: ['machine learning', 'deep learning', 'neural', 'transformer', 'cnn', 'rnn', 'lstm', 'hyperparameter', 'dataset', 'benchmark', 'accuracy', 'f1', 'auc', 'model', 'ablation', 'architecture'],
    canBeConsequential: false,
  },
  {
    id: 'citation_reference',
    name: 'Citation & Reference Agent',
    shortRole: 'Formatting & metadata verification',
    description:
      'Extracts verified bibliographic fields, formats references in APA, MLA, IEEE, Chicago, Harvard, and Vancouver, flags incomplete metadata and duplicates, and never invents missing bibliographic details.',
    requiredOutputSchema: 'CitationReferenceOutputV1',
    permissions: ['read:user_library', 'read:references'],
    reusedServices: ['CitationEngineService', 'listReferences', 'extractReferenceFromDocument'],
    defaultTimeoutMs: 15_000,
    defaultMaxTokens: 3_000,
    triggerKeywords: ['citation', 'cite', 'reference', 'bibliography', 'bibtex', 'ris', 'apa', 'mla', 'ieee', 'chicago', 'harvard', 'vancouver', 'doi', 'format reference'],
    canBeConsequential: false,
  },
  {
    id: 'research_gap_discovery',
    name: 'Research Gap Discovery Agent',
    shortRole: 'Limitations & unexplored directions',
    description:
      'Analyzes author-reported limitations and future work across papers, identifies unexplored areas, and explicitly separates evidence-supported gaps from AI hypotheses.',
    requiredOutputSchema: 'ResearchGapOutputV1',
    permissions: ['read:user_library', 'read:research_gaps', 'read:paper_analyses'],
    reusedServices: ['researchGaps', 'analysisResults', 'runGapAnalysisAgent'],
    defaultTimeoutMs: 30_000,
    defaultMaxTokens: 5_000,
    triggerKeywords: ['gap', 'limitation', 'future work', 'future direction', 'unexplored', 'open problem', 'novel opportunity', 'what is missing'],
    canBeConsequential: false,
  },
  {
    id: 'learning_tutor',
    name: 'Learning & Tutor Agent',
    shortRole: 'Adaptive explanations & checks',
    description:
      'Explains difficult scientific concepts across beginner, intermediate, and advanced levels, generates targeted knowledge checks, and respects the requested language and script.',
    requiredOutputSchema: 'LearningTutorOutputV1',
    permissions: ['read:user_library', 'read:learner_profile', 'rag:retrieve'],
    reusedServices: ['AdaptiveLearningEngine', 'UniversalLanguageService', 'hybridRetrieve'],
    defaultTimeoutMs: 25_000,
    defaultMaxTokens: 4_500,
    triggerKeywords: ['explain', 'teach', 'learn', 'tutorial', 'simplify', 'beginner', 'eli5', 'quiz', 'knowledge check', 'understand', 'meaning', 'what is', 'ante enti', 'kya hai'],
    canBeConsequential: false,
  },
  {
    id: 'domain_specialist',
    name: 'Domain Specialist Agent',
    shortRole: 'Discipline framing & safety checks',
    description:
      'Adapts terminology, evaluation criteria, and validation rules across engineering, medicine, pharmacy, biology, chemistry, physics, agriculture, social sciences, economics, and more.',
    requiredOutputSchema: 'DomainSpecialistOutputV1',
    permissions: ['read:user_library', 'read:domain_taxonomy', 'read:domain_analyses'],
    reusedServices: ['DomainClassificationService', 'DISCIPLINE_MAP', 'getSavedDomainAnalysis', 'AdaptiveLearningEngine'],
    defaultTimeoutMs: 20_000,
    defaultMaxTokens: 4_000,
    triggerKeywords: ['domain', 'discipline', 'medical', 'clinical', 'pharmacy', 'pharmacology', 'biotech', 'biology', 'chemistry', 'physics', 'agriculture', 'economics', 'social science', 'engineering', 'safety', 'terminology', 'classify'],
    canBeConsequential: false,
  },
];

export const AGENT_MAP = new Map<AgentId, AgentCapabilitySpec>(AGENT_CATALOG.map((a) => [a.id, a]));

export const CreateOrchestratorTaskSchema = z.object({
  prompt: z.string().trim().min(5, 'Enter a research request of at least 5 characters.').max(4_000),
  documentIds: z.array(z.number().int().positive()).max(12).default([]),
  requestedAgents: z.array(AgentIdSchema).max(6).optional(),
  domain: z.string().trim().max(100).optional(),
  knowledgeLevel: KnowledgeLevelSchema.default('intermediate'),
  language: z.string().trim().min(2).max(12).regex(/^[a-zA-Z-]+$/).optional(),
  scriptMode: ScriptModeSchema.default('native'),
  citationStyle: CitationStyleSchema.default('apa'),
  writingSection: z.string().trim().max(100).default('Literature Review'),
  executionMode: ExecutionModeSchema.default('auto'),
  budget: ExecutionBudgetSchema.partial().optional(),
});
export type CreateOrchestratorTaskInput = z.infer<typeof CreateOrchestratorTaskSchema>;
