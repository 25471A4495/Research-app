import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documents, savedInsights } from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import { hybridRetrieve } from '../rag/retriever.ts';
import { saveNote } from '../workspace/orchestrator.ts';
import { AdaptiveLearningEngine } from './adaptiveService.ts';
import type {
  AnalogyItem,
  ConceptSimplificationResult,
  KnowledgeLevel,
  LearnerProfile,
  LearningCitation,
  LearningIntent,
  LearningMessage,
  LearningScriptMode,
  LearningSession,
  MisconceptionItem,
  PracticalExample,
  SimplificationStep,
  TerminologyEntry,
} from './types.ts';

const CAT_PROFILE = 'learn_profile';
const CAT_SESSION = 'learn_session';
const CAT_SIMPLIFICATION = 'learn_simplification';

function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// =============================================================================
// 1. LEARNER PROFILE (DECOUPLED LEVEL & ACADEMIC DOMAIN)
// =============================================================================

export async function getLearnerProfile(userId: number): Promise<LearnerProfile> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_PROFILE), eq(savedInsights.sourceRef, 'profile')))
    .limit(1);

  const parsed = row ? parseJson<LearnerProfile>(row.content) : null;
  if (parsed) return parsed;

  return {
    userId,
    knowledgeLevel: 'beginner',
    academicDomain: 'interdisciplinary',
    preferredLanguage: 'en',
    scriptMode: 'native',
    updatedAt: new Date().toISOString(),
  };
}

export async function updateLearnerProfile(params: {
  userId: number;
  knowledgeLevel?: KnowledgeLevel;
  academicDomain?: string;
  preferredLanguage?: string;
  scriptMode?: LearningScriptMode;
}): Promise<LearnerProfile> {
  const current = await getLearnerProfile(params.userId);
  // IMPORTANT: Updating academicDomain NEVER mutates knowledgeLevel.
  const next: LearnerProfile = {
    userId: params.userId,
    knowledgeLevel: params.knowledgeLevel ?? current.knowledgeLevel,
    academicDomain: params.academicDomain !== undefined ? params.academicDomain.trim() || 'interdisciplinary' : current.academicDomain,
    preferredLanguage: params.preferredLanguage ?? current.preferredLanguage,
    scriptMode: params.scriptMode ?? current.scriptMode,
    updatedAt: new Date().toISOString(),
  };

  await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, params.userId), eq(savedInsights.category, CAT_PROFILE), eq(savedInsights.sourceRef, 'profile')));

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: null,
    title: 'Adaptive Learner Profile',
    content: JSON.stringify(next),
    category: CAT_PROFILE,
    sourceRef: 'profile',
  });

  return next;
}

// =============================================================================
// 2. RAG v2 GROUNDING HELPER (WITH STRICT USER ISOLATION)
// =============================================================================

async function gatherGroundedEvidence(params: {
  userId: number;
  documentIds: number[];
  query: string;
}): Promise<{ validDocIds: number[]; evidenceBlock: string; citations: LearningCitation[] }> {
  if (!params.documentIds || params.documentIds.length === 0) {
    return { validDocIds: [], evidenceBlock: '', citations: [] };
  }

  const owned = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.userId, params.userId), inArray(documents.id, params.documentIds)));

  const validDocIds = owned.map((d) => d.id);
  if (validDocIds.length === 0) {
    return { validDocIds: [], evidenceBlock: '', citations: [] };
  }

  const rag = await hybridRetrieve({
    userId: params.userId,
    documentIds: validDocIds,
    query: params.query,
    topK: 6,
    includeParentContext: true,
  }).catch(() => null);

  if (!rag || rag.chunks.length === 0) {
    return { validDocIds, evidenceBlock: '', citations: [] };
  }

  const evidenceBlock = rag.chunks
    .map(
      (c) =>
        `[DOC ${c.documentId} | "${c.title}" | p.${c.pageNumber}${c.sectionName ? ` | ${c.sectionName}` : ''}]\n${c.content.slice(0, 800)}`
    )
    .join('\n\n');

  const citations: LearningCitation[] = rag.chunks.map((c) => ({
    documentId: c.documentId,
    title: c.title,
    pageNumber: c.pageNumber,
    excerpt: c.content.slice(0, 240),
    sectionName: c.sectionName || undefined,
  }));

  return { validDocIds, evidenceBlock, citations };
}

// =============================================================================
// 3. ISOLATED CONVERSATIONAL LEARNING SESSIONS
// =============================================================================

