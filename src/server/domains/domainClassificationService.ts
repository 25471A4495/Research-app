import { DISCIPLINE_CATALOG, DISCIPLINE_MAP } from './taxonomy.ts';
import type { DisciplineId, DomainClassification } from './types.ts';

/**
 * DomainClassificationService:
 * Hierarchical multi-label research-domain classification across all 31 disciplines.
 * Computes grounded keyword evidence scores, secondary domains, subdisciplines,
 * confidence, and explicit uncertainty notes — never forces ambiguous papers into a false single label.
 */
export class DomainClassificationService {
  static classifyDeterministic(params: {
    documentId: number;
    title: string;
    abstract?: string;
    textSample: string;
    topics?: string[];
  }): DomainClassification {
    const combined = `${params.title}\n${params.title}\n${params.abstract ?? ''}\n${(params.topics ?? []).join(' ')}\n${params.textSample.slice(0, 12000)}`;

    const rawScores: Array<{ domainId: DisciplineId; domainName: string; hits: number; keywords: string[] }> = [];

    for (const def of DISCIPLINE_CATALOG) {
      if (def.id === 'interdisciplinary') continue;
      const flags = def.keywords.flags.includes('g') ? def.keywords.flags : `${def.keywords.flags}g`;
      const re = new RegExp(def.keywords.source, flags);
      const matches = combined.match(re) ?? [];
      if (matches.length === 0) continue;
      const uniqueKw = [...new Set(matches.map((m) => m.toLowerCase()))].slice(0, 6);
      // Title/abstract hits weigh naturally higher via repetition above; combine unique breadth + total frequency
      const score = uniqueKw.length * 1.6 + Math.min(matches.length, 15) * 0.4;
      rawScores.push({ domainId: def.id, domainName: def.name, hits: score, keywords: uniqueKw });
    }

    rawScores.sort((a, b) => b.hits - a.hits);

    const maxScore = rawScores[0]?.hits ?? 0;
    const multiLabelScores = rawScores.slice(0, 6).map((r) => ({
      domainId: r.domainId,
      domainName: r.domainName,
      score: Math.round((r.hits / Math.max(maxScore, 1)) * 100) / 100,
      evidenceKeywords: r.keywords,
    }));

    if (rawScores.length === 0) {
      const def = DISCIPLINE_MAP.get('interdisciplinary')!;
      return {
        documentId: params.documentId,
        primaryDomain: 'interdisciplinary',
        primaryDomainName: def.name,
        familyId: def.familyId,
        secondaryDomains: [],
        subdisciplines: [],
        multiLabelScores: [],
        confidence: 0.25,
        uncertaintyNote: 'Insufficient domain-specific keyword evidence; assigned Interdisciplinary Research pending user review.',
        isMultiDisciplinary: true,
        source: 'heuristic',
        classifiedAt: new Date().toISOString(),
      };
    }

    const top = rawScores[0];
    const second = rawScores[1];
    const secondaryDomains = rawScores
      .slice(1, 4)
      .filter((r) => r.hits >= maxScore * 0.42 && r.hits >= 2.0)
      .map((r) => r.domainId);

    const margin = second ? (top.hits - second.hits) / Math.max(top.hits, 1) : 1;
    const confidence = Math.round(Math.min(0.92, Math.max(0.32, 0.35 + Math.min(top.hits / 12, 0.35) + margin * 0.22)) * 100) / 100;

    const primaryDef = DISCIPLINE_MAP.get(top.domainId)!;
    const isMultiDisciplinary = secondaryDomains.length > 0 || (second != null && second.hits >= maxScore * 0.6);

    const subdisciplines = primaryDef.subdisciplines.filter((sub) => {
      const words = sub.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w.length >= 4);
      const lower = combined.toLowerCase();
      return words.some((w) => lower.includes(w));
    }).slice(0, 4);

    let uncertaintyNote = '';
    if (confidence < 0.55) {
      uncertaintyNote = 'Low classification confidence due to sparse or mixed terminology; review and correct if needed.';
    } else if (isMultiDisciplinary) {
      uncertaintyNote = `Cross-disciplinary overlap detected with ${secondaryDomains.map((d) => DISCIPLINE_MAP.get(d)?.name ?? d).join(', ')}.`;
    }

    return {
      documentId: params.documentId,
      primaryDomain: top.domainId,
      primaryDomainName: primaryDef.name,
      familyId: primaryDef.familyId,
      secondaryDomains,
      subdisciplines,
      multiLabelScores,
      confidence,
      uncertaintyNote,
      isMultiDisciplinary,
      source: 'heuristic',
      classifiedAt: new Date().toISOString(),
    };
  }

  static buildUserCorrection(params: {
    documentId: number;
    primaryDomain: DisciplineId;
    secondaryDomains?: DisciplineId[];
    subdisciplines?: string[];
  }): DomainClassification {
    const primaryDef = DISCIPLINE_MAP.get(params.primaryDomain) ?? DISCIPLINE_MAP.get('interdisciplinary')!;
    const secondary = [...new Set((params.secondaryDomains ?? []).filter((d) => d !== primaryDef.id))];
    return {
      documentId: params.documentId,
      primaryDomain: primaryDef.id,
      primaryDomainName: primaryDef.name,
      familyId: primaryDef.familyId,
      secondaryDomains: secondary,
      subdisciplines: [...new Set((params.subdisciplines ?? []).map((s) => s.trim()).filter(Boolean))].slice(0, 6),
      multiLabelScores: [
        { domainId: primaryDef.id, domainName: primaryDef.name, score: 1, evidenceKeywords: ['user_verified'] },
        ...secondary.map((d) => ({
          domainId: d,
          domainName: DISCIPLINE_MAP.get(d)?.name ?? d,
          score: 0.75,
          evidenceKeywords: ['user_verified'],
        })),
      ],
      confidence: 1,
      uncertaintyNote: 'Verified and set manually by researcher.',
      isMultiDisciplinary: secondary.length > 0 || primaryDef.id === 'interdisciplinary',
      source: 'user_corrected',
      classifiedAt: new Date().toISOString(),
    };
  }
}
