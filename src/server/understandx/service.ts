import crypto from 'crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  analysisResults,
  documents,
  type CitationRef,
  type UnderstandXEvaluationFeedback,
  type UnderstandXExplanationPayload,
  type UnderstandXQuizQuestion,
} from '../../db/schema.ts';
import { retrieveRelevantChunks } from '../agents/orchestrator.ts';
import { callJsonInteraction, streamTextInteraction } from '../gemini.ts';
import { getLanguageMeta } from './languages.ts';
import {
  UniversalLanguageService,
  type DetectedInputLanguage,
} from './languageService.ts';
import {
  buildLevelInstruction,
  EXPLANATION_JSON_SCHEMA,
  UNDERSTANDX_CORE_PRINCIPLES,
  type CodeSwitchingMode,
  type ExplanationDepth,
  type ExplanationLevel,
  type ScriptMode,
  type TeachingStyle,
  type TechTermMode,
} from './prompts.ts';
import { explanationCache } from '../perf/cache.ts';

function makeCacheKey(parts: unknown[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

interface RawAiExplanation extends Omit<UnderstandXExplanationPayload, 'citations' | 'qualityReport'> {
  usedSourceNumbers?: number[];
  detectedLanguageCode?: string;
}

export async function resolveExplanationLanguage(
  requestedLang: string,
  question: string,
  fallbackPreferred: string
): Promise<{ outputLanguage: string; detectedLanguage: string; detectedInfo: DetectedInputLanguage }> {
  const detectedInfo = UniversalLanguageService.detectInputLanguage(question);
  if (requestedLang === 'auto') {
    const outputLang =
      detectedInfo.confidence === 'script'
        ? detectedInfo.code
        : detectedInfo.code !== 'en'
          ? detectedInfo.code
          : fallbackPreferred || 'en';
    return { outputLanguage: outputLang, detectedLanguage: detectedInfo.code, detectedInfo };
  }
  return { outputLanguage: requestedLang, detectedLanguage: detectedInfo.code, detectedInfo };
}

async function gatherPaperContext(params: {
  userId: number;
  documentId?: number | null;
  sectionLabel?: string | null;
  query: string;
}): Promise<{
  evidenceBlock: string;
  retrieved: Array<{ documentId: number; title: string; pageNumber: number; content: string }>;
  sectionDigest: string;
}> {
  if (!params.documentId) {
    return { evidenceBlock: '', retrieved: [], sectionDigest: '' };
  }

  const [analysis] = await db
    .select()
    .from(analysisResults)
    .where(
      and(eq(analysisResults.userId, params.userId), eq(analysisResults.documentId, params.documentId))
    )
    .limit(1);

  const [doc] = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);

  if (!doc) return { evidenceBlock: '', retrieved: [], sectionDigest: '' };

  let sectionDigest = '';
  if (analysis) {
    const sectionKey = (params.sectionLabel ?? '').toLowerCase();
    const map: Record<string, string> = {
      abstract: analysis.abstract,
      introduction: analysis.abstract + '\n' + analysis.researchProblem,
      'research problem': analysis.researchProblem,
      objectives: analysis.objectives.join('\n- '),
      methodology: analysis.methodology,
      algorithms: analysis.algorithms.join(', ') + '\n' + analysis.methodology,
      equations: analysis.methodology + '\n' + analysis.experimentalSetup,
      results: analysis.results,
      limitations: analysis.limitations.join('\n- '),
      conclusions: analysis.results + '\n' + analysis.futureDirections.join('\n- '),
    };
    const matched = map[sectionKey] ?? '';
    sectionDigest = matched
      ? `Paper: "${analysis.title}"\nSection (${params.sectionLabel}):\n${matched.slice(0, 6000)}`
      : `Paper: "${analysis.title}"\nAbstract: ${analysis.abstract.slice(0, 1500)}\nProblem: ${analysis.researchProblem.slice(0, 1200)}\nMethodology: ${analysis.methodology.slice(0, 1800)}\nResults: ${analysis.results.slice(0, 1200)}`;
  }

  const retrieved = await retrieveRelevantChunks({
    userId: params.userId,
    documentIds: [params.documentId],
    query: `${params.sectionLabel ?? ''} ${params.query}`.trim(),
    topK: 7,
  });

  const evidenceBlock = retrieved
    .map(
      (chunk, idx) =>
        `[SOURCE ${idx + 1}] documentId=${chunk.documentId} | title="${chunk.title}" | page=${chunk.pageNumber}\n${chunk.content}`
    )
    .join('\n\n');

  return { evidenceBlock, retrieved, sectionDigest };
}

function buildCitations(
  usedSourceNumbers: number[] | undefined,
  retrieved: Array<{ documentId: number; title: string; pageNumber: number; content: string }>
): CitationRef[] {
  if (retrieved.length === 0) return [];
  const validNums = Array.from(
    new Set(
      (usedSourceNumbers ?? []).filter(
        (n) => Number.isInteger(n) && n >= 1 && n <= retrieved.length
      )
    )
  );
  return validNums.map((num) => {
    const src = retrieved[num - 1];
    return {
      documentId: src.documentId,
      title: src.title,
      pageNumber: src.pageNumber,
      excerpt: src.content.slice(0, 320),
    };
  });
}

export async function generateExplanation(params: {
  userId: number;
  question: string;
  excerptContext?: string | null;
  documentId?: number | null;
  sectionLabel?: string | null;
  language: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
  level: ExplanationLevel;
  explanationDepth?: ExplanationDepth;
  teachingStyle?: TeachingStyle;
  detectedInput?: DetectedInputLanguage;
  history?: Array<{ role: string; question: string; conceptTitle?: string; summary?: string }>;
  priorConcepts?: string[];
  allowCache?: boolean;
}): Promise<UnderstandXExplanationPayload> {
  const csMode: CodeSwitchingMode =
    params.codeSwitchingMode ?? (params.codeSwitching ? 'auto' : 'off');
  const depth: ExplanationDepth = params.explanationDepth ?? 'standard';
  const style: TeachingStyle = params.teachingStyle ?? 'teacher';

  const canUseCache =
    params.allowCache !== false &&
    (!params.history || params.history.length === 0) &&
    !params.excerptContext;

  const cacheKey = makeCacheKey([
    'explain_v2',
    params.userId,
    params.question.trim().toLowerCase(),
    params.documentId ?? 0,
    params.sectionLabel ?? '',
    params.language,
    params.scriptMode,
    csMode,
    params.techTermMode,
    params.level,
    depth,
    style,
  ]);

  if (canUseCache) {
    const cached = explanationCache.get(cacheKey, params.userId) as UnderstandXExplanationPayload | null;
    if (cached) return cached;
  }

  const context = await gatherPaperContext({
    userId: params.userId,
    documentId: params.documentId,
    sectionLabel: params.sectionLabel,
    query: `${params.question} ${params.excerptContext ?? ''}`.slice(0, 1200),
  });

  const { instruction: langInstr, scriptDecision, effectiveCsMode } =
    UniversalLanguageService.buildPromptDirectives({
      language: params.language,
      scriptMode: params.scriptMode,
      codeSwitchingMode: csMode,
      techTermMode: params.techTermMode,
      explanationDepth: depth,
      teachingStyle: style,
      detectedInput: params.detectedInput,
    });
  const levelInstr = buildLevelInstruction(params.level);

  const historyText =
    params.history && params.history.length > 0
      ? `Prior Conversation Context:\n` +
        params.history
          .slice(-6)
          .map((h) =>
            h.role === 'user'
              ? `Student: ${h.question.slice(0, 350)}`
              : `Teacher (${h.conceptTitle ?? 'Explanation'}): ${(h.summary ?? '').slice(0, 450)}`
          )
          .join('\n')
      : '';

  const priorText =
    params.priorConcepts && params.priorConcepts.length > 0
      ? `Previously Learned Concepts (connect when relevant): ${params.priorConcepts.slice(0, 8).join(', ')}`
      : '';

  const promptParts = [
    historyText,
    priorText,
    context.sectionDigest ? `Structured Paper Context:\n${context.sectionDigest}` : '',
    context.evidenceBlock ? `Retrieved Paper Passages:\n${context.evidenceBlock}` : '',
    params.excerptContext
      ? `Specific Paragraph / Equation / Term Highlighted by User:\n"""\n${params.excerptContext.slice(0, 6000)}\n"""`
      : '',
    `User Question: ${params.question}`,
    `Produce a complete, deeply instructive structured explanation adhering strictly to the target language, script style, code-switching mode, explanation depth, teaching style, and learning level.`,
  ].filter(Boolean);

  const raw = await callJsonInteraction<RawAiExplanation>({
    thinkingLevel:
      params.level === 'research' || params.level === 'advanced' || depth === 'deep'
        ? 'medium'
        : 'low',
    systemInstruction: `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n${levelInstr}`,
    prompt: promptParts.join('\n\n'),
    schema: EXPLANATION_JSON_SCHEMA,
  });

  const basePayload: UnderstandXExplanationPayload = {
    conceptTitle: raw.conceptTitle,
    simpleDefinition: raw.simpleDefinition,
    simpleUnderstanding: raw.simpleUnderstanding,
    whyItMatters: raw.whyItMatters,
    howItWorks: raw.howItWorks,
    stepByStep: raw.stepByStep ?? [],
    realWorldExamples: raw.realWorldExamples ?? [],
    analogy: raw.analogy ?? null,
    technicalExplanation: raw.technicalExplanation,
    terminology: raw.terminology ?? [],
    misconceptions: raw.misconceptions ?? [],
    applications: raw.applications ?? [],
    advantages: raw.advantages ?? [],
    limitations: raw.limitations ?? [],
    relatedConcepts: raw.relatedConcepts ?? [],
    summary: raw.summary,
    uncertaintyNote: raw.uncertaintyNote || null,
    sourceDistinction:
      raw.sourceDistinction ||
      (context.retrieved.length > 0
        ? 'Combines retrieved passages from your uploaded paper with AI-generated teaching explanations.'
        : 'General conceptual teaching explanation (not tied to an uploaded paper).'),
    suggestedFollowUps: (raw.suggestedFollowUps ?? []).slice(0, 4),
    citations: buildCitations(raw.usedSourceNumbers, context.retrieved),
  };

  const qualityReport = UniversalLanguageService.evaluateGenerationQuality({
    explanation: basePayload,
    question: params.question,
    outputLanguage: params.language,
    scriptDecision,
    codeSwitchingMode: effectiveCsMode,
    techTermMode: params.techTermMode,
    explanationDepth: depth,
    teachingStyle: style,
  });

  const payload: UnderstandXExplanationPayload = {
    ...basePayload,
    qualityReport,
  };

  if (canUseCache) {
    explanationCache.set(cacheKey, payload, {
      userId: params.userId,
      documentId: params.documentId ?? null,
    });
  }
  return payload;
}

/**
 * Streaming SSE Markdown teacher preview for instant perceived latency
 * without creating extra LLM calls.
 */
export async function streamQuickTeachingExplanation(params: {
  userId: number;
  question: string;
  excerptContext?: string | null;
  documentId?: number | null;
  sectionLabel?: string | null;
  language: string;
  scriptMode: ScriptMode;
  codeSwitchingMode: CodeSwitchingMode;
  techTermMode: TechTermMode;
  level: ExplanationLevel;
  explanationDepth: ExplanationDepth;
  teachingStyle: TeachingStyle;
  detectedInput?: DetectedInputLanguage;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
}) {
  const context = await gatherPaperContext({
    userId: params.userId,
    documentId: params.documentId,
    sectionLabel: params.sectionLabel,
    query: `${params.question} ${params.excerptContext ?? ''}`.slice(0, 1000),
  });

  const { instruction: langInstr, scriptDecision, effectiveCsMode } =
    UniversalLanguageService.buildPromptDirectives({
      language: params.language,
      scriptMode: params.scriptMode,
      codeSwitchingMode: params.codeSwitchingMode,
      techTermMode: params.techTermMode,
      explanationDepth: params.explanationDepth,
      teachingStyle: params.teachingStyle,
      detectedInput: params.detectedInput,
    });
  const levelInstr = buildLevelInstruction(params.level);

  const streamed = await streamTextInteraction({
    task: 'normal_explanation',
    signal: params.signal,
    onToken: params.onToken,
    systemInstruction: `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n${levelInstr}\n\nFormat cleanly in Markdown with short headings: Simple Idea, How It Works Step-by-Step, Real-World Example, Technical View, and Key Takeaway.`,
    prompt: [
      context.sectionDigest ? `Paper Context:\n${context.sectionDigest}` : '',
      context.evidenceBlock ? `Retrieved Evidence:\n${context.evidenceBlock}` : '',
      params.excerptContext ? `Highlighted Excerpt:\n${params.excerptContext.slice(0, 4000)}` : '',
      `Question: ${params.question}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  const validation = UniversalLanguageService.validateLanguageConsistency({
    text: streamed.text,
    question: params.question,
    languageCode: params.language,
    resolvedScript: scriptDecision.resolvedScript,
    techTermMode: params.techTermMode,
  });

  return {
    text: streamed.text,
    model: streamed.model,
    ttftMs: streamed.ttftMs,
    scriptDecision,
    codeSwitchingMode: effectiveCsMode,
    validation,
  };
}

export async function reExplainConcept(params: {
  userId: number;
  originalQuestion: string;
  previousExplanation: UnderstandXExplanationPayload;
  mode: 'simpler' | 'more_detail' | 'another_example' | 'technical' | 'alternative';
  language: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
  level: ExplanationLevel;
  explanationDepth?: ExplanationDepth;
  teachingStyle?: TeachingStyle;
}): Promise<UnderstandXExplanationPayload> {
  const csMode: CodeSwitchingMode =
    params.codeSwitchingMode ?? (params.codeSwitching ? 'auto' : 'off');
  const depth: ExplanationDepth =
    params.explanationDepth ??
    (params.mode === 'simpler' ? 'concise' : params.mode === 'more_detail' ? 'deep' : 'standard');
  const style: TeachingStyle = params.teachingStyle ?? 'teacher';

  const modeDirective = {
    simpler:
      'The student found the previous explanation too hard. Re-explain using much simpler words, shorter logical steps, a brand-new everyday analogy, and zero unexplained jargon.',
    more_detail:
      'The student wants deeper understanding. Expand substantially on the mechanism, edge cases, intuition behind every step, and practical nuances not covered previously.',
    another_example:
      'Keep the core concept accurate, and provide COMPLETELY NEW, vivid real-world examples across different domains (beginner, practical, and technical) plus a fresh analogy.',
    technical:
      'Shift sharply toward rigorous technical depth: precise algorithmic flow, mathematical notation/formulations, assumptions, trade-offs, and research-grade nuance.',
    alternative:
      'The student did not click with the previous explanation. Approach the EXACT same concept from a completely different mental model, analogy, and sequence without repeating prior wording.',
  }[params.mode];

  const { instruction: langInstr, scriptDecision, effectiveCsMode } =
    UniversalLanguageService.buildPromptDirectives({
      language: params.language,
      scriptMode: params.scriptMode,
      codeSwitchingMode: csMode,
      techTermMode: params.techTermMode,
      explanationDepth: depth,
      teachingStyle: style,
    });
  const levelInstr = buildLevelInstruction(params.level);

  const raw = await callJsonInteraction<RawAiExplanation>({
    thinkingLevel: params.mode === 'technical' || params.mode === 'more_detail' ? 'medium' : 'low',
    systemInstruction: `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n${levelInstr}\n\nRE-EXPLAIN DIRECTIVE: ${modeDirective}`,
    prompt:
      `Original Question: ${params.originalQuestion}\n\n` +
      `Previous Explanation Summary (DO NOT repeat verbatim):\nTitle: ${params.previousExplanation.conceptTitle}\n` +
      `Previous Definition: ${params.previousExplanation.simpleDefinition}\n` +
      `Previous Analogy: ${params.previousExplanation.analogy?.comparison ?? 'None'}\n` +
      `Previous Summary: ${params.previousExplanation.summary}`,
    schema: EXPLANATION_JSON_SCHEMA,
  });

  const basePayload: UnderstandXExplanationPayload = {
    conceptTitle: raw.conceptTitle,
    simpleDefinition: raw.simpleDefinition,
    simpleUnderstanding: raw.simpleUnderstanding,
    whyItMatters: raw.whyItMatters,
    howItWorks: raw.howItWorks,
    stepByStep: raw.stepByStep ?? [],
    realWorldExamples: raw.realWorldExamples ?? [],
    analogy: raw.analogy ?? null,
    technicalExplanation: raw.technicalExplanation,
    terminology: raw.terminology ?? [],
    misconceptions: raw.misconceptions ?? [],
    applications: raw.applications ?? [],
    advantages: raw.advantages ?? [],
    limitations: raw.limitations ?? [],
    relatedConcepts: raw.relatedConcepts ?? [],
    summary: raw.summary,
    uncertaintyNote: raw.uncertaintyNote || null,
    sourceDistinction: params.previousExplanation.sourceDistinction,
    suggestedFollowUps: (raw.suggestedFollowUps ?? []).slice(0, 4),
    citations: params.previousExplanation.citations ?? [],
  };

  return {
    ...basePayload,
    qualityReport: UniversalLanguageService.evaluateGenerationQuality({
      explanation: basePayload,
      question: params.originalQuestion,
      outputLanguage: params.language,
      scriptDecision,
      codeSwitchingMode: effectiveCsMode,
      techTermMode: params.techTermMode,
      explanationDepth: depth,
      teachingStyle: style,
    }),
  };
}

export async function translateExplanation(params: {
  previousExplanation: UnderstandXExplanationPayload;
  targetLanguage: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
  explanationDepth?: ExplanationDepth;
  teachingStyle?: TeachingStyle;
}): Promise<UnderstandXExplanationPayload> {
  const csMode: CodeSwitchingMode =
    params.codeSwitchingMode ?? (params.codeSwitching ? 'auto' : 'off');
  const depth: ExplanationDepth = params.explanationDepth ?? 'standard';
  const style: TeachingStyle = params.teachingStyle ?? 'teacher';

  const { instruction: langInstr, scriptDecision, effectiveCsMode } =
    UniversalLanguageService.buildPromptDirectives({
      language: params.targetLanguage,
      scriptMode: params.scriptMode,
      codeSwitchingMode: csMode,
      techTermMode: params.techTermMode,
      explanationDepth: depth,
      teachingStyle: style,
    });

  const sourceJson = JSON.stringify({
    conceptTitle: params.previousExplanation.conceptTitle,
    simpleDefinition: params.previousExplanation.simpleDefinition,
    simpleUnderstanding: params.previousExplanation.simpleUnderstanding,
    whyItMatters: params.previousExplanation.whyItMatters,
    howItWorks: params.previousExplanation.howItWorks,
    stepByStep: params.previousExplanation.stepByStep,
    realWorldExamples: params.previousExplanation.realWorldExamples,
    analogy: params.previousExplanation.analogy,
    technicalExplanation: params.previousExplanation.technicalExplanation,
    terminology: params.previousExplanation.terminology,
    misconceptions: params.previousExplanation.misconceptions,
    applications: params.previousExplanation.applications,
    advantages: params.previousExplanation.advantages,
    limitations: params.previousExplanation.limitations,
    relatedConcepts: params.previousExplanation.relatedConcepts,
    summary: params.previousExplanation.summary,
    uncertaintyNote: params.previousExplanation.uncertaintyNote,
    sourceDistinction: params.previousExplanation.sourceDistinction,
    suggestedFollowUps: params.previousExplanation.suggestedFollowUps,
  });

  const raw = await callJsonInteraction<RawAiExplanation>({
    thinkingLevel: 'low',
    systemInstruction:
      `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n` +
      'Adapt this teaching explanation into the target language and script naturally (like a native bilingual educator), NOT word-by-word machine translation. Keep all numbers, equations, logical steps, and scientific meaning 100% intact.',
    prompt: `Adapt this explanation JSON into ${getLanguageMeta(params.targetLanguage).name}:\n\n${sourceJson}`,
    schema: EXPLANATION_JSON_SCHEMA,
  });

  const basePayload: UnderstandXExplanationPayload = {
    conceptTitle: raw.conceptTitle,
    simpleDefinition: raw.simpleDefinition,
    simpleUnderstanding: raw.simpleUnderstanding,
    whyItMatters: raw.whyItMatters,
    howItWorks: raw.howItWorks,
    stepByStep: raw.stepByStep ?? [],
    realWorldExamples: raw.realWorldExamples ?? [],
    analogy: raw.analogy ?? null,
    technicalExplanation: raw.technicalExplanation,
    terminology: raw.terminology ?? [],
    misconceptions: raw.misconceptions ?? [],
    applications: raw.applications ?? [],
    advantages: raw.advantages ?? [],
    limitations: raw.limitations ?? [],
    relatedConcepts: raw.relatedConcepts ?? [],
    summary: raw.summary,
    uncertaintyNote: raw.uncertaintyNote || null,
    sourceDistinction: raw.sourceDistinction || params.previousExplanation.sourceDistinction,
    suggestedFollowUps: (raw.suggestedFollowUps ?? []).slice(0, 4),
    citations: params.previousExplanation.citations ?? [],
  };

  return {
    ...basePayload,
    qualityReport: UniversalLanguageService.evaluateGenerationQuality({
      explanation: basePayload,
      question: params.previousExplanation.conceptTitle,
      outputLanguage: params.targetLanguage,
      scriptDecision,
      codeSwitchingMode: effectiveCsMode,
      techTermMode: params.techTermMode,
      explanationDepth: depth,
      teachingStyle: style,
    }),
  };
}

export async function generateUnderstandingQuiz(params: {
  explanation: UnderstandXExplanationPayload;
  language: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
  level: ExplanationLevel;
}): Promise<UnderstandXQuizQuestion[]> {
  const { instruction: langInstr } = UniversalLanguageService.buildPromptDirectives({
    language: params.language,
    scriptMode: params.scriptMode,
    codeSwitchingMode: params.codeSwitchingMode ?? (params.codeSwitching ? 'auto' : 'off'),
    techTermMode: params.techTermMode,
  });

  const res = await callJsonInteraction<{ questions: UnderstandXQuizQuestion[] }>({
    thinkingLevel: 'low',
    systemInstruction:
      `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n` +
      `Create 4 conceptual understanding check questions at the "${params.level}" level. Test real comprehension (why/how/misconceptions), not rote memorization. Provide exactly 4 options per question.`,
    prompt:
      `Concept: ${params.explanation.conceptTitle}\n` +
      `Definition: ${params.explanation.simpleDefinition}\n` +
      `How it works: ${params.explanation.howItWorks}\n` +
      `Misconceptions: ${params.explanation.misconceptions.map((m) => m.misconception).join('; ')}\n` +
      `Summary: ${params.explanation.summary}`,
    schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              question: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              correctIndex: { type: 'integer' },
              concept: { type: 'string' },
              explanation: { type: 'string' },
            },
            required: ['id', 'question', 'options', 'correctIndex', 'concept', 'explanation'],
          },
        },
      },
      required: ['questions'],
    },
  });

  return (res.questions ?? []).slice(0, 5);
}

export async function evaluateUnderstandingAnswers(params: {
  conceptTitle: string;
  questions: UnderstandXQuizQuestion[];
  userAnswers: Record<string, number>;
  language: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode: TechTermMode;
}): Promise<{ score: number; total: number; feedback: UnderstandXEvaluationFeedback[] }> {
  const wrongItems: Array<{
    questionId: string;
    question: string;
    selectedOption: string;
    correctOption: string;
    concept: string;
  }> = [];

  const baseFeedback: UnderstandXEvaluationFeedback[] = params.questions.map((q) => {
    const selected = params.userAnswers[q.id] ?? -1;
    const isCorrect = selected === q.correctIndex;
    if (!isCorrect) {
      wrongItems.push({
        questionId: q.id,
        question: q.question,
        selectedOption: selected >= 0 && q.options[selected] ? q.options[selected] : 'No answer selected',
        correctOption: q.options[q.correctIndex] ?? '',
        concept: q.concept,
      });
    }
    return {
      questionId: q.id,
      isCorrect,
      selectedIndex: selected,
      correctIndex: q.correctIndex,
      teacherFeedback: q.explanation,
      remediationHint: isCorrect ? '' : `Revisit: ${q.concept}`,
    };
  });

  if (wrongItems.length > 0) {
    try {
      const { instruction: langInstr } = UniversalLanguageService.buildPromptDirectives({
        language: params.language,
        scriptMode: params.scriptMode,
        codeSwitchingMode: params.codeSwitchingMode ?? (params.codeSwitching ? 'auto' : 'off'),
        techTermMode: params.techTermMode,
      });
      const aiCoach = await callJsonInteraction<{
        items: Array<{
          questionId: string;
          teacherFeedback: string;
          remediationHint: string;
        }>;
      }>({
        thinkingLevel: 'low',
        systemInstruction:
          `${UNDERSTANDX_CORE_PRINCIPLES}\n\n${langInstr}\n\n` +
          'Give kind, crystal-clear corrective feedback explaining specifically why the chosen answer is mistaken and why the right answer works.',
        prompt: `Concept: ${params.conceptTitle}\nIncorrect Responses:\n${JSON.stringify(wrongItems, null, 2)}`,
        schema: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  questionId: { type: 'string' },
                  teacherFeedback: { type: 'string' },
                  remediationHint: { type: 'string' },
                },
                required: ['questionId', 'teacherFeedback', 'remediationHint'],
              },
            },
          },
          required: ['items'],
        },
      });

      const byId = new Map((aiCoach.items ?? []).map((i) => [i.questionId, i]));
      for (const fb of baseFeedback) {
        const coach = byId.get(fb.questionId);
        if (coach) {
          fb.teacherFeedback = coach.teacherFeedback;
          fb.remediationHint = coach.remediationHint;
        }
      }
    } catch (err) {
      console.error('Corrective feedback generation fell back to base explanation:', err);
    }
  }

  const score = baseFeedback.filter((f) => f.isCorrect).length;
  return { score, total: params.questions.length, feedback: baseFeedback };
}
