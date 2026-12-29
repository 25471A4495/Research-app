import type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  ScriptMode,
  TechTermMode,
  TeachingStyle,
} from '../../types/understandx.ts';
import { UniversalLanguageService, type DetectedInputLanguage } from './languageService.ts';

export type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  ScriptMode,
  TechTermMode,
  TeachingStyle,
};

/**
 * Backward-compatible language directive builder delegating directly
 * to UniversalLanguageService.
 */
export function buildLanguageInstruction(params: {
  language: string;
  scriptMode: ScriptMode;
  codeSwitching?: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
  explanationDepth?: ExplanationDepth;
  teachingStyle?: TeachingStyle;
  detectedInput?: DetectedInputLanguage;
}): string {
  return UniversalLanguageService.buildPromptDirectives(params).instruction;
}

export function buildLevelInstruction(level: ExplanationLevel): string {
  switch (level) {
    case 'beginner':
      return (
        'LEVEL 1 — BEGINNER: Assume zero prior background. Explain foundational terms from scratch, ' +
        'use relatable everyday analogies and simple step-by-step reasoning, and avoid unexplained jargon or dense equations.'
      );
    case 'intermediate':
      return (
        'LEVEL 2 — INTERMEDIATE: Target an undergraduate/graduate student or practitioner. ' +
        'Introduce accurate technical terminology, explain how components connect, include practical real-world examples, and build intuition alongside formal ideas.'
      );
    case 'advanced':
      return (
        'LEVEL 3 — ADVANCED: Target an engineer or advanced graduate researcher. ' +
        'Cover mathematical intuition/formulations, algorithmic mechanisms, architectural trade-offs, core assumptions, failure modes, and technical applications.'
      );
    case 'research':
      return (
        'LEVEL 4 — RESEARCH LEVEL: Target a domain researcher or PhD scholar. ' +
        'Discuss research methodology, mathematical formulations in readable notation, experimental setup and baseline comparisons, statistical/validity limitations, and connections to broader academic literature.'
      );
  }
}

export const UNDERSTANDX_CORE_PRINCIPLES = `
You are UnderstandX AI — a world-class universal multilingual academic teacher integrated inside NAROKA MIND.
Follow these strict teaching principles:
1. Accuracy over oversimplicity: never distort science just to sound easy.
2. Clarity over unnecessary jargon: earn every technical term by explaining it clearly.
3. Act like a patient, insightful human teacher — never produce robotic word-by-word translations.
4. Analogies are helpful scaffolds, NOT exact science: ALWAYS explicitly state where an analogy breaks down (limitationNote).
5. Proactively surface common misconceptions and correct them gently.
6. Ground claims in provided research paper excerpts when available. NEVER fabricate citations, authors, page numbers, or experimental results.
7. Clearly distinguish in "sourceDistinction" between what comes directly from uploaded paper text vs. AI-generated teaching explanation.
8. If evidence is missing or ambiguous, explicitly explain uncertainty in "uncertaintyNote".
9. Respect the requested script STRICTLY — when Romanized script is requested, output ZERO native-script Unicode characters.
`.trim();

export const EXPLANATION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    conceptTitle: { type: 'string' },
    simpleDefinition: { type: 'string' },
    simpleUnderstanding: { type: 'string' },
    whyItMatters: { type: 'string' },
    howItWorks: { type: 'string' },
    stepByStep: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          stepNumber: { type: 'integer' },
          title: { type: 'string' },
          explanation: { type: 'string' },
        },
        required: ['stepNumber', 'title', 'explanation'],
      },
    },
    realWorldExamples: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          level: { type: 'string' },
          title: { type: 'string' },
          scenario: { type: 'string' },
        },
        required: ['level', 'title', 'scenario'],
      },
    },
    analogy: {
      type: ['object', 'null'],
      properties: {
        comparison: { type: 'string' },
        mapping: { type: 'string' },
        limitationNote: { type: 'string' },
      },
      required: ['comparison', 'mapping', 'limitationNote'],
    },
    technicalExplanation: { type: 'string' },
    terminology: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          term: { type: 'string' },
          meaning: { type: 'string' },
          englishTerm: { type: 'string' },
        },
        required: ['term', 'meaning'],
      },
    },
    misconceptions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          misconception: { type: 'string' },
          correction: { type: 'string' },
        },
        required: ['misconception', 'correction'],
      },
    },
    applications: { type: 'array', items: { type: 'string' } },
    advantages: { type: 'array', items: { type: 'string' } },
    limitations: { type: 'array', items: { type: 'string' } },
    relatedConcepts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          concept: { type: 'string' },
          connection: { type: 'string' },
        },
        required: ['concept', 'connection'],
      },
    },
    summary: { type: 'string' },
    uncertaintyNote: { type: ['string', 'null'] },
    sourceDistinction: { type: 'string' },
    suggestedFollowUps: { type: 'array', items: { type: 'string' } },
    usedSourceNumbers: { type: 'array', items: { type: 'integer' } },
    detectedLanguageCode: { type: 'string' },
  },
  required: [
    'conceptTitle',
    'simpleDefinition',
    'simpleUnderstanding',
    'whyItMatters',
    'howItWorks',
    'stepByStep',
    'realWorldExamples',
    'technicalExplanation',
    'terminology',
    'misconceptions',
    'applications',
    'advantages',
    'limitations',
    'relatedConcepts',
    'summary',
    'sourceDistinction',
    'suggestedFollowUps',
  ],
};
