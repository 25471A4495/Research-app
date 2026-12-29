export type KnowledgeLevel = 'beginner' | 'intermediate' | 'advanced';
export type LearningIntent = 'explain' | 'terminology' | 'example' | 'follow_up' | 'related';
export type LearningScriptMode = 'native' | 'transliteration' | 'mixed';

export interface LevelMeta {
  id: KnowledgeLevel;
  label: string;
  tagline: string;
  traits: string[];
}

export interface DisciplineMeta {
  id: string;
  name: string;
  groupLabel: string;
  isHealthSensitive: boolean;
}

export interface LanguageMeta {
  code: string;
  name: string;
  nativeName: string;
  group: string;
}

export interface LearningMetaResponse {
  levels: LevelMeta[];
  disciplines: DisciplineMeta[];
  languages: LanguageMeta[];
}

export interface LearnerProfile {
  userId: number;
  knowledgeLevel: KnowledgeLevel;
  academicDomain: string;
  preferredLanguage: string;
  scriptMode: LearningScriptMode;
  updatedAt: string;
}

export interface LearningCitation {
  documentId: number;
  title: string;
  pageNumber: number;
  excerpt: string;
  sectionName?: string;
}

export interface LearningMessage {
  id: string;
  role: 'user' | 'assistant';
  intent: LearningIntent;
  content: string;
  knowledgeLevel: KnowledgeLevel;
  language: string;
  scriptMode: LearningScriptMode;
  citations: LearningCitation[];
  terminology: Array<{ term: string; plainMeaning: string; technicalDefinition: string }>;
  practicalExample: string;
  relatedConcepts: string[];
  followUpPrompts: string[];
  healthSafetyNotice?: string | null;
  createdAt: string;
}

export interface LearningSession {
  id: string;
  userId: number;
  title: string;
  topic: string;
  knowledgeLevel: KnowledgeLevel;
  disciplineId: string;
  documentIds: number[];
  language: string;
  scriptMode: LearningScriptMode;
  messages: LearningMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface ConceptSimplificationResult {
  id: string;
  userId: number;
  concept: string;
  knowledgeLevel: KnowledgeLevel;
  disciplineId: string;
  language: string;
  scriptMode: LearningScriptMode;
  documentIds: number[];
  simpleExplanation: string;
  stepByStepBreakdown: Array<{ stepNumber: number; title: string; explanation: string }>;
  practicalExamples: Array<{ title: string; scenario: string; domain: string }>;
  analogies: Array<{ analogy: string; mapping: string; whereItBreaksDown: string }>;
  keyTakeaways: string[];
  technicalDefinition: string;
  commonMisconceptions: Array<{ misconception: string; correction: string }>;
  prerequisiteTerms: string[];
  relatedConcepts: string[];
  mathematicalFormulation: string;
  researchLimitations: string[];
  citations: LearningCitation[];
  healthSafetyNotice?: string | null;
  createdAt: string;
}

export const LEVEL_LABELS: Record<KnowledgeLevel, string> = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
};
