import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from 'drizzle-orm/pg-core';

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

export interface GapEvidenceRef {
  documentId: number;
  title: string;
  pageNumber: number;
  quote: string;
}

export interface QuizAttempt {
  id: string;
  score: number;
  total: number;
  completedAt: string;
  topicFocus?: string;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull().default('Researcher'),
  photoUrl: text('photo_url'),
  role: text('role').notNull().default('researcher'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const userProfiles = pgTable('user_profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  displayName: text('display_name').notNull().default('Researcher'),
  institution: text('institution').notNull().default(''),
  researchField: text('research_field').notNull().default(''),
  bio: text('bio').notNull().default(''),
  preferredLevel: text('preferred_level').notNull().default('intermediate'),
  themePreference: text('theme_preference').notNull().default('light'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const researchCollections = pgTable(
  'research_collections',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_collections_user').on(table.userId)]
);

export const documents = pgTable(
  'documents',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    collectionId: integer('collection_id').references(() => researchCollections.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    originalFilename: text('original_filename').notNull(),
    storedFilename: text('stored_filename').notNull(),
    storageProvider: text('storage_provider').notNull().default('local'), // local | gcs
    storageBucket: text('storage_bucket'),
    storageObjectKey: text('storage_object_key'),
    mimeType: text('mime_type').notNull().default('application/pdf'),
    storageMigratedAt: timestamp('storage_migrated_at'),
    fileHash: text('file_hash').notNull(),
    fileSizeBytes: integer('file_size_bytes').notNull(),
    pageCount: integer('page_count').notNull().default(0),
    status: text('status').notNull().default('queued'),
    errorMessage: text('error_message'),
    extractionMethod: text('extraction_method').notNull().default('text'),
    publicationYear: integer('publication_year'),
    authors: jsonb('authors').$type<string[]>().notNull().default([]),
    topics: jsonb('topics').$type<string[]>().notNull().default([]),
    abstract: text('abstract').notNull().default(''),
    reviewStatus: text('review_status').notNull().default('ai_generated'),
    reviewedAt: timestamp('reviewed_at'),
    // Multidisciplinary RAG & Indexing metadata
    primaryDiscipline: text('primary_discipline').notNull().default('interdisciplinary'),
    secondaryDisciplines: jsonb('secondary_disciplines').$type<string[]>().notNull().default([]),
    subfield: text('subfield').notNull().default(''),
    documentType: text('document_type').notNull().default('research_paper'),
    ragVersion: text('rag_version').notNull().default('v1'),
    embeddingModel: text('embedding_model'),
    embeddingDims: integer('embedding_dims'),
    indexedChunkCount: integer('indexed_chunk_count').notNull().default(0),
    embeddedChunkCount: integer('embedded_chunk_count').notNull().default(0),
    lastIndexedAt: timestamp('last_indexed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_documents_user').on(table.userId),
    uniqueIndex('uq_documents_user_hash').on(table.userId, table.fileHash),
    index('idx_documents_status').on(table.status),
    index('idx_documents_user_status_upd').on(table.userId, table.status, table.updatedAt),
    index('idx_documents_user_discipline').on(table.userId, table.primaryDiscipline),
  ]
);

export const documentPages = pgTable(
  'document_pages',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    pageNumber: integer('page_number').notNull(),
    textContent: text('text_content').notNull(),
    charCount: integer('char_count').notNull().default(0),
  },
  (table) => [index('idx_pages_doc').on(table.documentId, table.pageNumber)]
);

export const documentSections = pgTable(
  'document_sections',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sectionOrder: integer('section_order').notNull().default(0),
    sectionName: text('section_name').notNull(),
    canonicalType: text('canonical_type').notNull().default('other'),
    startPage: integer('start_page').notNull().default(1),
    endPage: integer('end_page').notNull().default(1),
    charCount: integer('char_count').notNull().default(0),
    summary: text('summary').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_doc_sections_doc').on(table.documentId, table.sectionOrder),
    index('idx_doc_sections_user_doc').on(table.userId, table.documentId),
    index('idx_doc_sections_user_type').on(table.userId, table.canonicalType),
  ]
);

export const documentChunks = pgTable(
  'document_chunks',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sectionId: integer('section_id').references(() => documentSections.id, {
      onDelete: 'set null',
    }),
    sectionName: text('section_name').notNull().default('Document Body'),
    canonicalSection: text('canonical_section').notNull().default('other'),
    parentChunkId: integer('parent_chunk_id'),
    chunkLevel: text('chunk_level').notNull().default('child'), // parent | child
    chunkType: text('chunk_type').notNull().default('text'), // text | table | equation | figure_caption | references
    pageNumber: integer('page_number').notNull(),
    pageEnd: integer('page_end'),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash'),
    tokenEstimate: integer('token_estimate').notNull().default(0),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    embedding: jsonb('embedding').$type<number[] | null>(),
    embeddingModel: text('embedding_model'),
    embeddingDims: integer('embedding_dims'),
    embeddingVector: vector('embedding_vector', { dimensions: 3072 }),
    embeddingUpdatedAt: timestamp('embedding_updated_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_chunks_doc').on(table.documentId),
    index('idx_chunks_user').on(table.userId),
    index('idx_chunks_user_doc').on(table.userId, table.documentId),
    index('idx_chunks_user_doc_sec').on(table.userId, table.documentId, table.canonicalSection),
    index('idx_chunks_doc_hash').on(table.documentId, table.contentHash),
    index('idx_chunks_parent').on(table.documentId, table.parentChunkId),
    index('idx_chunks_user_level').on(table.userId, table.chunkLevel),
  ]
);

export const analysisResults = pgTable(
  'analysis_results',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    authors: jsonb('authors').$type<string[]>().notNull().default([]),
    abstract: text('abstract').notNull().default(''),
    publicationYear: integer('publication_year'),
    researchProblem: text('research_problem').notNull().default(''),
    objectives: jsonb('objectives').$type<string[]>().notNull().default([]),
    researchQuestions: jsonb('research_questions').$type<string[]>().notNull().default([]),
    methodology: text('methodology').notNull().default(''),
    algorithms: jsonb('algorithms').$type<string[]>().notNull().default([]),
    datasets: jsonb('datasets').$type<string[]>().notNull().default([]),
    experimentalSetup: text('experimental_setup').notNull().default(''),
    results: text('results').notNull().default(''),
    limitations: jsonb('limitations').$type<string[]>().notNull().default([]),
    futureDirections: jsonb('future_directions').$type<string[]>().notNull().default([]),
    topics: jsonb('topics').$type<string[]>().notNull().default([]),
    keyTerms: jsonb('key_terms').$type<KeyTermEntry[]>().notNull().default([]),
    prerequisites: jsonb('prerequisites').$type<string[]>().notNull().default([]),
    simplifications: jsonb('simplifications').$type<{
      beginner?: SimplificationLevel;
      intermediate?: SimplificationLevel;
      advanced?: SimplificationLevel;
      extendedAnalysis?: {
        keyFindings: string[];
        researchContributions: string[];
        conclusion: string;
      };
    }>().notNull().default({}),
    reviewStatus: text('review_status').notNull().default('ai_generated'),
    approvedAt: timestamp('approved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_analysis_user').on(table.userId)]
);