export async function listLearningSessions(userId: number): Promise<LearningSession[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_SESSION)))
    .orderBy(desc(savedInsights.createdAt));

  const out: LearningSession[] = [];
  for (const r of rows) {
    const s = parseJson<LearningSession>(r.content);
    if (s && s.userId === userId) out.push(s);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getLearningSession(userId: number, sessionId: string): Promise<LearningSession | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_SESSION), eq(savedInsights.sourceRef, sessionId)))
    .limit(1);
  if (!row) return null;
  const s = parseJson<LearningSession>(row.content);
  return s && s.userId === userId ? s : null;
}

export async function createLearningSession(params: {
  userId: number;
  title?: string;
  topic?: string;
  knowledgeLevel?: KnowledgeLevel;
  disciplineId?: string;
  documentIds?: number[];
  language?: string;
  scriptMode?: LearningScriptMode;
}): Promise<LearningSession> {
  const profile = await getLearnerProfile(params.userId);
  const level = AdaptiveLearningEngine.resolveEffectiveLevel({
    requestedLevel: params.knowledgeLevel,
    profileLevel: profile.knowledgeLevel,
  });

  // Verify document ownership strictly
  let validDocIds: number[] = [];
  if (params.documentIds && params.documentIds.length > 0) {
    const owned = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, params.documentIds)));
    validDocIds = owned.map((d) => d.id);
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const session: LearningSession = {
    id,
    userId: params.userId,
    title: params.title?.trim() || params.topic?.trim().slice(0, 80) || 'New Learning Session',
    topic: params.topic?.trim() ?? '',
    knowledgeLevel: level,
    disciplineId: params.disciplineId?.trim() || profile.academicDomain || 'interdisciplinary',
    documentIds: validDocIds,
    language: params.language ?? profile.preferredLanguage ?? 'en',
    scriptMode: params.scriptMode ?? profile.scriptMode ?? 'native',
    messages: [],
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: validDocIds[0] ?? null,
    title: `Learning Session: ${session.title.slice(0, 110)}`,
    content: JSON.stringify(session),
    category: CAT_SESSION,
    sourceRef: id,
  });

  return session;
}

async function persistSession(session: LearningSession): Promise<void> {
  await db
    .update(savedInsights)
    .set({
      title: `Learning Session: ${session.title.slice(0, 110)}`,
      documentId: session.documentIds[0] ?? null,
      content: JSON.stringify(session),
    })
    .where(and(eq(savedInsights.userId, session.userId), eq(savedInsights.category, CAT_SESSION), eq(savedInsights.sourceRef, session.id)));
}

export async function updateSessionSettings(params: {
  userId: number;
  sessionId: string;
  knowledgeLevel?: KnowledgeLevel;
  language?: string;
  scriptMode?: LearningScriptMode;
  disciplineId?: string;
  documentIds?: number[];
}): Promise<LearningSession> {
  const session = await getLearningSession(params.userId, params.sessionId);
  if (!session) throw new Error('Learning session not found or access denied.');

  let nextDocIds = session.documentIds;
  if (params.documentIds) {
    const owned =
      params.documentIds.length > 0
        ? await db
            .select({ id: documents.id })
            .from(documents)
            .where(and(eq(documents.userId, params.userId), inArray(documents.id, params.documentIds)))
        : [];
    nextDocIds = owned.map((d) => d.id);
  }

  const updated: LearningSession = {
    ...session,
    knowledgeLevel: params.knowledgeLevel ?? session.knowledgeLevel,
    language: params.language ?? session.language,
    scriptMode: params.scriptMode ?? session.scriptMode,
    disciplineId: params.disciplineId ?? session.disciplineId,
    documentIds: nextDocIds,
    updatedAt: new Date().toISOString(),
  };

  await persistSession(updated);
  return updated;
}

export async function deleteLearningSession(userId: number, sessionId: string): Promise<boolean> {
  const deleted = await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_SESSION), eq(savedInsights.sourceRef, sessionId)))
    .returning({ id: savedInsights.id });
  return deleted.length > 0;
}

