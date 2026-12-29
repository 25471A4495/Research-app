import { z } from 'zod';
import type { ArticleCriticIssue, ArticleDraftValidationSummary } from '../../db/schema.ts';

// ==========================================
// ZOD SCHEMAS FOR STRICT AGENT OUTPUT CHECKS
// ==========================================

export const ResearcherFactSchema = z.object({
  evidence_id: z.string().trim().min(1).max(24),
  claim: z.string().trim().min(5).max(1200),
  source_text: z.string().trim().min(3).max(1500),
  source_location: z.string().trim().min(1).max(200).default('Note excerpt'),
  confidence: z.number().min(0).max(1).default(0.5),
});

export const ResearcherOutputSchema = z.object({
  facts: z.array(ResearcherFactSchema),
  key_concepts: z.array(z.string().trim().min(1).max(120)).default([]),
  contradictions: z.array(z.string().trim().min(1).max(600)).default([]),
  missing_information: z.array(z.string().trim().min(1).max(600)).default([]),
});

export const WriterClaimSchema = z.object({
  claim_id: z.string().trim().min(1).max(24),
  text: z.string().trim().min(3).max(1200),
  evidence_ids: z.array(z.string().trim().min(1).max(24)),
});

export const WriterOutputSchema = z.object({
  article_claims: z.array(WriterClaimSchema),
  article_text: z.string().trim().min(1).max(6000),
});

export const CriticIssueTypeSchema = z.enum([
  'unsupported_claim',
  'invalid_evidence_ref',
  'misinterpreted_evidence',
  'contradiction',
  'missing_information',
  'off_topic',
  'word_count',
  'fabricated_fact',
]);

export const CriticIssueSchema = z.object({
  claim_id: z.string().trim().min(1).max(40).default('ARTICLE'),
  issue_type: CriticIssueTypeSchema.default('unsupported_claim'),
  description: z.string().trim().min(3).max(1000),
  evidence_ids: z.array(z.string().trim().min(1).max(24)).default([]),
  suggested_correction: z.string().trim().min(1).max(1000).default('Revise or remove this statement.'),
});

export const CriticOutputSchema = z.object({
  approved: z.boolean(),
  overall_score: z.number().min(0).max(100),
  issues: z.array(CriticIssueSchema).default([]),
  feedback_for_writer: z.string().trim().max(2500).default(''),
  missing_information: z.array(z.string().trim().min(1).max(600)).default([]),
  contradictions: z.array(z.string().trim().min(1).max(600)).default([]),
});

// ==========================================
// RUNTIME TYPES
// ==========================================

export type ResearcherRawOutput = z.infer<typeof ResearcherOutputSchema>;
export type WriterRawOutput = z.infer<typeof WriterOutputSchema>;
export type CriticRawOutput = z.infer<typeof CriticOutputSchema>;

export interface ValidatedEvidenceItem {
  evidence_id: string;
  claim: string;
  source_text: string;
  source_location: string;
  confidence: number; // model-reported only, NOT proof of factual accuracy
  source_verified: boolean; // deterministic match against original notes
  verification_note: string | null;
  is_ambiguous: boolean;
}

export interface ValidatedResearcherResult {
  sufficient: boolean;
  insufficiencyReason: string | null;
  facts: ValidatedEvidenceItem[];
  key_concepts: string[];
  contradictions: string[];
  missing_information: string[];
  warnings: string[];
}

export type ClaimVerificationStatus = 'verified' | 'uncertain' | 'unsupported';

export interface ValidatedArticleClaim {
  claim_id: string;
  text: string;
  evidence_ids: string[]; // valid refs that exist in Researcher evidence
  invalid_evidence_ids: string[]; // nonexistent refs detected & flagged
  verification_status: ClaimVerificationStatus;
  verification_note: string | null;
  overlap_score: number; // 0..1 deterministic lexical overlap with cited evidence
}

export interface ValidatedWriterDraft {
  article_text: string;
  word_count: number;
  word_count_in_range: boolean;
  claims: ValidatedArticleClaim[];
  summary: ArticleDraftValidationSummary;
}

export interface ValidatedCriticDecision {
  raw_approved: boolean;
  effective_approved: boolean;
  overall_score: number;
  word_count: number;
  word_count_ok: boolean;
  issues: ArticleCriticIssue[];
  feedback_for_writer: string;
  missing_information: string[];
  contradictions: string[];
  override_reason: string | null;
}