export const conversations = pgTable(
  'conversations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    documentIds: jsonb('document_ids').$type<number[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_conversations_user').on(table.userId)]
);

export const messages = pgTable(
  'messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(),
    content: text('content').notNull(),
    citations: jsonb('citations').$type<CitationRef[]>().notNull().default([]),
    uncertaintyNote: text('uncertainty_note'),
    followUpQuestions: jsonb('follow_up_questions').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_messages_conv').on(table.conversationId),
    index('idx_messages_conv_created').on(table.conversationId, table.createdAt),
  ]
);

export const paperComparisons = pgTable(
  'paper_comparisons',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    documentIds: jsonb('document_ids').$type<number[]>().notNull().default([]),
    matrix: jsonb('matrix').$type<ComparisonDimension[]>().notNull().default([]),
    summary: text('summary').notNull().default(''),
    reviewStatus: text('review_status').notNull().default('ai_generated'),
    approvedAt: timestamp('approved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_comparisons_user').on(table.userId)]
);

export const researchGaps = pgTable(
  'research_gaps',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull(), // author_reported | evidence_supported | ai_hypothesis
    evidence: jsonb('evidence').$type<GapEvidenceRef[]>().notNull().default([]),
    sourceDocumentIds: jsonb('source_document_ids').$type<number[]>().notNull().default([]),
    potentialDirection: text('potential_direction').notNull().default(''),
    verificationStatus: text('verification_status').notNull().default('ai_generated'), // ai_generated | reviewed | verified
    verifiedAt: timestamp('verified_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_gaps_user').on(table.userId)]
);

export const savedInsights = pgTable(
  'saved_insights',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: integer('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    content: text('content').notNull(),
    category: text('category').notNull().default('insight'),
    sourceRef: text('source_ref').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_insights_user').on(table.userId)]
);

export const learningProgress = pgTable(
  'learning_progress',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    conceptsExplored: jsonb('concepts_explored').$type<string[]>().notNull().default([]),
    prerequisitesChecked: jsonb('prerequisites_checked').$type<string[]>().notNull().default([]),
    quizAttempts: jsonb('quiz_attempts').$type<QuizAttempt[]>().notNull().default([]),
    notes: text('notes').notNull().default(''),
    masteryPercent: integer('mastery_percent').notNull().default(0),
    completed: boolean('completed').notNull().default(false),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_learning_user_doc').on(table.userId, table.documentId)]
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    actionType: text('action_type').notNull(),
    description: text('description').notNull(),
    documentId: integer('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_activity_user').on(table.userId),
    index('idx_activity_user_created').on(table.userId, table.createdAt),
  ]
);

export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(userProfiles, {
    fields: [users.id],
    references: [userProfiles.userId],
  }),
  documents: many(documents),
  collections: many(researchCollections),
  conversations: many(conversations),
  comparisons: many(paperComparisons),
  gaps: many(researchGaps),
  insights: many(savedInsights),
  learningRecords: many(learningProgress),
  activities: many(activityLogs),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  owner: one(users, {
    fields: [documents.userId],
    references: [users.id],
  }),
  collection: one(researchCollections, {
    fields: [documents.collectionId],
    references: [researchCollections.id],
  }),
  pages: many(documentPages),
  chunks: many(documentChunks),
  analysis: one(analysisResults, {
    fields: [documents.id],
    references: [analysisResults.documentId],
  }),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  owner: one(users, {
    fields: [conversations.userId],
    references: [users.id],
  }),
  messages: many(messages),
}));

