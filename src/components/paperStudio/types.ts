export type PaperType =
  | 'research_article'
  | 'review_paper'
  | 'conference_paper'
  | 'thesis_chapter'
  | 'case_study'
  | 'technical_report';

export type PaperStatus = 'draft' | 'in_review' | 'completed';
export type SectionStatus = 'empty' | 'draft' | 'completed';
export type PaperCitationStyle = 'ieee' | 'apa' | 'mla' | 'chicago';

export type AiWritingAction =
  | 'outline'
  | 'improve_language'
  | 'rewrite'
  | 'simplify'
  | 'expand'
  | 'summarize_findings'
  | 'suggest_improvements'
  | 'identify_missing_arguments'
  | 'check_consistency'
  | 'suggest_research_questions';

export interface ResearchPaperSummary {
  id: number;
  title: string;
  domain: string;
  topic: string;
  objectives: string[];
  keywords: string[];
  paperType: PaperType;
  status: PaperStatus;
  citationStyle: PaperCitationStyle;
  wordCount: number;
  activeVersion: number;
  lastSavedAt: string;
  saveKind: 'manual' | 'autosave';
  createdAt: string;
  updatedAt: string;
  referenceCount: number;
  sectionCount: number;
  filledSectionCount: number;
  completedSectionCount: number;
}

export interface ResearchPaperSection {
  id: number;
  paperId: number;
  sectionKey: string;
  heading: string;
  contentHtml: string;
  contentText: string;
  sectionOrder: number;
  status: SectionStatus;
  wordCount: number;
  updatedAt: string;
}

export interface PaperReference {
  id: number;
  paperId: number;
  documentId: number | null;
  entryType: 'article' | 'inproceedings' | 'book' | 'techreport' | 'misc';
  title: string;
  authors: string[];
  year: number | null;
  journal: string;
  volume: string;
  issue: string;
  pages: string;
  publisher: string;
  doi: string;
  url: string;
  abstract: string;
  citedPageRef: string;
  citationOrder: number;
  metadataVerified: boolean;
  incompleteFields: string[];
  duplicateOfId: number | null;
  formattedCitation: string;
  citationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaperCitation {
  id: number;
  paperId: number;
  referenceId: number;
  sectionKey: string;
  documentId: number | null;
  pageNumber: number | null;
  excerpt: string;
  createdAt: string;
}

export interface PaperVersionMeta {
  id: number;
  paperId: number;
  versionNumber: number;
  title: string;
  note: string;
  wordCount: number;
  createdAt: string;
}

export interface PaperDetailResponse {
  paper: Omit<
    ResearchPaperSummary,
    'referenceCount' | 'sectionCount' | 'filledSectionCount' | 'completedSectionCount'
  >;
  sections: ResearchPaperSection[];
  references: PaperReference[];
  citations: PaperCitation[];
  versions: PaperVersionMeta[];
  formattedBibliography: string;
}

export interface LibraryPaperResult {
  id: number;
  title: string;
  originalFilename: string;
  authors: string[];
  publicationYear: number | null;
  primaryDiscipline: string;
  subfield: string;
  abstract: string;
  pageCount: number;
  chunkCount: number;
  status: string;
  keyFindings: string[];
}

export interface LibraryPassageResult {
  chunkId: number;
  documentId: number;
  title: string;
  authors: string[];
  publicationYear: number | null;
  pageNumber: number;
  pageEnd: number | null;
  sectionName: string;
  score: number;
  rankMethod: string;
  excerpt: string;
}

export interface AiAssistResponse {
  action: AiWritingAction;
  sectionKey: string;
  appliedToSelection: boolean;
  suggestion: string;
  suggestionHtml: string;
  rationale: string;
  warnings: string[];
  groundedSources: Array<{
    documentId: number;
    title: string;
    pageNumber: number;
    sectionName: string;
  }>;
  note: string;
}

export interface PaperReviewFinding {
  id: string;
  category: string;
  severity: 'high' | 'medium' | 'low';
  sectionKey: string | null;
  title: string;
  detail: string;
}

export interface PaperReviewSuggestion {
  id: string;
  sectionKey: string | null;
  title: string;
  suggestion: string;
  source: 'deterministic' | 'ai';
}

export interface PaperReviewResult {
  paperId: number;
  reviewedAt: string;
  readinessScore: number;
  stats: {
    totalWords: number;
    completedSections: number;
    draftSections: number;
    emptySections: number;
    referenceCount: number;
    citationCount: number;
    incompleteReferenceCount: number;
    duplicateReferenceCount: number;
  };
  verifiedFindings: PaperReviewFinding[];
  writingSuggestions: PaperReviewSuggestion[];
  aiSummary: string | null;
  disclaimer: string;
}

export const PAPER_TYPE_LABELS: Record<PaperType, string> = {
  research_article: 'Research Article',
  review_paper: 'Review Paper',
  conference_paper: 'Conference Paper',
  thesis_chapter: 'Thesis Chapter',
  case_study: 'Case Study',
  technical_report: 'Technical Report',
};

export const CITATION_STYLE_LABELS: Record<PaperCitationStyle, string> = {
  ieee: 'IEEE',
  apa: 'APA',
  mla: 'MLA',
  chicago: 'Chicago',
};

export const AI_ACTION_META: Array<{
  id: AiWritingAction;
  label: string;
  description: string;
}> = [
  { id: 'outline', label: 'Generate Outline', description: 'Structured headings & bullets' },
  { id: 'improve_language', label: 'Improve Language', description: 'Polish grammar & precision' },
  { id: 'rewrite', label: 'Academic Rewrite', description: 'Tighten clarity & tone' },
  { id: 'simplify', label: 'Simplify Text', description: 'Clearer interdisciplinary prose' },
  { id: 'expand', label: 'Expand Draft', description: 'Deeper framing (flags citations)' },
  { id: 'summarize_findings', label: 'Summarize Findings', description: 'Tight key-point synthesis' },
  { id: 'suggest_improvements', label: 'Suggest Edits', description: 'Concrete revision guidance' },
  { id: 'identify_missing_arguments', label: 'Missing Arguments', description: 'Spot gaps & counterpoints' },
  { id: 'check_consistency', label: 'Check Consistency', description: 'Align with title & objectives' },
  { id: 'suggest_research_questions', label: 'Research Questions', description: 'Testable open questions' },
];

export const SECTION_PLACEHOLDERS: Record<string, string> = {
  title: 'Enter your manuscript title and optional subtitle…',
  abstract: 'Summarize background, objective, methodology, key results, and conclusion…',
  keywords: 'List 4–8 concise domain keywords separated by commas…',
  introduction: 'Establish background context, motivation, and scope of the study…',
  literature_review: 'Synthesize prior peer-reviewed work and link verified library citations…',
  problem_statement: 'Define the specific gap, limitation, or unresolved challenge addressed…',
  research_objectives: 'Enumerate concrete, measurable research objectives or questions…',
  methodology: 'Describe study design, datasets/materials, procedures, and evaluation criteria…',
  results: 'Present empirical observations, metrics, and comparison tables objectively…',
  discussion: 'Interpret findings against prior work, implications, and limitations…',
  conclusion: 'State primary contributions, practical takeaways, and future directions…',
  references: 'Use the References tab to format and sync IEEE, APA, MLA, or Chicago entries…',
};