export async function askLearningAssistant(params: {
  userId: number;
  sessionId: string;
  question: string;
  intent?: LearningIntent;
  overrideLevel?: KnowledgeLevel;
  overrideLanguage?: string;
  overrideScriptMode?: LearningScriptMode;
  overrideDisciplineId?: string;
  overrideDocumentIds?: number[];
}): Promise<{ session: LearningSession; userMessage: LearningMessage; assistantMessage: LearningMessage }> {
  const session = await getLearningSession(params.userId, params.sessionId);
  if (!session) throw new Error('Learning session not found or access denied.');

  const profile = await getLearnerProfile(params.userId);
  const level = AdaptiveLearningEngine.resolveEffectiveLevel({
    requestedLevel: params.overrideLevel,
    sessionLevel: session.knowledgeLevel,
    profileLevel: profile.knowledgeLevel,
  });
  const language = params.overrideLanguage ?? session.language ?? profile.preferredLanguage ?? 'en';
  const scriptMode = params.overrideScriptMode ?? session.scriptMode ?? profile.scriptMode ?? 'native';
  const disciplineId = params.overrideDisciplineId ?? session.disciplineId;
  const discipline = AdaptiveLearningEngine.getDisciplineInfo(disciplineId);
  const healthNotice = AdaptiveLearningEngine.getHealthSafetyNotice(disciplineId);
  const intent: LearningIntent = params.intent ?? (session.messages.length > 0 ? 'follow_up' : 'explain');
  const docIds = params.overrideDocumentIds ?? session.documentIds;

  const { validDocIds, evidenceBlock, citations } = await gatherGroundedEvidence({
    userId: params.userId,
    documentIds: docIds,
    query: params.question,
  });

  // STRICT SESSION ISOLATION: Only include messages from THIS session.
  const isolatedHistory = AdaptiveLearningEngine.buildIsolatedHistoryBlock(session.messages, 8);
  const levelRubric = AdaptiveLearningEngine.buildLevelRubric(level);
  const langInstruction = AdaptiveLearningEngine.buildLanguageInstruction(language, scriptMode);

  const intentFocus =
    intent === 'terminology'
      ? 'Focus strongly on unpacking every difficult research term with both plain meaning and formal technical definition.'
      : intent === 'example'
        ? 'Focus strongly on concrete, memorable practical examples directly illustrating the concept.'
        : intent === 'related'
          ? 'Focus on mapping how this concept connects to closely related concepts, prerequisites, and neighboring disciplines.'
          : intent === 'follow_up'
            ? 'Build directly on the prior turns in THIS session while staying concise and clear.'
            : 'Provide a structured, crystal-clear explanation adapted to the active level.';

  const llm = await callJsonInteraction<{
    answer: string;
    practicalExample?: string;
    terminology?: TerminologyEntry[];
    relatedConcepts?: string[];
    followUpPrompts?: string[];
  }>({
    task: level === 'advanced' ? 'complex_reasoning' : 'normal_explanation',
    thinkingLevel: level === 'advanced' ? 'medium' : 'low',
    systemInstruction: `You are the NAROKA MIND Adaptive AI Learning Assistant.
${levelRubric}
${langInstruction}
DISCIPLINE CONTEXT (informational framing only — do NOT change difficulty because of discipline): ${discipline.name}.
INTENT: ${intentFocus}
GROUNDING RULES:
- Never mix unrelated sessions; rely ONLY on the provided session history and verified evidence below.
- When paper evidence is provided, cite ONLY real [DOC ID, p.N] markers present in the evidence block.
- Never fabricate papers, authors, DOIs, statistics, or publication years.
${healthNotice ? `- Health/clinical context notice applies: avoid giving personal medical advice or treatment directives.` : ''}`,
    prompt: `ISOLATED SESSION HISTORY:\n${isolatedHistory}\n\nVERIFIED PAPER EVIDENCE (RAG v2):\n${evidenceBlock || '(No papers attached — answer using established scientific consensus without fabricating citations.)'}\n\nLEARNER QUESTION:\n${params.question}`,
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        practicalExample: { type: 'string' },
        terminology: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              term: { type: 'string' },
              plainMeaning: { type: 'string' },
              technicalDefinition: { type: 'string' },
            },
            required: ['term', 'plainMeaning', 'technicalDefinition'],
          },
        },
        relatedConcepts: { type: 'array', items: { type: 'string' } },
        followUpPrompts: { type: 'array', items: { type: 'string' } },
      },
      required: ['answer', 'terminology', 'relatedConcepts', 'followUpPrompts'],
    },
  });

  const now = new Date().toISOString();
  const userMessage: LearningMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    intent,
    content: params.question.trim(),
    knowledgeLevel: level,
    language,
    scriptMode,
    citations: [],
    terminology: [],
    practicalExample: '',
    relatedConcepts: [],
    followUpPrompts: [],
    createdAt: now,
  };

  const assistantMessage: LearningMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    intent,
    content: llm.answer,
    knowledgeLevel: level,
    language,
    scriptMode,
    citations,
    terminology: (llm.terminology ?? []).slice(0, 8),
    practicalExample: llm.practicalExample ?? '',
    relatedConcepts: (llm.relatedConcepts ?? []).slice(0, 8),
    followUpPrompts: (llm.followUpPrompts ?? []).slice(0, 4),
    healthSafetyNotice: healthNotice,
    createdAt: new Date().toISOString(),
  };

  const updatedSession: LearningSession = {
    ...session,
    title: session.messages.length === 0 && session.title === 'New Learning Session' ? params.question.trim().slice(0, 72) : session.title,
    topic: session.topic || params.question.trim().slice(0, 120),
    knowledgeLevel: level,
    disciplineId,
    documentIds: validDocIds,
    language,
    scriptMode,
    messages: [...session.messages, userMessage, assistantMessage].slice(-60),
    updatedAt: assistantMessage.createdAt,
  };

  await persistSession(updatedSession);
  return { session: updatedSession, userMessage, assistantMessage };
}