// ==========================================
// UNDERSTANDX AI MULTILINGUAL TEACHING ENGINE
// ==========================================
export interface UnderstandXExplanationPayload {
  conceptTitle: string;
  simpleDefinition: string;
  simpleUnderstanding: string;
  whyItMatters: string;
  howItWorks: string;
  stepByStep: Array<{ stepNumber: number; title: string; explanation: string }>;
  realWorldExamples: Array<{ level: string; title: string; scenario: string }>;
  analogy: {
    comparison: string;
    mapping: string;
    limitationNote: string;
  } | null;
  technicalExplanation: string;
  terminology: Array<{ term: string; meaning: string; englishTerm?: string }>;
  misconceptions: Array<{ misconception: string; correction: string }>;
  applications: string[];
  advantages: string[];
  limitations: string[];
  relatedConcepts: Array<{ concept: string; connection: string }>;
  summary: string;
  uncertaintyNote: string | null;
  sourceDistinction: string;
  suggestedFollowUps: string[];
  citations: CitationRef[];
  qualityReport?: {
    outputLanguage: string;
    requestedScript: 'native' | 'transliteration' | 'mixed';
    resolvedScript: 'native' | 'transliteration' | 'mixed';
    scriptFallbackUsed: boolean;
    scriptFallbackReason: string | null;
    scriptConsistent: boolean;
    leakedNativeCharCount: number;
    leakedSample: string | null;
    codeSwitchingMode: 'off' | 'on' | 'auto';
    preservedTechTerms: string[];
    explanationDepth: 'concise' | 'standard' | 'deep';
    teachingStyle: 'teacher' | 'socratic' | 'practical' | 'academic';
    qualityScore: number;
    notes: string[];
  };
}

export interface UnderstandXQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  concept: string;
  explanation: string;
}

export interface UnderstandXEvaluationFeedback {
  questionId: string;
  isCorrect: boolean;
  selectedIndex: number;
  correctIndex: number;
  teacherFeedback: string;
  remediationHint: string;
}

export const understandxPreferences = pgTable('understandx_preferences', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  preferredLanguage: text('preferred_language').notNull().default('en'),
  scriptMode: text('script_mode').notNull().default('native'), // native | transliteration | mixed
  codeSwitching: boolean('code_switching').notNull().default(true),
  codeSwitchingMode: text('code_switching_mode').notNull().default('auto'), // off | on | auto
  techTermMode: text('tech_term_mode').notNull().default('keep_english'), // keep_english | bilingual | translated
  defaultLevel: text('default_level').notNull().default('intermediate'), // beginner | intermediate | advanced | research
  explanationDepth: text('explanation_depth').notNull().default('standard'), // concise | standard | deep
  teachingStyle: text('teaching_style').notNull().default('teacher'), // teacher | socratic | practical | academic
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const understandxSessions = pgTable(
  'understandx_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: integer('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    sectionLabel: text('section_label'),
    language: text('language').notNull().default('en'),
    scriptMode: text('script_mode').notNull().default('native'),
    level: text('level').notNull().default('intermediate'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_ux_sessions_user').on(table.userId),
    index('idx_ux_sessions_user_upd').on(table.userId, table.updatedAt),
  ]
);

export const understandxMessages = pgTable(
  'understandx_messages',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => understandxSessions.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(), // user | assistant
    question: text('question').notNull().default(''),
    excerptContext: text('excerpt_context'),
    detectedLanguage: text('detected_language'),
    language: text('language').notNull().default('en'),
    scriptMode: text('script_mode').notNull().default('native'),
    level: text('level').notNull().default('intermediate'),
    actionType: text('action_type').notNull().default('explain'), // explain | follow_up | re_explain | translate
    payload: jsonb('payload').$type<UnderstandXExplanationPayload | null>(),
    saved: boolean('saved').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_ux_messages_session').on(table.sessionId),
    index('idx_ux_messages_user').on(table.userId),
    index('idx_ux_messages_sess_created').on(table.sessionId, table.createdAt),
    index('idx_ux_messages_user_saved').on(table.userId, table.saved, table.createdAt),
  ]
);

export const understandxAssessments = pgTable(
  'understandx_assessments',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sessionId: integer('session_id').references(() => understandxSessions.id, {
      onDelete: 'set null',
    }),
    messageId: integer('message_id').references(() => understandxMessages.id, {
      onDelete: 'set null',
    }),
    conceptTitle: text('concept_title').notNull(),
    language: text('language').notNull().default('en'),
    level: text('level').notNull().default('intermediate'),
    questions: jsonb('questions').$type<UnderstandXQuizQuestion[]>().notNull().default([]),
    userAnswers: jsonb('user_answers').$type<Record<string, number>>().notNull().default({}),
    feedback: jsonb('feedback').$type<UnderstandXEvaluationFeedback[]>().notNull().default([]),
    score: integer('score'),
    total: integer('total').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [index('idx_ux_assessments_user').on(table.userId)]
);

// ==========================================
// PERFORMANCE, JOBS & AI EVALUATION TABLES
// ==========================================
export const telemetryEvents = pgTable(
  'telemetry_events',
  {
    id: serial('id').primaryKey(),
    requestId: text('request_id').notNull().default(''),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    category: text('category').notNull(), // api | db | llm | retrieval | pdf | cache
    operation: text('operation').notNull(),
    model: text('model'),
    latencyMs: integer('latency_ms').notNull().default(0),
    ttftMs: integer('ttft_ms'),
    retrievalMs: integer('retrieval_ms'),
    dbMs: integer('db_ms'),
    inputTokensEst: integer('input_tokens_est'),
    outputTokensEst: integer('output_tokens_est'),
    costUsdMicros: integer('cost_usd_micros').notNull().default(0), // micro-USD for integer precision
    cacheHit: boolean('cache_hit').notNull().default(false),
    status: text('status').notNull().default('ok'), // ok | error | fallback | cancelled
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_telemetry_created').on(table.createdAt),
    index('idx_telemetry_cat_created').on(table.category, table.createdAt),
    index('idx_telemetry_user').on(table.userId),
  ]
);