export type WorkflowStatus =
  | 'queued'
  | 'researching'
  | 'validating_evidence'
  | 'writing'
  | 'critiquing'
  | 'revising'
  | 'approved'
  | 'needs_human_review'
  | 'insufficient_evidence'
  | 'failed'
  | 'cancelled';

export interface AgentCallOptions {
  signal?: AbortSignal;
}

export interface ArticleAgentProvider {
  modelName: string;
  runResearcher: (
    notes: string,
    topic: string,
    opts?: AgentCallOptions
  ) => Promise<unknown>;
  runWriter: (params: {
    validatedEvidence: ValidatedResearcherResult;
    topic: string;
    targetWordCount: number;
    criticFeedback?: string;
    previousDraft?: {
      article_text: string;
      claims: ValidatedArticleClaim[];
    };
    issuesToFix?: ArticleCriticIssue[];
    opts?: AgentCallOptions;
  }) => Promise<unknown>;
  runCritic: (params: {
    originalNotes: string;
    validatedEvidence: ValidatedResearcherResult;
    draft: ValidatedWriterDraft;
    topic: string;
    targetWordCount: number;
    reviewRound: number;
    opts?: AgentCallOptions;
  }) => Promise<unknown>;
}

// ==========================================
// JSON SCHEMAS FOR GEMINI structured outputs
// (lowercase JSON Schema types per @google/genai)
// ==========================================

export const RESEARCHER_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    facts: {
      type: 'array',
      description: 'Extracted factual statements strictly present in the user research notes.',
      items: {
        type: 'object',
        properties: {
          evidence_id: { type: 'string', description: 'Unique sequential ID such as E001, E002.' },
          claim: { type: 'string', description: 'Atomic factual statement preserving original meaning.' },
          source_text: { type: 'string', description: 'Exact supporting quote copied verbatim from the notes.' },
          source_location: { type: 'string', description: 'Paragraph or bullet reference (e.g., Paragraph 2).' },
          confidence: { type: 'number', description: 'Self-reported extraction confidence from 0 to 1.' },
        },
        required: ['evidence_id', 'claim', 'source_text', 'source_location', 'confidence'],
      },
    },
    key_concepts: { type: 'array', items: { type: 'string' } },
    contradictions: { type: 'array', items: { type: 'string' } },
    missing_information: { type: 'array', items: { type: 'string' } },
  },
  required: ['facts', 'key_concepts', 'contradictions', 'missing_information'],
};

export const WRITER_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    article_claims: {
      type: 'array',
      description: 'Every factual statement included in the article mapped to supporting evidence IDs.',
      items: {
        type: 'object',
        properties: {
          claim_id: { type: 'string', description: 'Sequential claim ID such as C001, C002.' },
          text: { type: 'string', description: 'The exact factual sentence or claim in the article.' },
          evidence_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'IDs from the validated evidence list (e.g., E001) supporting this claim.',
          },
        },
        required: ['claim_id', 'text', 'evidence_ids'],
      },
    },
    article_text: {
      type: 'string',
      description: 'Readable, professional ~200-word article composed exclusively from the validated evidence.',
    },
  },
  required: ['article_claims', 'article_text'],
};

export const CRITIC_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    approved: { type: 'boolean', description: 'True ONLY if every claim is accurate, supported, on-topic, and ~200 words.' },
    overall_score: { type: 'number', description: 'Strict quality and faithfulness score from 0 to 100.' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          claim_id: { type: 'string', description: 'Affected claim_id (e.g., C002) or ARTICLE.' },
          issue_type: {
            type: 'string',
            enum: [
              'unsupported_claim',
              'invalid_evidence_ref',
              'misinterpreted_evidence',
              'contradiction',
              'missing_information',
              'off_topic',
              'word_count',
              'fabricated_fact',
            ],
          },
          description: { type: 'string' },
          evidence_ids: { type: 'array', items: { type: 'string' } },
          suggested_correction: { type: 'string' },
        },
        required: ['claim_id', 'issue_type', 'description', 'evidence_ids', 'suggested_correction'],
      },
    },
    feedback_for_writer: {
      type: 'string',
      description: 'Actionable, specific correction instructions for the Writer agent.',
    },
    missing_information: { type: 'array', items: { type: 'string' } },
    contradictions: { type: 'array', items: { type: 'string' } },
  },
  required: ['approved', 'overall_score', 'issues', 'feedback_for_writer', 'missing_information', 'contradictions'],
};
