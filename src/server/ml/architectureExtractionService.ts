import { DL_ARCHITECTURE_CATALOG } from './catalog.ts';
import type { DlArchitectureId, ExtractedArchitecture } from './types.ts';

/**
 * ArchitectureExtractionService:
 * Provides deterministic page-indexed detection of all 14 Deep Learning architectures
 * plus normalization/validation of LLM-extracted architecture specifications.
 * Never invents missing dimensions, layers, or training details.
 */
export class ArchitectureExtractionService {
  static detectCandidatesFromPages(
    pages: Array<{ pageNumber: number; textContent: string }>
  ): Array<{ id: DlArchitectureId; name: string; pages: number[]; snippet: string }> {
    const hits = new Map<DlArchitectureId, { name: string; pages: Set<number>; snippet: string }>();

    for (const page of pages) {
      for (const item of DL_ARCHITECTURE_CATALOG) {
        const match = page.textContent.match(item.keywords);
        if (!match) continue;
        const existing = hits.get(item.id);
        if (existing) {
          existing.pages.add(page.pageNumber);
        } else {
          const idx = match.index ?? 0;
          const snippet = page.textContent
            .slice(Math.max(0, idx - 80), Math.min(page.textContent.length, idx + 220))
            .replace(/\s+/g, ' ')
            .trim();
          hits.set(item.id, {
            name: item.name,
            pages: new Set([page.pageNumber]),
            snippet,
          });
        }
      }
    }

    return [...hits.entries()].map(([id, info]) => ({
      id,
      name: info.name,
      pages: [...info.pages].sort((a, b) => a - b),
      snippet: info.snippet,
    }));
  }

  static normalize(
    items: ExtractedArchitecture[],
    validPages: Set<number>
  ): ExtractedArchitecture[] {
    const seen = new Set<string>();
    const out: ExtractedArchitecture[] = [];

    for (const item of items) {
      const key = `${item.architectureId}:${item.architectureName.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const missingDetails = [...item.missingDetails];
      if (!item.inputDimensions) missingDetails.push('Input dimensions not reported');
      if (!item.outputDimensions) missingDetails.push('Output dimensions not reported');
      if (!item.layerInformation) missingDetails.push('Detailed layer configuration not reported');

      out.push({
        ...item,
        sourcePages: [...new Set(item.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
        missingDetails: [...new Set(missingDetails)],
      });
    }

    return out;
  }
}
