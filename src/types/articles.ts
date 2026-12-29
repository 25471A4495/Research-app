export interface ArticleCriticIssueDTO {
  claim_id: string;
  issue_type:
    | 'unsupported_claim'
    | 'invalid_evidence_ref'
    | 'misinterpreted_evidence'
    | 'contradiction'
    | 'missing_information'
    | 'off_topic'
    | 'word_count'
    | 'fabricated_fact';
  description: string;
  evidence_ids: string[];
  suggested_correction: string;
}

export interface ArticleDraftValidationSummaryDTO {
  totalClaims: number;
  verifiedClaims: number;
  uncertainClaims: number;
  unsupportedClaims: number;
  invalidRefCount: number;
  unlinkedClaimCount: number;
  wordCount: number;
  wordCountInRange: boolean;
  passedDeterministicChecks: boolean;
  issues: string[];
}

export interface ArticleWorkflowSummary {
  id: number;
  title: string;
  topic: string;
  targetWordCount: number;
  status: string;
  currentStage: string;
  currentReviewRound: number;
  maxReviewRounds: number;
  finalApproved: boolean;
  humanReviewStatus: 'unreviewed' | 'approved' | 'rejected' | string;
  extractedFactCount: number;
  totalClaimCount: number;
  supportedClaimCount: number;
  rejectedClaimCount: number;
  latestScore: number | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArticleWorkflowRecord extends ArticleWorkflowSummary {
  sourceNotes: string;
  sourceDocumentIds: number[];
  activeDraftId: number | null;
  humanReviewNote: string | null;
  humanReviewedAt: string | null;
  keyConcepts: string[];
  contradictions: string[];
  missingInformation: string[];
}

export interface ArticleEvidenceDTO {
  id: number;
  workflowId: number;
  evidenceId: string;
  claim: string;
  sourceText: string;
  sourceLocation: string;
  confidenceBps: number;
  sourceVerified: boolean;
  verificationNote: string | null;
  isAmbiguous: boolean;
  createdAt: string;
}

export interface ArticleDraftDTO {
  id: number;
  workflowId: number;
  version: number;
  reviewRound: number;
  articleText: string;
  wordCount: number;
  modelUsed: string;
  validationSummary: ArticleDraftValidationSummaryDTO | null;
  createdAt: string;
}

export interface ArticleClaimDTO {
  id: number;
  draftId: number;
  workflowId: number;
  claimId: string;
  text: string;
  evidenceIds: string[];
  invalidEvidenceIds: string[];
  verificationStatus: 'verified' | 'uncertain' | 'unsupported' | string;
  verificationNote: string | null;
  createdAt: string;
}

export interface ArticleCriticReviewDTO {
  id: number;
  workflowId: number;
  draftId: number;
  reviewRound: number;
  approved: boolean;
  effectiveApproved: boolean;
  overallScore: number;
  wordCount: number;
  wordCountOk: boolean;
  issues: ArticleCriticIssueDTO[];
  feedbackForWriter: string;
  missingInformation: string[];
  contradictions: string[];
  modelUsed: string;
  createdAt: string;
}

export interface ArticleRevisionDTO {
  id: number;
  workflowId: number;
  fromDraftId: number;
  toDraftId: number;
  reviewId: number | null;
  reviewRound: number;
  feedbackApplied: string;
  changeSummary: string;
  createdAt: string;
}

export interface ArticleExecutionLogDTO {
  id: number;
  workflowId: number;
  agentName: string;
  status: string;
  reviewRound: number;
  extractedFactsCount: number;
  articleClaimsCount: number;
  supportedClaimsCount: number;
  rejectedClaimsCount: number;
  approvalDecision: string | null;
  revisionFeedback: string | null;
  metadata: Record<string, unknown>;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
}

export interface ArticleWorkflowDetail {
  workflow: ArticleWorkflowRecord;
  evidence: ArticleEvidenceDTO[];
  drafts: ArticleDraftDTO[];
  claims: ArticleClaimDTO[];
  criticReviews: ArticleCriticReviewDTO[];
  revisions: ArticleRevisionDTO[];
  executionLogs: ArticleExecutionLogDTO[];
}

export interface ImportablePaperSource {
  id: number;
  title: string;
  publicationYear: number | null;
  content: string;
}

export interface ImportableInsightSource {
  id: number;
  documentId: number | null;
  title: string;
  content: string;
  sourceRef: string;
}

export interface ImportableSourcesResponse {
  papers: ImportablePaperSource[];
  insights: ImportableInsightSource[];
}
