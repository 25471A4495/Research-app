import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import { DISCIPLINE_MAP } from './taxonomy.ts';
import type {
  CrossDomainEvidenceRef,
  CrossDomainSynthesisResult,
  DisciplineId,
  DomainAnalysisResult,
} from './types.ts';

/**
 * CrossDomainIntelligenceService:
 * Synthesizes shared methodologies, common concepts, ontology-verified terminology bridges,
 * cross-domain applications, conflicting findings, and research opportunities across disciplines.
 * Keeps evidence from each discipline separately traceable.
 */
export class CrossDomainIntelligenceService {
  static buildDeterministicBridges(params: {
    papers: Array<{
      documentId: number;
      title: string;
      discipline: DisciplineId;
      textSample: string;
      analysis?: DomainAnalysisResult | null;
    }>;
  }): Pick<
    CrossDomainSynthesisResult,
    'domainsInvolved' | 'terminologyBridges' | 'sharedMethodologies' | 'commonConcepts'
  > {
    const domainCounts = new Map<DisciplineId, number>();
    const termOccurrences = new Map<string, CrossDomainEvidenceRef[]>();
    const methodOccurrences = new Map<string, CrossDomainEvidenceRef[]>();

    for (const p of params.papers) {
      domainCounts.set(p.discipline, (domainCounts.get(p.discipline) ?? 0) + 1);
      const matched = OntologyIntegrationService.matchText(p.textSample);
      for (const m of matched) {
        const list = termOccurrences.get(m.term) ?? [];
        list.push({
          documentId: p.documentId,
          documentTitle: p.title,
          discipline: p.discipline,
          pageNumber: null,
          excerpt: `Matched ${m.standardName}: ${m.term}`,
        });
        termOccurrences.set(m.term, list);
      }

      if (p.analysis) {
        for (const f of p.analysis.fields) {
          if (f.status === 'reported' && f.value && /method|design|model|protocol|algorithm/i.test(f.label)) {
            const key = f.label;
            const list = methodOccurrences.get(key) ?? [];
            list.push({
              documentId: p.documentId,
              documentTitle: p.title,
              discipline: p.discipline,
              pageNumber: f.sourcePages[0] ?? null,
              excerpt: f.value.slice(0, 180),
            });
            methodOccurrences.set(key, list);
          }
        }
      }
    }

    const domainsInvolved = [...domainCounts.entries()].map(([domainId, paperCount]) => ({
      domainId,
      domainName: DISCIPLINE_MAP.get(domainId)?.name ?? domainId,
      paperCount,
    }));

    const commonConcepts = [...termOccurrences.entries()]
      .filter(([, refs]) => refs.length >= 2)
      .map(([concept, evidence]) => ({ concept, evidence }));

    const sharedMethodologies = [...methodOccurrences.entries()]
      .filter(([, refs]) => refs.length >= 2)
      .map(([methodology, evidence]) => ({ methodology, evidence }));

    // Build ontology-verified terminology bridges (only where curated links actually exist!)
    const presentDomains = new Set(params.papers.map((p) => p.discipline));
    const terminologyBridges: CrossDomainSynthesisResult['terminologyBridges'] = [];
    for (const [concept] of termOccurrences.entries()) {
      const entry = OntologyIntegrationService.searchTerms(concept)[0];
      if (!entry || entry.crossDomainLinks.length === 0) continue;
      const equivalents: Array<{ domain: DisciplineId; term: string }> = [
        { domain: entry.domains[0], term: entry.term },
        ...entry.crossDomainLinks.map((l) => ({ domain: l.domain, term: l.equivalentTerm })),
      ];
      const overlaps = entry.crossDomainLinks.some((l) => presentDomains.has(l.domain));
      if (overlaps || presentDomains.size >= 2) {
        terminologyBridges.push({
          concept: entry.term,
          equivalents,
          note: `${entry.standardName}: ${entry.crossDomainLinks.map((l) => l.relationship).join('; ')}.`,
        });
      }
    }

    return {
      domainsInvolved,
      terminologyBridges: terminologyBridges.slice(0, 8),
      sharedMethodologies: sharedMethodologies.slice(0, 8),
      commonConcepts: commonConcepts.slice(0, 10),
    };
  }
}
