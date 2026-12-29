import { z } from 'zod';

export const KNOWLEDGE_LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export type KnowledgeLevel = (typeof KNOWLEDGE_LEVELS)[number];

export const LEARNING_INTENTS = ['explain', 'terminology', 'example', 'follow_up', 'related'] as const;
export type LearningIntent = (typeof LEARNING_INTENTS)[number];

export const SCRIPT_MODES = ['native', 'transliteration', 'mixed'] as const;
export type LearningScriptMode = (typeof SCRIPT_MODES)[number];

export const KnowledgeLevelSchema = z.enum(KNOWLEDGE_LEVELS);
export const LearningIntentSchema = z.enum(LEARNING_INTENTS);
export const LearningScriptModeSchema = z.enum(SCRIPT_MODES);

export interface LevelContract {
  id: KnowledgeLevel;
  label: string;
  tagline: string;
  traits: string[];
}

export const ADAPTIVE_LEVEL_CONTRACTS: Record<KnowledgeLevel, LevelContract> = {
  beginner: {
    id: 'beginner',
    label: 'Beginner',
    tagline: 'Simple language, everyday examples, and clear step-by-step intuition.',
    traits: [
      'Simple, jargon-free language',
      'Basic foundational definitions',
      'Everyday real-world examples',
      'Step-by-step explanations',
    ],
  },
  intermediate: {
    id: 'intermediate',
    label: 'Intermediate',
    tagline: 'Technical terminology, concept relationships, applications, and core math.',
    traits: [
      'Accurate technical terminology',
      'Relationships between connected concepts',
      'Practical domain applications',
      'Relevant mathematical foundations',
    ],
  },
  advanced: {
    id: 'advanced',
    label: 'Advanced',
    tagline: 'Research-grade depth, methodologies, formal math, and technical limitations.',
    traits: [
      'Detailed scientific explanations',
      'Research methodologies & experimental design',
      'Formal mathematical formulations',
      'Technical limitations & open questions',
      'Research-level applications',
    ],
  },
};

export interface LearnerProfile {
  userId: number;
  knowledgeLevel: KnowledgeLevel;
  /** Informational context only — NEVER used to infer or restrict knowledgeLevel. */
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

export interface TerminologyEntry {
  term: string;
  plainMeaning: string;
  technicalDefinition: string;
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
  terminology: TerminologyEntry[];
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

export interface SimplificationStep {
  stepNumber: number;
  title: string;
  explanation: string;
}

export interface PracticalExample {
  title: string;
  scenario: string;
  domain: string;
}

export interface AnalogyItem {
  analogy: string;
  mapping: string;
  whereItBreaksDown: string;
}

export interface MisconceptionItem {
  misconception: string;
  correction: string;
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
  // 7 core required Concept Simplification Engine components
  simpleExplanation: string;
  stepByStepBreakdown: SimplificationStep[];
  practicalExamples: PracticalExample[];
  analogies: AnalogyItem[];
  keyTakeaways: string[];
  technicalDefinition: string;
  commonMisconceptions: MisconceptionItem[];
  // Adaptive extensions & grounding
  prerequisiteTerms: string[];
  relatedConcepts: string[];
  mathematicalFormulation: string;
  researchLimitations: string[];
  citations: LearningCitation[];
  healthSafetyNotice?: string | null;
  createdAt: string;
}