export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: serial('id').primaryKey(),
    jobUid: text('job_uid').notNull().unique(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    jobType: text('job_type').notNull(), // document_process | compare | gap_analysis | evolution
    documentId: integer('document_id').references(() => documents.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('queued'), // queued | running | completed | failed | cancelled
    progress: integer('progress').notNull().default(0),
    stage: text('stage').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(2),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown> | null>(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_jobs_user_status').on(table.userId, table.status),
    index('idx_jobs_created').on(table.createdAt),
  ]
);

export interface EvalCaseResult {
  id: string;
  category: string;
  prompt: string;
  language: string;
  passed: boolean;
  latencyMs: number;
  correctnessScore: number; // 0..1
  citationPrecision: number; // 0..1
  citationCompleteness: number; // 0..1
  faithfulnessScore: number; // 0..1
  retrievalRelevance: number; // 0..1
  hallucinationFlag: boolean;
  languageQuality: number; // 0..1
  instructionFollowing: number; // 0..1
  model: string;
  notes: string;
}

export const evalRuns = pgTable(
  'eval_runs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    runName: text('run_name').notNull(),
    mode: text('mode').notNull().default('live'), // live | retrieval_only
    modelSummary: text('model_summary').notNull().default(''),
    totalCases: integer('total_cases').notNull().default(0),
    passedCases: integer('passed_cases').notNull().default(0),
    avgCorrectness: integer('avg_correctness').notNull().default(0), // basis points 0..10000
    avgCitationPrecision: integer('avg_citation_precision').notNull().default(0),
    avgFaithfulness: integer('avg_faithfulness').notNull().default(0),
    avgRetrievalRelevance: integer('avg_retrieval_relevance').notNull().default(0),
    hallucinationRate: integer('hallucination_rate').notNull().default(0),
    avgLanguageQuality: integer('avg_language_quality').notNull().default(0),
    avgLatencyMs: integer('avg_latency_ms').notNull().default(0),
    p95LatencyMs: integer('p95_latency_ms').notNull().default(0),
    results: jsonb('results').$type<EvalCaseResult[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_eval_runs_created').on(table.createdAt)]
);

// ==========================================
// EVIDENCE-BACKED RESEARCH ARTICLE GENERATOR
// Multi-Agent: Researcher -> Writer -> Critic
// ==========================================

export interface ArticleCriticIssue {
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

export interface ArticleDraftValidationSummary {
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

export const articleWorkflows = pgTable(
  'article_workflows',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    topic: text('topic').notNull().default(''),
    sourceNotes: text('source_notes').notNull(),
    sourceDocumentIds: jsonb('source_document_ids').$type<number[]>().notNull().default([]),
    targetWordCount: integer('target_word_count').notNull().default(200),
    // queued | researching | validating_evidence | writing | critiquing | revising | approved | needs_human_review | insufficient_evidence | failed | cancelled
    status: text('status').notNull().default('queued'),
    currentStage: text('current_stage').notNull().default('queued'),
    currentReviewRound: integer('current_review_round').notNull().default(0),
    maxReviewRounds: integer('max_review_rounds').notNull().default(3),
    activeDraftId: integer('active_draft_id'),
    finalApproved: boolean('final_approved').notNull().default(false),
    // unreviewed | approved | rejected (explicit human review distinct from automated Critic approval)
    humanReviewStatus: text('human_review_status').notNull().default('unreviewed'),
    humanReviewNote: text('human_review_note'),
    humanReviewedAt: timestamp('human_reviewed_at'),
    keyConcepts: jsonb('key_concepts').$type<string[]>().notNull().default([]),
    contradictions: jsonb('contradictions').$type<string[]>().notNull().default([]),
    missingInformation: jsonb('missing_information').$type<string[]>().notNull().default([]),
    extractedFactCount: integer('extracted_fact_count').notNull().default(0),
    totalClaimCount: integer('total_claim_count').notNull().default(0),
    supportedClaimCount: integer('supported_claim_count').notNull().default(0),
    rejectedClaimCount: integer('rejected_claim_count').notNull().default(0),
    latestScore: integer('latest_score'),
    errorMessage: text('error_message'),
    idempotencyKey: text('idempotency_key'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_wf_user').on(table.userId),
    index('idx_article_wf_user_created').on(table.userId, table.createdAt),
    index('idx_article_wf_status').on(table.status),
    index('idx_article_wf_idempotency').on(table.userId, table.idempotencyKey),
  ]
);

export const articleEvidence = pgTable(
  'article_evidence',
  {
    id: serial('id').primaryKey(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    evidenceId: text('evidence_id').notNull(), // E001, E002, ...
    claim: text('claim').notNull(),
    sourceText: text('source_text').notNull(),
    sourceLocation: text('source_location').notNull().default('Note excerpt'),
    confidenceBps: integer('confidence_bps').notNull().default(0), // 0..10000 (model-reported, NOT proof of accuracy)
    sourceVerified: boolean('source_verified').notNull().default(false), // deterministic match against supplied notes
    verificationNote: text('verification_note'),
    isAmbiguous: boolean('is_ambiguous').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_ev_workflow').on(table.workflowId),
    index('idx_article_ev_user').on(table.userId),
    index('idx_article_ev_wf_eid').on(table.workflowId, table.evidenceId),
  ]
);

export const articleDrafts = pgTable(
  'article_drafts',
  {
    id: serial('id').primaryKey(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    version: integer('version').notNull().default(1), // 1 = initial draft, 2..4 = revisions
    reviewRound: integer('review_round').notNull().default(0), // 0 = initial, 1..3 = post-critic revision
    articleText: text('article_text').notNull(),
    wordCount: integer('word_count').notNull().default(0),
    modelUsed: text('model_used').notNull().default('gemini-helium'),
    validationSummary: jsonb('validation_summary').$type<ArticleDraftValidationSummary | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_drafts_wf').on(table.workflowId, table.version),
    index('idx_article_drafts_user').on(table.userId),
  ]
);

export const articleClaims = pgTable(
  'article_claims',
  {
    id: serial('id').primaryKey(),
    draftId: integer('draft_id')
      .references(() => articleDrafts.id, { onDelete: 'cascade' })
      .notNull(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    claimId: text('claim_id').notNull(), // C001, C002, ...
    text: text('text').notNull(),
    evidenceIds: jsonb('evidence_ids').$type<string[]>().notNull().default([]),
    invalidEvidenceIds: jsonb('invalid_evidence_ids').$type<string[]>().notNull().default([]),
    // verified | uncertain | unsupported
    verificationStatus: text('verification_status').notNull().default('uncertain'),
    verificationNote: text('verification_note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_claims_draft').on(table.draftId),
    index('idx_article_claims_wf').on(table.workflowId),
    index('idx_article_claims_user').on(table.userId),
  ]
);

export const articleCriticReviews = pgTable(
  'article_critic_reviews',
  {
    id: serial('id').primaryKey(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    draftId: integer('draft_id')
      .references(() => articleDrafts.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    reviewRound: integer('review_round').notNull(), // 1..3
    approved: boolean('approved').notNull().default(false), // raw critic decision
    effectiveApproved: boolean('effective_approved').notNull().default(false), // critic + deterministic validation
    overallScore: integer('overall_score').notNull().default(0), // 0..100
    wordCount: integer('word_count').notNull().default(0),
    wordCountOk: boolean('word_count_ok').notNull().default(false),
    issues: jsonb('issues').$type<ArticleCriticIssue[]>().notNull().default([]),
    feedbackForWriter: text('feedback_for_writer').notNull().default(''),
    missingInformation: jsonb('missing_information').$type<string[]>().notNull().default([]),
    contradictions: jsonb('contradictions').$type<string[]>().notNull().default([]),
    modelUsed: text('model_used').notNull().default('gemini-helium'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_reviews_wf').on(table.workflowId, table.reviewRound),
    index('idx_article_reviews_user').on(table.userId),
  ]
);

export const articleRevisions = pgTable(
  'article_revisions',
  {
    id: serial('id').primaryKey(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    fromDraftId: integer('from_draft_id')
      .references(() => articleDrafts.id, { onDelete: 'cascade' })
      .notNull(),
    toDraftId: integer('to_draft_id')
      .references(() => articleDrafts.id, { onDelete: 'cascade' })
      .notNull(),
    reviewId: integer('review_id').references(() => articleCriticReviews.id, {
      onDelete: 'set null',
    }),
    reviewRound: integer('review_round').notNull(),
    feedbackApplied: text('feedback_applied').notNull().default(''),
    changeSummary: text('change_summary').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_revisions_wf').on(table.workflowId, table.reviewRound),
    index('idx_article_revisions_user').on(table.userId),
  ]
);

export const articleExecutionLogs = pgTable(
  'article_execution_logs',
  {
    id: serial('id').primaryKey(),
    workflowId: integer('workflow_id')
      .references(() => articleWorkflows.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    // Orchestrator | Researcher | EvidenceValidator | Writer | Critic | HumanReview
    agentName: text('agent_name').notNull(),
    // started | completed | rejected | approved | failed | cancelled
    status: text('status').notNull(),
    reviewRound: integer('review_round').notNull().default(0),
    extractedFactsCount: integer('extracted_facts_count').notNull().default(0),
    articleClaimsCount: integer('article_claims_count').notNull().default(0),
    supportedClaimsCount: integer('supported_claims_count').notNull().default(0),
    rejectedClaimsCount: integer('rejected_claims_count').notNull().default(0),
    approvalDecision: text('approval_decision'), // approved | rejected | needs_human_review | insufficient_evidence | null
    revisionFeedback: text('revision_feedback'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_article_logs_wf').on(table.workflowId, table.createdAt),
    index('idx_article_logs_user').on(table.userId),
    index('idx_article_logs_agent').on(table.agentName),
  ]
);

// ==========================================
// EVIDENCE VERIFICATION ENGINE
// Multidisciplinary claim extraction, hybrid retrieval,
// grounded classification, and contradiction detection
// ==========================================

export type VerificationDomain =
  | 'engineering'
  | 'computer_science'
  | 'medicine'
  | 'pharmacy'
  | 'biotechnology'
  | 'biology'
  | 'chemistry'
  | 'physics'
  | 'agriculture'
  | 'psychology'
  | 'economics'
  | 'interdisciplinary';

export type VerificationStatus =
  | 'directly_supported'
  | 'partially_supported'
  | 'not_supported'
  | 'conflicting_evidence'
  | 'insufficient_evidence';

export type ClaimCategory =
  | 'finding'
  | 'metric'
  | 'statistical'
  | 'methodology'
  | 'dataset'
  | 'limitation'
  | 'comparison'
  | 'mechanism'
  | 'clinical_outcome'
  | 'objective'
  | 'conclusion'
  | 'future_recommendation';

export type EpistemicType =
  | 'demonstrated_finding'
  | 'hypothesis'
  | 'author_opinion'
  | 'methodological_statement'
  | 'limitation_report'
  | 'future_recommendation';

export type EvidenceStrengthTier =
  | 'strong'
  | 'moderate'
  | 'limited'
  | 'preliminary'
  | 'insufficient';

export interface EvidenceQualityCriterion {
  id:
    | 'source_relevance'
    | 'quote_traceability'
    | 'methodological_transparency'
    | 'sample_dataset_info'
    | 'statistical_reporting'
    | 'reproducibility_cues'
    | 'limitations_bias_consistency';
  label: string;
  rating: 'met' | 'partial' | 'missing' | 'not_applicable';
  detail: string;
}

export interface EvidenceQualityAssessment {
  strengthTier: EvidenceStrengthTier;
  summary: string;
  statisticalSignificanceDetected: boolean;
  statisticalSignificanceNote: string;
  criteria: EvidenceQualityCriterion[];
  crossStudyConsistency: 'single_paper' | 'consistent' | 'mixed' | 'conflicting' | 'not_assessed';
}

export interface VerificationEvidenceRef {
  pageNumber: number;
  paperSection: string;
  quote: string;
  surroundingContext: string;
  chunkIndex: number | null;
  retrievalScore: number; // 0..1
  semanticScore: number; // 0..1
  lexicalScore: number; // 0..1
  quoteVerified: boolean;
  quoteMatchType: 'exact' | 'lexical' | 'unverified';
  quoteOverlap: number; // 0..1
  hasTableCue: boolean;
  hasStatisticalCue: boolean;
  ocrUncertain: boolean;
  documentId?: number;
  documentTitle?: string;
  authors?: string[];
  publicationYear?: number | null;
  stance?: 'supporting' | 'contradicting' | 'qualifying' | 'context';
  rerankMethod?: string;
}

export interface VerificationContradiction {
  id: string;
  comparisonType:
    | 'abstract_vs_results'
    | 'results_vs_conclusion'
    | 'cross_section'
    | 'table_vs_narrative'
    | 'summary_vs_source'
    | 'cross_paper';
  classification: 'true_contradiction' | 'context_difference';
  severity: 'high' | 'medium' | 'low';
  description: string;
  statementA: string;
  sectionA: string;
  pageA: number | null;
  statementB: string;
  sectionB: string;
  pageB: number | null;
  contextExplanation: string;
  documentIdA?: number;
  documentTitleA?: string;
  documentIdB?: number;
  documentTitleB?: string;
  disagreementAxis?:
    | 'outcome'
    | 'conclusion'
    | 'dataset'
    | 'methodology'
    | 'population'
    | 'metric'
    | 'condition';
}

export interface VerificationClaimMeta {
  epistemicType: EpistemicType;
  qualityAssessment: EvidenceQualityAssessment;
  hasCounterEvidence?: boolean;
}

export interface VerificationRetrievalStats {
  totalChunksSearched: number;
  embeddingsAvailable: boolean;
  lexicalFallbackUsed: boolean;
  avgRetrievalMs: number;
  verifiedQuotesCount: number;
  unverifiedQuotesRejected: number;
  ocrPagesPresent: boolean;
  pageReferenceValidityRate: number; // 0..1
  ragEngine?: 'rag_v2_hybrid_rrf' | 'legacy_local';
  vectorBackend?: 'pgvector' | 'jsonb' | 'fts_only' | 'none';
  conflictingEvidenceCount?: number;
  epistemicBreakdown?: Record<string, number>;
  qualityBreakdown?: Record<string, number>;
  claimMetaByClaimId?: Record<string, VerificationClaimMeta>;
}

export type SynthesisGapClassification =
  | 'explicitly_reported'
  | 'evidence_derived'
  | 'hypothesis_for_investigation';

export interface SynthesisGapItem {
  id: string;
  title: string;
  description: string;
  classification: SynthesisGapClassification;
  dbCategory: 'author_reported' | 'evidence_supported' | 'ai_hypothesis';
  sourceDocumentIds: number[];
  sourceReferences: Array<{
    documentId: number;
    documentTitle: string;
    pageNumber: number | null;
    section: string;
    quote: string;
  }>;
  potentialDirection: string;
  rationale: string;
}

export interface EvidenceGraphNode {
  id: string;
  type: 'paper' | 'claim' | 'evidence' | 'contradiction';
  label: string;
  documentId?: number;
  pageNumber?: number | null;
  status?: VerificationStatus | 'true_contradiction' | 'context_difference';
  epistemicType?: EpistemicType;
  excerpt?: string;
}

export interface EvidenceGraphEdge {
  id: string;
  source: string;
  target: string;
  relation: 'contains_claim' | 'supports' | 'contradicts' | 'qualifies' | 'conflicts_with';
  label: string;
}

export interface EvidenceGraphPayload {
  nodes: EvidenceGraphNode[];
  edges: EvidenceGraphEdge[];
}

export interface SynthesisFindingItem {
  statement: string;
  explanation: string;
  sources: Array<{
    documentId: number;
    documentTitle: string;
    pageNumber: number | null;
    section: string;
  }>;
}

export interface CrossPaperSynthesisPayload {
  id?: number;
  title: string;
  documentIds: number[];
  documents: Array<{
    id: number;
    title: string;
    authors: string[];
    publicationYear: number | null;
    discipline: string;
  }>;
  overview: string;
  commonFindings: SynthesisFindingItem[];
  uniqueFindings: SynthesisFindingItem[];
  conflictingFindings: VerificationContradiction[];
  methodologicalComparison: {
    similarities: string[];
    differences: string[];
    byDocument: Array<{
      documentId: number;
      documentTitle: string;
      methodology: string;
      datasets: string[];
      algorithms: string[];
      limitations: string[];
    }>;
  };
  evidenceDistribution: Record<VerificationStatus, number>;
  unresolvedQuestions: string[];
  researchGaps: SynthesisGapItem[];
  evidenceGraph: EvidenceGraphPayload;
  createdAt: string;
}

export const evidenceVerificationRuns = pgTable(
  'evidence_verification_runs',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    analysisId: integer('analysis_id').references(() => analysisResults.id, {
      onDelete: 'set null',
    }),
    analysisVersion: integer('analysis_version').notNull().default(1),
    analysisUpdatedAt: timestamp('analysis_updated_at'),
    detectedDomain: text('detected_domain').notNull().default('interdisciplinary'),
    domainCriteria: jsonb('domain_criteria').$type<string[]>().notNull().default([]),
    extractionMethod: text('extraction_method').notNull().default('text'),
    ocrCaution: boolean('ocr_caution').notNull().default(false),
    modelUsed: text('model_used').notNull().default('gemini-helium'),
    totalClaims: integer('total_claims').notNull().default(0),
    directlySupportedCount: integer('directly_supported_count').notNull().default(0),
    partiallySupportedCount: integer('partially_supported_count').notNull().default(0),
    notSupportedCount: integer('not_supported_count').notNull().default(0),
    insufficientEvidenceCount: integer('insufficient_evidence_count').notNull().default(0),
    contradictionCount: integer('contradiction_count').notNull().default(0),
    contextDifferenceCount: integer('context_difference_count').notNull().default(0),
    avgRetrievalScoreBps: integer('avg_retrieval_score_bps').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    contradictions: jsonb('contradictions')
      .$type<VerificationContradiction[]>()
      .notNull()
      .default([]),
    summary: text('summary').notNull().default(''),
    retrievalStats: jsonb('retrieval_stats')
      .$type<VerificationRetrievalStats | null>(),
    status: text('status').notNull().default('completed'), // completed | failed
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_ev_runs_user_doc').on(table.userId, table.documentId, table.createdAt),
    index('idx_ev_runs_doc').on(table.documentId),
  ]
);

export const evidenceVerificationClaims = pgTable(
  'evidence_verification_claims',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id')
      .references(() => evidenceVerificationRuns.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    claimId: text('claim_id').notNull(), // CLM-001, ...
    claimStatement: text('claim_statement').notNull(),
    researchDomain: text('research_domain').notNull().default('interdisciplinary'),
    claimCategory: text('claim_category').notNull().default('finding'),
    sourceSection: text('source_section').notNull().default('Analysis'),
    // directly_supported | partially_supported | not_supported | insufficient_evidence
    status: text('status').notNull().default('insufficient_evidence'),
    reasoning: text('reasoning').notNull().default(''),
    evidenceLimitations: text('evidence_limitations').notNull().default(''),
    primaryPageNumber: integer('primary_page_number'),
    primarySection: text('primary_section'),
    evidenceRefs: jsonb('evidence_refs')
      .$type<VerificationEvidenceRef[]>()
      .notNull()
      .default([]),
    numericMismatches: jsonb('numeric_mismatches').$type<string[]>().notNull().default([]),
    quoteVerifiedCount: integer('quote_verified_count').notNull().default(0),
    downgradedReason: text('downgraded_reason'),
    hasConflict: boolean('has_conflict').notNull().default(false),
    confidenceBps: integer('confidence_bps').notNull().default(0), // 0..10000
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_ev_claims_run').on(table.runId),
    uniqueIndex('uq_ev_claims_run_claim').on(table.runId, table.claimId),
    index('idx_ev_claims_user_doc').on(table.userId, table.documentId),
    index('idx_ev_claims_status').on(table.status),
  ]
);

// ==========================================
// RAG EVIDENCE REFERENCES & VERSION CONFIG
// ==========================================
export const ragEvidenceRefs = pgTable(
  'rag_evidence_refs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    conversationId: integer('conversation_id').references(() => conversations.id, {
      onDelete: 'cascade',
    }),
    messageId: integer('message_id').references(() => messages.id, {
      onDelete: 'cascade',
    }),
    documentId: integer('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    chunkId: integer('chunk_id').references(() => documentChunks.id, {
      onDelete: 'set null',
    }),
    documentTitle: text('document_title').notNull(),
    pageNumber: integer('page_number').notNull(),
    pageEnd: integer('page_end'),
    sectionName: text('section_name').notNull().default('Document Body'),
    canonicalSection: text('canonical_section').notNull().default('other'),
    chunkType: text('chunk_type').notNull().default('text'),
    passage: text('passage').notNull(),
    retrievalScoreBps: integer('retrieval_score_bps').notNull().default(0), // 0..10000
    semanticScoreBps: integer('semantic_score_bps').notNull().default(0),
    lexicalScoreBps: integer('lexical_score_bps').notNull().default(0),
    ftsRankBps: integer('fts_rank_bps').notNull().default(0),
    rankMethod: text('rank_method').notNull().default('hybrid_rrf'),
    citedInline: boolean('cited_inline').notNull().default(false),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_rag_ev_message').on(table.messageId),
    index('idx_rag_ev_conv').on(table.conversationId),
    index('idx_rag_ev_user_doc').on(table.userId, table.documentId),
  ]
);

export const ragConfigs = pgTable(
  'rag_configs',
  {
    id: serial('id').primaryKey(),
    version: text('version').notNull().unique(),
    description: text('description').notNull().default(''),
    embeddingModel: text('embedding_model').notNull().default('gemini-embedding-2'),
    embeddingDims: integer('embedding_dims').notNull().default(3072),
    chunkTargetChars: integer('chunk_target_chars').notNull().default(1100),
    chunkOverlapChars: integer('chunk_overlap_chars').notNull().default(180),
    parentTargetChars: integer('parent_target_chars').notNull().default(2800),
    rrfK: integer('rrf_k').notNull().default(60),
    semanticWeightBps: integer('semantic_weight_bps').notNull().default(5500),
    ftsWeightBps: integer('fts_weight_bps').notNull().default(3000),
    trigramWeightBps: integer('trigram_weight_bps').notNull().default(1500),
    rerankEnabled: boolean('rerank_enabled').notNull().default(true),
    vectorBackend: text('vector_backend').notNull().default('pgvector'),
    isActive: boolean('is_active').notNull().default(true),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_rag_configs_active').on(table.isActive)]
);

// ==========================================
// RESEARCH PAPER STUDIO
// Academic document authoring, citations, reviews, and versioning
// ==========================================

export interface PaperVersionSectionSnapshot {
  sectionKey: string;
  heading: string;
  contentHtml: string;
  contentText: string;
  sectionOrder: number;
  status: 'empty' | 'draft' | 'completed';
  wordCount: number;
}

export const researchPapers = pgTable(
  'research_papers',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    domain: text('domain').notNull().default('interdisciplinary'),
    topic: text('topic').notNull().default(''),
    objectives: jsonb('objectives').$type<string[]>().notNull().default([]),
    keywords: jsonb('keywords').$type<string[]>().notNull().default([]),
    paperType: text('paper_type').notNull().default('research_article'),
    status: text('status').notNull().default('draft'), // draft | in_review | completed
    citationStyle: text('citation_style').notNull().default('ieee'), // ieee | apa | mla | chicago
    wordCount: integer('word_count').notNull().default(0),
    activeVersion: integer('active_version').notNull().default(1),
    lastSavedAt: timestamp('last_saved_at').defaultNow().notNull(),
    saveKind: text('save_kind').notNull().default('manual'), // manual | autosave
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_rps_papers_user').on(table.userId),
    index('idx_rps_papers_user_upd').on(table.userId, table.updatedAt),
  ]
);

export const researchPaperSections = pgTable(
  'research_paper_sections',
  {
    id: serial('id').primaryKey(),
    paperId: integer('paper_id')
      .references(() => researchPapers.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sectionKey: text('section_key').notNull(),
    heading: text('heading').notNull(),
    contentHtml: text('content_html').notNull().default(''),
    contentText: text('content_text').notNull().default(''),
    sectionOrder: integer('section_order').notNull().default(0),
    status: text('status').notNull().default('empty'), // empty | draft | completed
    wordCount: integer('word_count').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_rps_sections_paper_key').on(table.paperId, table.sectionKey),
    index('idx_rps_sections_paper').on(table.paperId, table.sectionOrder),
    index('idx_rps_sections_user').on(table.userId),
  ]
);

export const researchPaperReferences = pgTable(
  'research_paper_references',
  {
    id: serial('id').primaryKey(),
    paperId: integer('paper_id')
      .references(() => researchPapers.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: integer('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    entryType: text('entry_type').notNull().default('article'),
    title: text('title').notNull(),
    authors: jsonb('authors').$type<string[]>().notNull().default([]),
    year: integer('year'),
    journal: text('journal').notNull().default(''),
    volume: text('volume').notNull().default(''),
    issue: text('issue').notNull().default(''),
    pages: text('pages').notNull().default(''),
    publisher: text('publisher').notNull().default(''),
    doi: text('doi').notNull().default(''),
    url: text('url').notNull().default(''),
    abstract: text('abstract').notNull().default(''),
    citedPageRef: text('cited_page_ref').notNull().default(''),
    citationOrder: integer('citation_order').notNull().default(1),
    metadataVerified: boolean('metadata_verified').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_rps_refs_paper').on(table.paperId, table.citationOrder),
    index('idx_rps_refs_user').on(table.userId),
    index('idx_rps_refs_doc').on(table.documentId),
  ]
);

export const researchPaperCitations = pgTable(
  'research_paper_citations',
  {
    id: serial('id').primaryKey(),
    paperId: integer('paper_id')
      .references(() => researchPapers.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    referenceId: integer('reference_id')
      .references(() => researchPaperReferences.id, { onDelete: 'cascade' })
      .notNull(),
    sectionKey: text('section_key').notNull(),
    documentId: integer('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    pageNumber: integer('page_number'),
    excerpt: text('excerpt').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_rps_cites_paper').on(table.paperId),
    index('idx_rps_cites_ref').on(table.referenceId),
    index('idx_rps_cites_user').on(table.userId),
  ]
);

export const researchPaperVersions = pgTable(
  'research_paper_versions',
  {
    id: serial('id').primaryKey(),
    paperId: integer('paper_id')
      .references(() => researchPapers.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    wordCount: integer('word_count').notNull().default(0),
    snapshot: jsonb('snapshot').$type<PaperVersionSectionSnapshot[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_rps_versions_paper_num').on(table.paperId, table.versionNumber),
    index('idx_rps_versions_paper').on(table.paperId, table.createdAt),
    index('idx_rps_versions_user').on(table.userId),
  ]
);
