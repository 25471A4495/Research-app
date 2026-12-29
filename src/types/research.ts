export interface UserAccount {
  id: number;
  uid: string;
  email: string;
  name: string;
  photoUrl: string | null;
  role: string;
}

export interface UserProfile {
  id: number;
  userId: number;
  displayName: string;
  institution: string;
  researchField: string;
  bio: string;
  preferredLevel: 'beginner' | 'intermediate' | 'advanced';
  themePreference: 'light' | 'dark';
  updatedAt: string;
}

export interface ResearchCollection {
  id: number;
  name: string;
  description: string;
  createdAt: string;
}

export interface DocumentItem {
  id: number;
  collectionId: number | null;
  title: string;
  originalFilename: string;
  fileHash: string;
  fileSizeBytes: number;
  storageProvider?: 'local' | 'gcs';
  storageBucket?: string | null;
  storageObjectKey?: string | null;
  mimeType?: string;
  storageMigratedAt?: string | null;
  pageCount: number;
  status: 'queued' | 'extracting' | 'ocr_fallback' | 'embedding' | 'analyzing' | 'completed' | 'failed';
  errorMessage: string | null;
  extractionMethod: string;
  publicationYear: number | null;
  authors: string[];
  topics: string[];
  abstract: string;
  reviewStatus: 'ai_generated' | 'reviewed' | 'approved';
  reviewedAt: string | null;
  primaryDiscipline?: string;
  secondaryDisciplines?: string[];
  subfield?: string;
  documentType?: string;
  ragVersion?: string;
  embeddingModel?: string | null;
  embeddingDims?: number | null;
  indexedChunkCount?: number;
  embeddedChunkCount?: number;
  lastIndexedAt?: string | null;
  hasAnalysis?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StorageUsageSummary {
  usedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  usagePercent: number;
  maxUploadFileBytes: number;
  totalDocuments: number;
  cloudDocuments: number;
  localDocuments: number;
  gcs: {
    configured: boolean;
    bucketConfigured: boolean;
    bucketName: string | null;
    projectId: string | null;
    signedUrlTtlSeconds: number;
    allowLocalFallback: boolean;
  };
}

export interface DocumentStorageInfo {
  documentId: number;
  originalFilename: string;
  fileHash: string;
  fileSizeBytes: number;
  mimeType: string;
  storageMigratedAt: string | null;
  storage: {
    provider: 'gcs' | 'local';
    exists: boolean;
    bucket: string | null;
    objectKey: string | null;
    sizeBytes: number | null;
    contentType: string;
    sha256: string | null;
    md5Hash: string | null;
    updatedAt: string | null;
  };
}

export interface DocumentPage {
  id: number;
  documentId: number;
  pageNumber: number;
  textContent: string;
  charCount: number;
}

export interface SimplificationLevel {
  summary: string;
  keyConcepts: Array<{ term: string; explanation: string }>;
  methodologyExplained: string;
  mathAndAlgorithms: string;
  takeaways: string[];
}

export interface KeyTermEntry {
  term: string;
  definition: string;
  prerequisite?: string;
}

export interface PaperAnalysis {
  id: number;
  documentId: number;
  title: string;
  authors: string[];
  abstract: string;
  publicationYear: number | null;
  researchProblem: string;
  objectives: string[];
  researchQuestions: string[];
  methodology: string;
  algorithms: string[];
  datasets: string[];
  experimentalSetup: string;
  results: string;
  limitations: string[];
  futureDirections: string[];
  topics: string[];
  keyTerms: KeyTermEntry[];
  prerequisites: string[];
  simplifications: {
    beginner?: SimplificationLevel;
    intermediate?: SimplificationLevel;
    advanced?: SimplificationLevel;
    extendedAnalysis?: {
      keyFindings: string[];
      researchContributions: string[];
      conclusion: string;
    };
  };
  reviewStatus: 'ai_generated' | 'reviewed' | 'approved';
  approvedAt: string | null;
  updatedAt: string;
}

export interface CitationRef {
  documentId: number;
  title: string;
  authors?: string[];
  publicationYear?: number | null;
  pageNumber: number;
  excerpt: string;
  pageEnd?: number | null;
  sectionName?: string;
  canonicalSection?: string;
  chunkId?: number | null;
  chunkType?: 'text' | 'table' | 'equation' | 'figure_caption' | 'references';
  retrievalScore?: number;
  semanticScore?: number;
  lexicalScore?: number;
  ftsScore?: number;
  discipline?: string;
  rankMethod?: string;
}

export interface ConversationItem {
  id: number;
  title: string;
  documentIds: number[];
  createdAt: string;
  updatedAt: string;
}

export interface RagEvidenceRefPreview {
  sourceNumber: number;
  chunkId: number | null;
  documentId: number;
  title: string;
  authors?: string[];
  publicationYear?: number | null;
  discipline?: string;
  pageNumber: number;
  pageEnd?: number | null;
  sectionName: string;
  canonicalSection: string;
  chunkType: string;
  excerpt: string;
  score: number;
  semanticScore: number;
  ftsScore: number;
  lexicalScore: number;
  trigramScore?: number;
  rankMethod: string;
  citedInline: boolean;
}

export interface ChatMessage {
  id: number;
  conversationId: number;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationRef[];
  evidenceRefs?: RagEvidenceRefPreview[];
  uncertaintyNote: string | null;
  followUpQuestions: string[];
  createdAt: string;
}

export interface ComparisonDimension {
  dimension: string;
  values: Array<{
    documentId: number;
    title: string;
    finding: string;
    pageRef?: number | null;
  }>;
  synthesis: string;
}

export interface PaperComparison {
  id: number;
  title: string;
  documentIds: number[];
  matrix: ComparisonDimension[];
  summary: string;
  reviewStatus: 'ai_generated' | 'reviewed' | 'approved';
  approvedAt: string | null;
  createdAt: string;
}

export interface ResearchGap {
  id: number;
  title: string;
  description: string;
  category: 'author_reported' | 'evidence_supported' | 'ai_hypothesis';
  evidence: Array<{
    documentId: number;
    title: string;
    pageNumber: number;
    quote: string;
  }>;
  sourceDocumentIds: number[];
  potentialDirection: string;
  verificationStatus: 'ai_generated' | 'reviewed' | 'verified';
  verifiedAt: string | null;
  createdAt: string;
}

export interface SavedInsight {
  id: number;
  documentId: number | null;
  title: string;
  content: string;
  category: 'insight' | 'note' | 'simplification' | 'comparison' | 'gap' | 'literature_reference';
  sourceRef: string;
  createdAt: string;
}

export interface LearningProgressItem {
  id: number;
  documentId: number;
  conceptsExplored: string[];
  prerequisitesChecked: string[];
  quizAttempts: Array<{
    id: string;
    score: number;
    total: number;
    completedAt: string;
    topicFocus?: string;
  }>;
  notes: string;
  masteryPercent: number;
  completed: boolean;
  updatedAt: string;
}

export interface ActivityLog {
  id: number;
  actionType: string;
  description: string;
  documentId: number | null;
  createdAt: string;
}

export interface DashboardData {
  stats: {
    totalPapers: number;
    analyzedPapers: number;
    activeProjects: number;
    totalProjects: number;
    archivedProjects: number;
    pendingTasks: number;
    failedTasks: number;
    uniqueTopics: number;
    savedInsights: number;
    collections?: number;
    comparisons: number;
    researchGaps: number;
    verifiedGaps: number;
    averageMastery: number;
  };
  topTopics: Array<{ topic: string; count: number }>;
  publicationsByYear: Array<{ year: number; count: number }>;
  recentPapers: DocumentItem[];
  recentInsights: SavedInsight[];
  recentActivities: ActivityLog[];
}

export interface GraphData {
  nodes: Array<{
    id: string;
    label: string;
    type: 'paper' | 'author' | 'topic' | 'algorithm' | 'dataset' | 'methodology';
    documentId?: number;
    weight: number;
    detail?: string;
  }>;
  edges: Array<{ source: string; target: string; relation: string }>;
  paperCount: number;
}

export interface EvolutionData {
  publicationsByYear: Array<{ year: number; count: number; papers: string[] }>;
  years: number[];
  topTopics: Array<{ topic: string; total: number; series: Array<{ year: number; count: number }> }>;
  algorithmAdoption: Array<{ algorithm: string; count: number; years: number[] }>;
  timeline: Array<{
    documentId: number;
    title: string;
    publicationYear: number | null;
    topics: string[];
    algorithms: string[];
    methodology: string;
    authors: string[];
  }>;
  undatedCount: number;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  concept: string;
}
