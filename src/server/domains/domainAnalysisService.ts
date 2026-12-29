import { DISCIPLINE_MAP, HEALTH_SAFETY_NOTICE } from './taxonomy.ts';
import type {
  DisciplineId,
  DomainAnalysisResult,
  DomainTemplate,
  EvidenceStudyType,
} from './types.ts';

/**
 * DomainAnalysisService:
 * Detects study/evidence types (preclinical, clinical trial, observational, review, etc.),
 * normalizes template-guided domain extractions, filters invalid page citations,
 * and enforces medical/pharmaceutical/finance safety notices.
 */
export class DomainAnalysisService {
  static inferStudyType(text: string): EvidenceStudyType {
    const t = text.toLowerCase();
    if (/\bmeta[- ]analysis\b/.test(t)) return 'meta_analysis';
    if (/\bsystematic\s+review\b/.test(t)) return 'systematic_review';
    if (/\b(randomized\s+controlled\s+trial|double[- ]blind|phase\s+(?:i|ii|iii|iv)\s+trial|clinical\s+trial)\b/.test(t)) {
      return 'clinical_trial';
    }
    if (/\b(in\s+vivo|in\s+vitro|animal\s+model|mouse\s+model|rat\s+model|cell\s+line|preclinical|xenograft)\b/.test(t)) {
      return 'preclinical';
    }
    if (/\b(retrospective\s+cohort|prospective\s+cohort|case[- ]control|cross[- ]sectional|observational\s+study)\b/.test(t)) {
      return 'observational';
    }
    if (/\bmixed[- ]methods?\b/.test(t)) return 'mixed_methods';
    if (/\b(ethnograph|semi[- ]structured\s+interview|thematic\s+analysis|grounded\s+theory|focus\s+group)\b/.test(t)) {
      return 'qualitative';
    }
    if (/\b(questionnaire|likert|survey\s+of|panel\s+data|econometric)\b/.test(t)) {
      return 'survey_empirical';
    }
    if (/\b(theorem|lemma|proof|closed[- ]form)\b/.test(t)) return 'theoretical_mathematical';
    if (/\b(finite\s+element|cfd|simulation|monte\s+carlo|benchmark|ablation)\b/.test(t)) {
      return 'simulation_computational';
    }
    if (/\b(assay|synthesized|spectr|chromatograph|field\s+trial|crop\s+yield)\b/.test(t)) {
      return 'experimental_lab';
    }
    return 'not_specified';
  }

  static normalizeAnalysis(params: {
    documentId: number;
    documentTitle: string;
    domainId: DisciplineId;
    template: DomainTemplate;
    validPages: Set<number>;
    rawText: string;
    rawResult: Partial<DomainAnalysisResult>;
    ragEngineUsed: string;
  }): DomainAnalysisResult {
    const def = DISCIPLINE_MAP.get(params.domainId) ?? DISCIPLINE_MAP.get('interdisciplinary')!;
    const studyType: EvidenceStudyType =
      params.rawResult.evidenceStudyType && params.rawResult.evidenceStudyType !== 'not_specified'
        ? params.rawResult.evidenceStudyType
        : this.inferStudyType(params.rawText);

    const fields = (params.rawResult.fields ?? []).map((f) => {
      const cleanedVal = f.value?.trim() || null;
      const validPages = [...new Set((f.sourcePages ?? []).filter((p) => params.validPages.has(p)))].sort((a, b) => a - b);
      return {
        fieldKey: f.fieldKey || f.label.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
        label: f.label,
        value: cleanedVal,
        status: cleanedVal ? ('reported' as const) : f.status === 'not_applicable' ? ('not_applicable' as const) : ('insufficient_evidence' as const),
        sourcePages: validPages,
        evidenceQuote: (f.evidenceQuote ?? '').slice(0, 400),
      };
    });

    // Ensure every configured template field is accounted for explicitly
    const existingLabels = new Set(fields.map((f) => f.label.toLowerCase()));
    const insufficientItems: string[] = [...(params.rawResult.insufficientEvidenceItems ?? [])];
    for (const tplField of params.template.extractionFields) {
      if (!existingLabels.has(tplField.toLowerCase())) {
        fields.push({
          fieldKey: tplField.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
          label: tplField,
          value: null,
          status: 'insufficient_evidence',
          sourcePages: [],
          evidenceQuote: '',
        });
      }
    }
    for (const f of fields) {
      if (f.status === 'insufficient_evidence') {
        insufficientItems.push(`${f.label}: Not explicitly reported in retrieved paper evidence.`);
      }
    }

    const citations = (params.rawResult.citations ?? [])
      .filter((c) => c.pageNumber === null || params.validPages.has(c.pageNumber))
      .slice(0, 24);

    const safetyNotice = def.isHealthSensitive
      ? HEALTH_SAFETY_NOTICE
      : params.template.safetyNotice || '';

    return {
      documentId: params.documentId,
      documentTitle: params.documentTitle,
      domainId: def.id,
      domainName: def.name,
      familyId: params.template.familyId,
      evidenceStudyType: studyType,
      executiveSummary: params.rawResult.executiveSummary?.trim() || 'No summary extracted.',
      authorClaimsSummary: params.rawResult.authorClaimsSummary?.trim() || '',
      aiInterpretationNote:
        params.rawResult.aiInterpretationNote?.trim() ||
        'Interpretation is separated from author-reported observations. Verify claims against original pages.',
      fields,
      limitations: [...new Set(params.rawResult.limitations ?? [])].slice(0, 10),
      insufficientEvidenceItems: [...new Set(insufficientItems)].slice(0, 12),
      safetyNotice,
      isHealthEducationalOnly: def.isHealthSensitive,
      citations,
      ragEngineUsed: params.ragEngineUsed,
      analyzedAt: new Date().toISOString(),
    };
  }
}
