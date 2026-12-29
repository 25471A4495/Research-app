import type { CitationRef } from './research.ts';

export type ExplanationLevel = 'beginner' | 'intermediate' | 'advanced' | 'research';
export type ScriptMode = 'native' | 'transliteration' | 'mixed';
export type CodeSwitchingMode = 'off' | 'on' | 'auto';
export type ExplanationDepth = 'concise' | 'standard' | 'deep';
export type TeachingStyle = 'teacher' | 'socratic' | 'practical' | 'academic';
export type TechTermMode = 'keep_english' | 'bilingual' | 'translated';
export type ReExplainMode = 'simpler' | 'more_detail' | 'another_example' | 'technical' | 'alternative';
export type LanguageQualityStatus = 'verified' | 'beta' | 'limited';
export type LanguageGroup = 'system' | 'indian' | 'international';

export interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  group: LanguageGroup;
  supportedScripts: ScriptMode[];
  romanizationLabel?: string;
  supportsTransliteration: boolean;
  supportsRomanization: boolean;
  supportsCodeSwitching: boolean;
  capabilities: {
    explanation: boolean;
    translation: boolean;
    romanization: boolean;
    codeSwitching: boolean;
    autoDetect: boolean;
  };
  qualityStatus: LanguageQualityStatus;
  nativeSample?: string;
  romanizedSample?: string;
  codeSwitchSample?: string;
}

export interface LanguageQualityReport {
  outputLanguage: string;
  requestedScript: ScriptMode;
  resolvedScript: ScriptMode;
  scriptFallbackUsed: boolean;
  scriptFallbackReason: string | null;
  scriptConsistent: boolean;
  leakedNativeCharCount: number;
  leakedSample: string | null;
  codeSwitchingMode: CodeSwitchingMode;
  preservedTechTerms: string[];
  explanationDepth: ExplanationDepth;
  teachingStyle: TeachingStyle;
  qualityScore: number;
  notes: string[];
}

export interface UnderstandXPreferences {
  id?: number;
  preferredLanguage: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode: CodeSwitchingMode;
  techTermMode: TechTermMode;
  defaultLevel: ExplanationLevel;
  explanationDepth: ExplanationDepth;
  teachingStyle: TeachingStyle;
  updatedAt?: string;
}

export interface UnderstandXExplanation {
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
  qualityReport?: LanguageQualityReport;
}

export interface UnderstandXMessage {
  id: number;
  sessionId: number;
  role: 'user' | 'assistant';
  question: string;
  excerptContext: string | null;
  detectedLanguage: string | null;
  language: string;
  scriptMode: ScriptMode;
  level: ExplanationLevel;
  actionType: 'explain' | 'follow_up' | 're_explain' | 'translate';
  payload: UnderstandXExplanation | null;
  saved: boolean;
  createdAt: string;
}

export interface UnderstandXSession {
  id: number;
  documentId: number | null;
  title: string;
  sectionLabel: string | null;
  language: string;
  scriptMode: ScriptMode;
  level: ExplanationLevel;
  createdAt: string;
  updatedAt: string;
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

export interface UnderstandXAssessment {
  id: number;
  sessionId: number | null;
  messageId: number | null;
  conceptTitle: string;
  language: string;
  level: ExplanationLevel;
  questions: UnderstandXQuizQuestion[];
  userAnswers: Record<string, number>;
  feedback: UnderstandXEvaluationFeedback[];
  score: number | null;
  total: number;
  createdAt: string;
  completedAt: string | null;
}
