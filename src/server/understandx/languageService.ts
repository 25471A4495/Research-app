import type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  LanguageQualityReport,
  ScriptMode,
  TeachingStyle,
  TechTermMode,
  UnderstandXExplanation,
} from '../../types/understandx.ts';
import {
  CORE_TECHNICAL_TERMS,
  getLanguageMeta,
  heuristicDetectLanguage,
  type LanguageRegistryEntry,
} from './languages.ts';

export interface ResolvedScriptDecision {
  requestedScript: ScriptMode;
  resolvedScript: ScriptMode;
  fallbackUsed: boolean;
  fallbackReason: string | null;
}

export interface DetectedInputLanguage {
  code: string;
  name: string;
  confidence: 'script' | 'latin' | 'fallback';
  inputScript: 'native' | 'latin';
  isRomanizedNonEnglish: boolean;
}

export interface EffectiveLanguagePreferences {
  preferredLanguage: string;
  scriptMode: ScriptMode;
  codeSwitching: boolean;
  codeSwitchingMode: CodeSwitchingMode;
  techTermMode: TechTermMode;
  defaultLevel: ExplanationLevel;
  explanationDepth: ExplanationDepth;
  teachingStyle: TeachingStyle;
  isTemporaryOverride: boolean;
}

const ALL_NON_LATIN_SCRIPT_REGEX =
  /[\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0E00-\u0E7F\u0600-\u06FF\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g;

/**
 * Reusable Universal Multilingual Teaching & Language Intelligence Service.
 * All deterministic checks run in <1ms without extra LLM calls.
 */
export class UniversalLanguageService {
  /**
   * Detect the input language AND whether the query was written in native
   * Unicode script or Latin/Romanized letters.
   */
  static detectInputLanguage(text: string): DetectedInputLanguage {
    const det = heuristicDetectLanguage(text);
    const meta = getLanguageMeta(det.code);
    return {
      code: det.code,
      name: meta.name,
      confidence: det.confidence,
      inputScript: det.inputScript,
      isRomanizedNonEnglish: det.code !== 'en' && det.inputScript === 'latin',
    };
  }

  /**
   * Merge saved user preferences with optional per-request temporary overrides.
   * Never mutates or overwrites saved DB defaults.
   */
  static resolveUserPreferences(
    saved: {
      preferredLanguage: string;
      scriptMode: string;
      codeSwitching: boolean;
      codeSwitchingMode?: string | null;
      techTermMode: string;
      defaultLevel: string;
      explanationDepth?: string | null;
      teachingStyle?: string | null;
    },
    overrides?: {
      language?: string;
      scriptMode?: ScriptMode;
      codeSwitching?: boolean;
      codeSwitchingMode?: CodeSwitchingMode;
      techTermMode?: TechTermMode;
      level?: ExplanationLevel;
      explanationDepth?: ExplanationDepth;
      teachingStyle?: TeachingStyle;
    }
  ): EffectiveLanguagePreferences {
    const savedCsMode: CodeSwitchingMode =
      saved.codeSwitchingMode === 'off' ||
      saved.codeSwitchingMode === 'on' ||
      saved.codeSwitchingMode === 'auto'
        ? saved.codeSwitchingMode
        : saved.codeSwitching
          ? 'auto'
          : 'off';

    const requestedCsMode: CodeSwitchingMode =
      overrides?.codeSwitchingMode ??
      (overrides?.codeSwitching !== undefined
        ? overrides.codeSwitching
          ? 'on'
          : 'off'
        : savedCsMode);

    const savedDepth: ExplanationDepth =
      saved.explanationDepth === 'concise' ||
      saved.explanationDepth === 'standard' ||
      saved.explanationDepth === 'deep'
        ? saved.explanationDepth
        : 'standard';

    const savedStyle: TeachingStyle =
      saved.teachingStyle === 'teacher' ||
      saved.teachingStyle === 'socratic' ||
      saved.teachingStyle === 'practical' ||
      saved.teachingStyle === 'academic'
        ? saved.teachingStyle
        : 'teacher';

    const effectiveLang = overrides?.language ?? saved.preferredLanguage;
    const effectiveScript = (overrides?.scriptMode ?? saved.scriptMode) as ScriptMode;
    const effectiveTech = (overrides?.techTermMode ?? saved.techTermMode) as TechTermMode;
    const effectiveLevel = (overrides?.level ?? saved.defaultLevel) as ExplanationLevel;
    const effectiveDepth = overrides?.explanationDepth ?? savedDepth;
    const effectiveStyle = overrides?.teachingStyle ?? savedStyle;

    const isTemporaryOverride =
      (overrides?.language !== undefined && overrides.language !== saved.preferredLanguage) ||
      (overrides?.scriptMode !== undefined && overrides.scriptMode !== saved.scriptMode) ||
      requestedCsMode !== savedCsMode ||
      (overrides?.techTermMode !== undefined && overrides.techTermMode !== saved.techTermMode) ||
      (overrides?.level !== undefined && overrides.level !== saved.defaultLevel) ||
      effectiveDepth !== savedDepth ||
      effectiveStyle !== savedStyle;

    return {
      preferredLanguage: effectiveLang,
      scriptMode: effectiveScript,
      codeSwitching: requestedCsMode !== 'off',
      codeSwitchingMode: requestedCsMode,
      techTermMode: effectiveTech,
      defaultLevel: effectiveLevel,
      explanationDepth: effectiveDepth,
      teachingStyle: effectiveStyle,
      isTemporaryOverride,
    };
  }

  /**
   * Resolve the target output script safely.
   * When Romanized script is requested for a language whose registry flags
   * romanization as unavailable, gracefully falls back to native script and
   * returns a clear limitation disclosure rather than hallucinating quality.
   */
  static resolveOutputScript(
    languageCode: string,
    requestedScript: ScriptMode
  ): ResolvedScriptDecision {
    if (languageCode === 'en') {
      return {
        requestedScript,
        resolvedScript: 'native',
        fallbackUsed: false,
        fallbackReason: null,
      };
    }

    const meta = getLanguageMeta(languageCode);
    if (requestedScript === 'transliteration' && !meta.supportsRomanization) {
      return {
        requestedScript,
        resolvedScript: 'native',
        fallbackUsed: true,
        fallbackReason: `Natural Romanized generation is not reliably available for ${meta.name}. Using Native Script (${meta.nativeName}) to preserve clarity and accuracy.`,
      };
    }

    return {
      requestedScript,
      resolvedScript: requestedScript,
      fallbackUsed: false,
      fallbackReason: null,
    };
  }

  /**
   * Dedicated directive ensuring authentic, natural Romanized output with ZERO
   * accidental native Unicode characters leaked into the response.
   */
  static generateRomanizedDirective(meta: LanguageRegistryEntry): string {
    const label = meta.romanizationLabel ?? `Romanized ${meta.name}`;
    const sample = meta.romanizedSample
      ? ` Tone & grammar example (do NOT copy verbatim): "${meta.romanizedSample}"`
      : '';
    return (
      `CRITICAL SCRIPT RULE — ROMANIZED ${meta.name.toUpperCase()} (${label}): ` +
      `Write the ENTIRE response using ONLY English/Latin alphabet letters (A–Z, a–z, numbers, standard punctuation). ` +
      `DO NOT output a single character of ${meta.nativeName} native Unicode script anywhere in headings, steps, analogies, terminology, or summaries. ` +
      `Use natural spoken/educational ${label} grammar and sentence structure that students read effortlessly — NOT stiff literal word-by-word transliteration.` +
      sample
    );
  }

  static generateNativeScriptDirective(meta: LanguageRegistryEntry): string {
    const sample = meta.nativeSample
      ? ` Natural style reference: "${meta.nativeSample}"`
      : '';
    return (
      `SCRIPT RULE — NATIVE SCRIPT (${meta.nativeName}): ` +
      `Write fluent, natural ${meta.name} in its native script (${meta.nativeName}) throughout the explanation. ` +
      `Avoid robotic word-by-word translations; explain ideas as a skilled native ${meta.name} educator.` +
      sample
    );
  }

  static applyCodeSwitchingDirective(
    meta: LanguageRegistryEntry,
    mode: CodeSwitchingMode,
    resolvedScript: ScriptMode,
    detected?: DetectedInputLanguage
  ): string {
    if (meta.code === 'en') {
      return '';
    }
    const effectiveOn =
      mode === 'on' ||
      (mode === 'auto' &&
        (resolvedScript === 'mixed' ||
          resolvedScript === 'transliteration' ||
          Boolean(detected?.isRomanizedNonEnglish) ||
          meta.supportsCodeSwitching));

    if (mode === 'off') {
      return (
        `CODE-SWITCHING IS OFF: Keep sentence flow cleanly in ${meta.name} without conversational English fillers. ` +
        `Only include English technical words if required by the technical terminology setting.`
      );
    }

    if (!effectiveOn) {
      return `Use clean, natural ${meta.name} sentence flow suitable for academic learning.`;
    }

    const sample = meta.codeSwitchSample
      ? ` Natural code-switching tone reference: "${meta.codeSwitchSample}"`
      : '';
    return (
      `CODE-SWITCHING IS ${mode === 'auto' ? 'AUTO-ENABLED' : 'ENABLED'}: ` +
      `Act like an outstanding bilingual professor teaching in ${meta.name}. ` +
      `Keep the grammar, explanations, intuition, and analogies natural in ${meta.name}, ` +
      `while seamlessly retaining widely established English technical/academic terms whenever they preserve precision.` +
      sample
    );
  }

  static preserveTechnicalTermsDirective(
    meta: LanguageRegistryEntry,
    techTermMode: TechTermMode
  ): string {
    const exampleTerms = 'Machine Learning, Neural Network, Backpropagation, Gradient Descent, Database, API, Algorithm, Overfitting, Regression';
    if (techTermMode === 'keep_english') {
      return (
        `TECHNICAL TERMINOLOGY (PRESERVE ENGLISH): Keep standard scientific, engineering, mathematical, and programming terms in English (e.g., ${exampleTerms}) and explain their meaning naturally in ${meta.name}.`
      );
    }
    if (techTermMode === 'bilingual') {
      return (
        `TECHNICAL TERMINOLOGY (BILINGUAL): On first mention, show each important technical term in English paired with its natural ${meta.name} explanation (e.g., "Overfitting — ...").`
      );
    }
    return (
      `TECHNICAL TERMINOLOGY (LOCALIZED): Use well-established ${meta.name} equivalents for technical concepts where natural and unambiguous, adding the English term in parentheses only when needed for academic precision.`
    );
  }

  static buildDepthDirective(depth: ExplanationDepth): string {
    switch (depth) {
      case 'concise':
        return 'EXPLANATION DEPTH — CONCISE: Keep each section crisp, high-signal, and scannable. Focus directly on the core mental model and key steps without filler.';
      case 'standard':
        return 'EXPLANATION DEPTH — STANDARD: Provide a well-balanced, thorough educational walkthrough with intuition, clear steps, relatable examples, and technical accuracy.';
      case 'deep':
        return 'EXPLANATION DEPTH — DEEP DIVE: Deliver a comprehensive lecture-grade breakdown covering underlying mechanisms, edge cases, mathematical/algorithmic intuition, assumptions, and trade-offs.';
    }
  }

  static buildTeachingStyleDirective(style: TeachingStyle): string {
    switch (style) {
      case 'teacher':
        return 'TEACHING STYLE — PATIENT TEACHER: Warm, structured, step-by-step guidance that anticipates confusion and builds confidence.';
      case 'socratic':
        return 'TEACHING STYLE — SOCRATIC MENTOR: Prompt curiosity with guiding "why" questions, surface the reasoning behind each step, and encourage active checking in suggestedFollowUps.';
      case 'practical':
        return 'TEACHING STYLE — PRACTICAL ENGINEER: Emphasize real-world systems, hands-on engineering intuition, concrete scenarios, and debugging/usage trade-offs.';
      case 'academic':
        return 'TEACHING STYLE — ACADEMIC SCHOLAR: Maintain formal conceptual rigor, precise definitions, theoretical framing, explicit assumptions, and clear literature boundaries.';
    }
  }

  /**
   * Master prompt composer combining language, script enforcement,
   * code-switching mode, technical term preservation, depth, and teaching style.
   */
  static buildPromptDirectives(params: {
    language: string;
    scriptMode: ScriptMode;
    codeSwitching?: boolean;
    codeSwitchingMode?: CodeSwitchingMode;
    techTermMode: TechTermMode;
    explanationDepth?: ExplanationDepth;
    teachingStyle?: TeachingStyle;
    detectedInput?: DetectedInputLanguage;
  }): { instruction: string; scriptDecision: ResolvedScriptDecision; effectiveCsMode: CodeSwitchingMode } {
    const csMode: CodeSwitchingMode =
      params.codeSwitchingMode ??
      (params.codeSwitching === false ? 'off' : 'auto');
    const depth: ExplanationDepth = params.explanationDepth ?? 'standard';
    const style: TeachingStyle = params.teachingStyle ?? 'teacher';

    const scriptDecision = this.resolveOutputScript(params.language, params.scriptMode);

    if (params.language === 'en') {
      const instruction = [
        'Target Language: English.',
        'Respond in clear, natural, articulate academic English suitable for teaching.',
        this.buildDepthDirective(depth),
        this.buildTeachingStyleDirective(style),
      ].join('\n');
      return { instruction, scriptDecision, effectiveCsMode: 'off' };
    }

    const meta = getLanguageMeta(params.language);

    const scriptRule =
      scriptDecision.resolvedScript === 'transliteration'
        ? this.generateRomanizedDirective(meta)
        : scriptDecision.resolvedScript === 'mixed'
          ? `SCRIPT RULE — NATURAL MIXED ${meta.name.toUpperCase()}: Blend natural conversational ${meta.name} seamlessly with English academic terminology. If the student wrote in Latin/Romanized letters (${meta.romanizationLabel ?? 'Romanized'}), respond strictly in natural Romanized ${meta.name} with zero native script characters; otherwise write fluent ${meta.name} native script paired cleanly with English technical terms.`
          : this.generateNativeScriptDirective(meta);

    const parts = [
      `Target Language: ${meta.name} (${meta.nativeName}).`,
      scriptRule,
      this.applyCodeSwitchingDirective(meta, csMode, scriptDecision.resolvedScript, params.detectedInput),
      this.preserveTechnicalTermsDirective(meta, params.techTermMode),
      this.buildDepthDirective(depth),
      this.buildTeachingStyleDirective(style),
      'ACCURACY GUARANTEE: Changing the language or script must NEVER alter, dilute, or distort scientific accuracy, equations, numbers, or logical rigor.',
    ].filter(Boolean);

    return {
      instruction: parts.join('\n'),
      scriptDecision,
      effectiveCsMode: csMode,
    };
  }

  /**
   * Deterministically verifies script consistency.
   * For Romanized-only mode, flags ANY leaked native Unicode script characters.
   */
  static validateScriptConsistency(
    text: string,
    languageCode: string,
    resolvedScript: ScriptMode
  ): { consistent: boolean; leakedNativeCharCount: number; leakedSample: string | null } {
    if (languageCode === 'en' || resolvedScript !== 'transliteration') {
      return { consistent: true, leakedNativeCharCount: 0, leakedSample: null };
    }

    const meta = getLanguageMeta(languageCode);
    const regex = meta.nativeScriptPattern
      ? new RegExp(meta.nativeScriptPattern.source, 'g')
      : ALL_NON_LATIN_SCRIPT_REGEX;

    const matches = text.match(regex) ?? [];
    if (matches.length === 0) {
      return { consistent: true, leakedNativeCharCount: 0, leakedSample: null };
    }

    const sampleMatch = text.match(
      new RegExp(`.{0,12}${meta.nativeScriptPattern?.source ?? ALL_NON_LATIN_SCRIPT_REGEX.source}.{0,12}`)
    );
    return {
      consistent: false,
      leakedNativeCharCount: matches.length,
      leakedSample: sampleMatch ? sampleMatch[0].trim() : matches.slice(0, 8).join(''),
    };
  }

  /**
   * Validates overall language consistency & preserved English technical terms
   * on a generated text block.
   */
  static validateLanguageConsistency(params: {
    text: string;
    question?: string;
    languageCode: string;
    resolvedScript: ScriptMode;
    techTermMode: TechTermMode;
  }): {
    scriptConsistent: boolean;
    leakedNativeCharCount: number;
    leakedSample: string | null;
    preservedTechTerms: string[];
    expectedNativePresent: boolean;
  } {
    const scriptCheck = this.validateScriptConsistency(
      params.text,
      params.languageCode,
      params.resolvedScript
    );

    const lowerOut = params.text.toLowerCase();
    const lowerQ = (params.question ?? '').toLowerCase();

    const preservedTechTerms = CORE_TECHNICAL_TERMS.filter(
      (term) => lowerOut.includes(term.toLowerCase()) || (lowerQ.includes(term.toLowerCase()) && lowerOut.includes(term.toLowerCase()))
    ).slice(0, 12);

    const meta = getLanguageMeta(params.languageCode);
    const expectedNativePresent =
      params.resolvedScript !== 'native' ||
      params.languageCode === 'en' ||
      !meta.nativeScriptPattern
        ? true
        : meta.nativeScriptPattern.test(params.text);

    return {
      scriptConsistent: scriptCheck.consistent,
      leakedNativeCharCount: scriptCheck.leakedNativeCharCount,
      leakedSample: scriptCheck.leakedSample,
      preservedTechTerms,
      expectedNativePresent,
    };
  }

  /**
   * Generates a complete deterministic quality report attached to UnderstandX
   * explanations with zero extra LLM calls.
   */
  static evaluateGenerationQuality(params: {
    explanation: UnderstandXExplanation;
    question: string;
    outputLanguage: string;
    scriptDecision: ResolvedScriptDecision;
    codeSwitchingMode: CodeSwitchingMode;
    techTermMode: TechTermMode;
    explanationDepth: ExplanationDepth;
    teachingStyle: TeachingStyle;
  }): LanguageQualityReport {
    const combinedText = [
      params.explanation.conceptTitle,
      params.explanation.simpleDefinition,
      params.explanation.simpleUnderstanding,
      params.explanation.howItWorks,
      params.explanation.technicalExplanation,
      params.explanation.summary,
      ...(params.explanation.stepByStep ?? []).map((s) => `${s.title} ${s.explanation}`),
    ]
      .filter(Boolean)
      .join(' ');

    const validation = this.validateLanguageConsistency({
      text: combinedText,
      question: params.question,
      languageCode: params.outputLanguage,
      resolvedScript: params.scriptDecision.resolvedScript,
      techTermMode: params.techTermMode,
    });

    const notes: string[] = [];
    let score = 1.0;

    if (params.scriptDecision.fallbackUsed && params.scriptDecision.fallbackReason) {
      notes.push(params.scriptDecision.fallbackReason);
      score -= 0.1;
    }

    if (!validation.scriptConsistent) {
      notes.push(
        `Detected ${validation.leakedNativeCharCount} native-script character(s) inside Romanized output${validation.leakedSample ? ` (e.g. "${validation.leakedSample}")` : ''}.`
      );
      score -= Math.min(0.45, 0.2 + validation.leakedNativeCharCount * 0.01);
    } else if (params.scriptDecision.resolvedScript === 'transliteration') {
      notes.push('Verified clean Latin/Romanized script with zero leaked native characters.');
    }

    if (!validation.expectedNativePresent) {
      notes.push('Expected native script characters were sparse in the generated explanation.');
      score -= 0.15;
    }

    if (validation.preservedTechTerms.length > 0) {
      notes.push(`Preserved English technical terms: ${validation.preservedTechTerms.slice(0, 6).join(', ')}.`);
    }

    const meta = getLanguageMeta(params.outputLanguage);
    if (meta.qualityStatus === 'beta') {
      notes.push(`${meta.name} support is currently marked beta — review phrasing carefully.`);
    }

    return {
      outputLanguage: params.outputLanguage,
      requestedScript: params.scriptDecision.requestedScript,
      resolvedScript: params.scriptDecision.resolvedScript,
      scriptFallbackUsed: params.scriptDecision.fallbackUsed,
      scriptFallbackReason: params.scriptDecision.fallbackReason,
      scriptConsistent: validation.scriptConsistent,
      leakedNativeCharCount: validation.leakedNativeCharCount,
      leakedSample: validation.leakedSample,
      codeSwitchingMode: params.codeSwitchingMode,
      preservedTechTerms: validation.preservedTechTerms,
      explanationDepth: params.explanationDepth,
      teachingStyle: params.teachingStyle,
      qualityScore: Math.max(0.2, Math.round(score * 100) / 100),
      notes,
    };
  }
}
