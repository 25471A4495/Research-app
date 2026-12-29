import { DISCIPLINE_CATALOG, HEALTH_SAFETY_NOTICE } from '../domains/taxonomy.ts';
import { getLanguageMeta } from '../understandx/languages.ts';
import { UniversalLanguageService } from '../understandx/languageService.ts';
import {
  ADAPTIVE_LEVEL_CONTRACTS,
  type KnowledgeLevel,
  type LearningScriptMode,
} from './types.ts';

/**
 * AdaptiveLearningEngine:
 * Strictly decouples knowledgeLevel (beginner | intermediate | advanced) from
 * the learner's academicDomain. Never assumes or restricts difficulty from branch.
 */
export class AdaptiveLearningEngine {
  /**
   * Resolves active explanation level strictly by explicit learner choice:
   * 1) Explicit per-request override
   * 2) Active session level (which the learner can switch at any time)
   * 3) Saved learner preference
   * 4) Safe neutral default ('beginner')
   *
   * Intentionally does NOT accept or inspect academicDomain/branch.
   */
  static resolveEffectiveLevel(params: {
    requestedLevel?: KnowledgeLevel | null;
    sessionLevel?: KnowledgeLevel | null;
    profileLevel?: KnowledgeLevel | null;
  }): KnowledgeLevel {
    return params.requestedLevel ?? params.sessionLevel ?? params.profileLevel ?? 'beginner';
  }

  static getDisciplineInfo(disciplineId?: string | null) {
    if (!disciplineId || disciplineId === 'interdisciplinary') {
      return { id: 'interdisciplinary', name: 'Interdisciplinary', isHealthSensitive: false };
    }
    const found = DISCIPLINE_CATALOG.find((d) => d.id === disciplineId);
    if (!found) {
      return { id: disciplineId, name: disciplineId.replace(/_/g, ' '), isHealthSensitive: false };
    }
    return {
      id: found.id,
      name: found.name,
      isHealthSensitive: found.isHealthSensitive,
    };
  }

  static getHealthSafetyNotice(disciplineId?: string | null): string | null {
    return this.getDisciplineInfo(disciplineId).isHealthSensitive ? HEALTH_SAFETY_NOTICE : null;
  }

  static buildLevelRubric(level: KnowledgeLevel): string {
    const contract = ADAPTIVE_LEVEL_CONTRACTS[level];
    if (level === 'beginner') {
      return `EXPLANATION LEVEL: BEGINNER (${contract.tagline})
REQUIREMENTS:
- Use simple, everyday, accessible language with short clear sentences.
- Give basic definitions BEFORE introducing any technical term.
- Include concrete everyday examples anyone can picture.
- Walk through the idea step by step in logical order.
- Avoid dense equations unless strictly needed (if referenced, explain verbally in plain words).`;
    }
    if (level === 'intermediate') {
      return `EXPLANATION LEVEL: INTERMEDIATE (${contract.tagline})
REQUIREMENTS:
- Use accurate technical terminology and define nuanced distinctions.
- Explicitly explain relationships between connected concepts and trade-offs.
- Provide practical real-world or laboratory applications.
- Include relevant mathematical foundations (clear symbolic form + plain explanation of variables).`;
    }
    return `EXPLANATION LEVEL: ADVANCED (${contract.tagline})
REQUIREMENTS:
- Deliver rigorous, research-grade scientific explanations.
- Detail underlying research methodologies, assumptions, and experimental designs.
- Provide precise formal mathematical formulations (notation, variables, regimes of validity).
- Critically examine technical limitations, failure modes, and open research questions.
- Highlight current research-level applications and frontiers.`;
  }

  static buildLanguageInstruction(languageCode: string, scriptMode: LearningScriptMode): string {
    const meta = getLanguageMeta(languageCode);
    const scriptDecision = UniversalLanguageService.resolveOutputScript(languageCode, scriptMode);
    if (languageCode === 'en') {
      return 'OUTPUT LANGUAGE: English (clear, natural academic prose).';
    }
    const langName = meta ? `${meta.name} (${meta.nativeName})` : languageCode;
    const modeNote =
      scriptDecision.resolvedScript === 'transliteration'
        ? `Write explanations using Latin/Romanized transliteration (${meta?.romanizationLabel ?? 'romanized'}), keeping core scientific terms recognizable in English.`
        : scriptDecision.resolvedScript === 'mixed'
          ? `Use natural ${langName} mixed with standard English scientific/technical terms (code-switched) for clarity.`
          : `Write natural explanations in ${langName} native script while keeping standard symbols, formulas, and widely recognized technical terms accurate.`;
    return `OUTPUT LANGUAGE: ${langName}. ${modeNote}`;
  }

  /**
   * Builds isolated conversational context containing ONLY messages from the
   * specified session (never merges or references unrelated sessions).
   */
  static buildIsolatedHistoryBlock(
    messages: Array<{ role: 'user' | 'assistant'; content: string; knowledgeLevel: KnowledgeLevel }>,
    maxTurns = 8
  ): string {
    if (messages.length === 0) return '(Start of a fresh, isolated learning session.)';
    const tail = messages.slice(-maxTurns);
    return tail
      .map((m, idx) => `Turn ${idx + 1} [${m.role.toUpperCase()} | ${m.knowledgeLevel}]: ${m.content.slice(0, 700)}`)
      .join('\n\n');
  }
}
