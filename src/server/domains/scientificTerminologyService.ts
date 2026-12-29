import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import type { DisciplineId } from './types.ts';

/**
 * ScientificTerminologyService:
 * Extracts inline abbreviation definitions and verified ontology-aligned terms
 * across all scientific disciplines while preserving exact page references.
 */
export class ScientificTerminologyService {
  static extractAbbreviations(
    pages: Array<{ pageNumber: number; textContent: string }>
  ): Array<{ abbr: string; expansion: string; pageNumber: number }> {
    const found = new Map<string, { abbr: string; expansion: string; pageNumber: number }>();
    // Matches patterns like "randomized controlled trial (RCT)" or "convolutional neural network (CNN)"
    const re = /\b([A-Za-z][A-Za-z\s\-]{4,60}?)\s*\(([A-Z][A-Za-z0-9\-/]{1,10})\)/g;

    for (const p of pages) {
      let match: RegExpExecArray | null;
      re.lastIndex = 0;
      while ((match = re.exec(p.textContent)) !== null) {
        const expansion = match[1].trim().replace(/\s+/g, ' ');
        const abbr = match[2].trim();
        if (found.has(abbr)) continue;
        // Skip trivial words/years
        if (/^(19|20)\d{2}$/.test(abbr)) continue;
        if (expansion.split(' ').length < 2) continue;
        found.set(abbr, { abbr, expansion, pageNumber: p.pageNumber });
        if (found.size >= 40) return [...found.values()];
      }
    }
    return [...found.values()];
  }

  static extractTerminologyWithOntology(
    pages: Array<{ pageNumber: number; textContent: string }>,
    _domainId?: DisciplineId
  ): Array<{ term: string; occurrences: number; pageNumbers: number[]; ontologyStandard?: string }> {
    const combined = pages.map((p) => p.textContent).join('\n');
    const matchedEntries = OntologyIntegrationService.matchText(combined);
    const out: Array<{ term: string; occurrences: number; pageNumbers: number[]; ontologyStandard?: string }> = [];

    for (const entry of matchedEntries) {
      const termsToCount = [entry.term, ...entry.synonyms];
      const pageNums = new Set<number>();
      let occurrences = 0;

      for (const p of pages) {
        const lower = p.textContent.toLowerCase();
        for (const t of termsToCount) {
          if (t.length < 3) continue;
          const idx = lower.indexOf(t);
          if (idx !== -1) {
            pageNums.add(p.pageNumber);
            const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const m = lower.match(new RegExp(escaped, 'g'));
            occurrences += m ? m.length : 1;
          }
        }
      }

      if (occurrences > 0) {
        out.push({
          term: entry.term,
          occurrences,
          pageNumbers: [...pageNums].sort((a, b) => a - b),
          ontologyStandard: entry.standardName,
        });
      }
    }

    return out.sort((a, b) => b.occurrences - a.occurrences);
  }
}
