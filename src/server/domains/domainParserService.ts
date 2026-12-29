import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import { ScientificTerminologyService } from './scientificTerminologyService.ts';
import type { DisciplineId, ParsedDomainArtifacts } from './types.ts';

/**
 * DomainParserService:
 * Performs domain-aware structural extraction over uploaded PDF pages:
 * - terminology & ontology matches
 * - abbreviations
 * - scientific notation & chemical/statistical expressions
 * - equations, tables, figures
 * - experimental procedures
 * - section structures
 * Preserves original content references & real page numbers.
 */
export class DomainParserService {
  static parse(params: {
    documentId: number;
    domainId: DisciplineId;
    pages: Array<{ pageNumber: number; textContent: string }>;
    sections?: Array<{ sectionName: string; canonicalType: string; startPage: number; endPage: number }>;
  }): ParsedDomainArtifacts {
    const { documentId, domainId, pages, sections = [] } = params;

    const terminology = ScientificTerminologyService.extractTerminologyWithOntology(pages, domainId);
    const abbreviations = ScientificTerminologyService.extractAbbreviations(pages);

    const notationSet = new Set<string>();
    const equations: Array<{ snippet: string; pageNumber: number }> = [];
    const tablesDetected: Array<{ label: string; pageNumber: number }> = [];
    const figuresDetected: Array<{ label: string; pageNumber: number }> = [];
    const proceduresDetected: Array<{ snippet: string; pageNumber: number }> = [];

    const seenTables = new Set<string>();
    const seenFigures = new Set<string>();

    const notationRe = /\b(?:p\s*[<≤=]\s*0?\.\d+|IC50|EC50|Cmax|AUC|R²|R\^2|μM|nM|mg\/kg|mL\/min|°C|±\s*\d+(?:\.\d+)?|χ²|α\s*=\s*0?\.\d+|H2O|CO2|O\([^)]+\))\b/g;
    const eqRe = /(?:^|\n)\s*([A-Za-z][A-Za-z0-9_()\[\]\s]{0,30}=\s*[^.\n]{4,80}(?:\(\d+\))?)/gm;
    const tableRe = /\b(Table\s+\d+(?:[.:]\s*[^\n]{0,70})?)/gi;
    const figureRe = /\b((?:Figure|Fig\.?)\s+\d+(?:[.:]\s*[^\n]{0,70})?)/gi;
    const procRe = /([^\n.]*\b(?:prepared|incubated|synthesized|measured|administered|calibrated|sampled|surveyed|interviewed|simulated|trained|dissolved|centrifuged)\b[^\n.]{15,160}\.)/gi;

    for (const p of pages) {
      const text = p.textContent;

      const notMatches = text.match(notationRe) ?? [];
      for (const n of notMatches) {
        notationSet.add(n.trim());
        if (notationSet.size >= 30) break;
      }

      if (equations.length < 15) {
        let m: RegExpExecArray | null;
        eqRe.lastIndex = 0;
        while ((m = eqRe.exec(text)) !== null && equations.length < 15) {
          const snippet = m[1].trim().replace(/\s+/g, ' ');
          if (/[+\-*/^∑∫√≤≥]/.test(snippet) && snippet.length >= 8) {
            equations.push({ snippet: snippet.slice(0, 120), pageNumber: p.pageNumber });
          }
        }
      }

      if (tablesDetected.length < 20) {
        let m: RegExpExecArray | null;
        tableRe.lastIndex = 0;
        while ((m = tableRe.exec(text)) !== null && tablesDetected.length < 20) {
          const label = m[1].trim().replace(/\s+/g, ' ');
          const key = label.slice(0, 10).toLowerCase();
          if (!seenTables.has(key)) {
            seenTables.add(key);
            tablesDetected.push({ label: label.slice(0, 90), pageNumber: p.pageNumber });
          }
        }
      }

      if (figuresDetected.length < 20) {
        let m: RegExpExecArray | null;
        figureRe.lastIndex = 0;
        while ((m = figureRe.exec(text)) !== null && figuresDetected.length < 20) {
          const label = m[1].trim().replace(/\s+/g, ' ');
          const key = label.slice(0, 10).toLowerCase();
          if (!seenFigures.has(key)) {
            seenFigures.add(key);
            figuresDetected.push({ label: label.slice(0, 90), pageNumber: p.pageNumber });
          }
        }
      }

      if (proceduresDetected.length < 12) {
        let m: RegExpExecArray | null;
        procRe.lastIndex = 0;
        while ((m = procRe.exec(text)) !== null && proceduresDetected.length < 12) {
          proceduresDetected.push({
            snippet: m[1].trim().replace(/\s+/g, ' ').slice(0, 200),
            pageNumber: p.pageNumber,
          });
        }
      }
    }

    const fullText = pages.map((p) => p.textContent).join('\n');
    const ontologyMatches = OntologyIntegrationService.matchText(fullText).map((entry) => ({
      term: entry.term,
      standardName: entry.standardName,
      synonyms: entry.synonyms,
      relatedConcepts: entry.relatedConcepts,
      crossDomainLinks: entry.crossDomainLinks,
    }));

    return {
      documentId,
      domainId,
      terminology,
      abbreviations,
      scientificNotation: [...notationSet],
      equations,
      tablesDetected,
      figuresDetected,
      proceduresDetected,
      sectionStructure: sections.map((s) => ({
        sectionName: s.sectionName,
        canonicalType: s.canonicalType,
        pageRange: s.startPage === s.endPage ? `p.${s.startPage}` : `p.${s.startPage}-${s.endPage}`,
      })),
      ontologyMatches,
      parsedAt: new Date().toISOString(),
    };
  }
}