// =============================================================================
// 4. CONCEPT SIMPLIFICATION ENGINE (ALL 7 STRUCTURED COMPONENTS)
// =============================================================================

export async function simplifyConcept(params: {
  userId: number;
  concept: string;
  knowledgeLevel?: KnowledgeLevel;
  disciplineId?: string;
  documentIds?: number[];
  language?: string;
  scriptMode?: LearningScriptMode;
  persist?: boolean;
}): Promise<ConceptSimplificationResult> {
  const profile = await getLearnerProfile(params.userId);
  const level = AdaptiveLearningEngine.resolveEffectiveLevel({
    requestedLevel: params.knowledgeLevel,
    profileLevel: profile.knowledgeLevel,
  });
  const disciplineId = params.disciplineId?.trim() || profile.academicDomain || 'interdisciplinary';
  const discipline = AdaptiveLearningEngine.getDisciplineInfo(disciplineId);
  const language = params.language ?? profile.preferredLanguage ?? 'en';
  const scriptMode = params.scriptMode ?? profile.scriptMode ?? 'native';
  const healthNotice = AdaptiveLearningEngine.getHealthSafetyNotice(disciplineId);

  const { validDocIds, evidenceBlock, citations } = await gatherGroundedEvidence({
    userId: params.userId,
    documentIds: params.documentIds ?? [],
    query: params.concept,
  });

  const levelRubric = AdaptiveLearningEngine.buildLevelRubric(level);
  const langInstruction = AdaptiveLearningEngine.buildLanguageInstruction(language, scriptMode);

  const llm = await callJsonInteraction<{
    simpleExplanation: string;
    stepByStepBreakdown: SimplificationStep[];
    practicalExamples: PracticalExample[];
    analogies: AnalogyItem[];
    keyTakeaways: string[];
    technicalDefinition: string;
    commonMisconceptions: MisconceptionItem[];
    prerequisiteTerms: string[];
    relatedConcepts: string[];
    mathematicalFormulation?: string;
    researchLimitations?: string[];
  }>({
    task: level === 'advanced' ? 'complex_reasoning' : 'normal_explanation',
    thinkingLevel: level === 'advanced' ? 'medium' : 'low',
    systemInstruction: `You are the NAROKA MIND Concept Simplification Engine.
Transform the requested complex scientific concept into ALL 7 required pedagogical components:
1. simpleExplanation (matched to the requested level)
2. stepByStepBreakdown (3-6 ordered steps)
3. practicalExamples (2-3 real concrete examples)
4. analogies (1-2 clear analogies, ALWAYS specifying whereItBreaksDown so intuition never misleads)
5. keyTakeaways (3-5 crisp takeaways)
6. technicalDefinition (accurate formal scholarly definition)
7. commonMisconceptions (2-3 common misunderstandings paired with exact corrections)

${levelRubric}
${langInstruction}
DISCIPLINE CONTEXT (informational framing only — do NOT change difficulty because of discipline): ${discipline.name}.
GROUNDING RULES:
- If paper evidence is provided, anchor claims to real [DOC ID, p.N] markers present in the prompt.
- Never fabricate papers, authors, DOIs, or statistics.
- For mathematicalFormulation, provide clear symbolic equations for intermediate/advanced levels (leave empty string only if genuinely non-mathematical at beginner level).
- For researchLimitations, list real methodological/theoretical limits especially at advanced level.`,
    prompt: `CONCEPT TO SIMPLIFY:\n${params.concept}\n\nVERIFIED PAPER EVIDENCE (RAG v2):\n${evidenceBlock || '(No papers attached — use established scientific knowledge without fabricating citations.)'}`,
    schema: {
      type: 'object',
      properties: {
        simpleExplanation: { type: 'string' },
        stepByStepBreakdown: {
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
        practicalExamples: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              scenario: { type: 'string' },
              domain: { type: 'string' },
            },
            required: ['title', 'scenario', 'domain'],
          },
        },
        analogies: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              analogy: { type: 'string' },
              mapping: { type: 'string' },
              whereItBreaksDown: { type: 'string' },
            },
            required: ['analogy', 'mapping', 'whereItBreaksDown'],
          },
        },
        keyTakeaways: { type: 'array', items: { type: 'string' } },
        technicalDefinition: { type: 'string' },
        commonMisconceptions: {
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
        prerequisiteTerms: { type: 'array', items: { type: 'string' } },
        relatedConcepts: { type: 'array', items: { type: 'string' } },
        mathematicalFormulation: { type: 'string' },
        researchLimitations: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'simpleExplanation',
        'stepByStepBreakdown',
        'practicalExamples',
        'analogies',
        'keyTakeaways',
        'technicalDefinition',
        'commonMisconceptions',
        'prerequisiteTerms',
        'relatedConcepts',
      ],
    },
  });

  const result: ConceptSimplificationResult = {
    id: crypto.randomUUID(),
    userId: params.userId,
    concept: params.concept.trim(),
    knowledgeLevel: level,
    disciplineId,
    language,
    scriptMode,
    documentIds: validDocIds,
    simpleExplanation: llm.simpleExplanation,
    stepByStepBreakdown: (llm.stepByStepBreakdown ?? []).slice(0, 8),
    practicalExamples: (llm.practicalExamples ?? []).slice(0, 5),
    analogies: (llm.analogies ?? []).slice(0, 4),
    keyTakeaways: (llm.keyTakeaways ?? []).slice(0, 8),
    technicalDefinition: llm.technicalDefinition,
    commonMisconceptions: (llm.commonMisconceptions ?? []).slice(0, 6),
    prerequisiteTerms: (llm.prerequisiteTerms ?? []).slice(0, 8),
    relatedConcepts: (llm.relatedConcepts ?? []).slice(0, 8),
    mathematicalFormulation: llm.mathematicalFormulation ?? '',
    researchLimitations: (llm.researchLimitations ?? []).slice(0, 6),
    citations,
    healthSafetyNotice: healthNotice,
    createdAt: new Date().toISOString(),
  };

  if (params.persist !== false) {
    await db.insert(savedInsights).values({
      userId: params.userId,
      documentId: validDocIds[0] ?? null,
      title: `Concept: ${result.concept.slice(0, 120)}`,
      content: JSON.stringify(result),
      category: CAT_SIMPLIFICATION,
      sourceRef: result.id,
    });
  }

  return result;
}

export async function listSimplifications(userId: number): Promise<ConceptSimplificationResult[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_SIMPLIFICATION)))
    .orderBy(desc(savedInsights.createdAt))
    .limit(40);

  const out: ConceptSimplificationResult[] = [];
  for (const r of rows) {
    const parsed = parseJson<ConceptSimplificationResult>(r.content);
    if (parsed && parsed.userId === userId) out.push(parsed);
  }
  return out;
}

export async function deleteSimplification(userId: number, id: string): Promise<boolean> {
  const deleted = await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_SIMPLIFICATION), eq(savedInsights.sourceRef, id)))
    .returning({ id: savedInsights.id });
  return deleted.length > 0;
}

/**
 * Integrates seamlessly with Stage 6 Research Workspace Notes (`ws_note`).
 */
export async function saveLearningOutputToWorkspaceNotes(params: {
  userId: number;
  title: string;
  content: string;
  documentId?: number | null;
}) {
  return saveNote({
    userId: params.userId,
    documentId: params.documentId ?? null,
    title: params.title.slice(0, 150),
    content: params.content,
    noteType: 'note',
  });
}
