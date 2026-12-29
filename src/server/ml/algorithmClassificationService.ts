import { ML_ALGORITHM_CATALOG } from './catalog.ts';
import type { ExtractedAlgorithm, MlAlgorithmId } from './types.ts';

/**
 * AlgorithmClassificationService:
 * Detects and validates all 17 classical & ensemble ML algorithms with explicit
 * distinction between author-reported selection rationale and insufficient evidence.
 */
export class AlgorithmClassificationService {
  static detectCandidatesFromPages(
    pages: Array<{ pageNumber: number; textContent: string }>
  ): Array<{ id: MlAlgorithmId; name: string; pages: number[]; snippet: string }> {
    const hits = new Map<MlAlgorithmId, { name: string; pages: Set<number>; snippet: string }>();

    for (const page of pages) {
      for (const item of ML_ALGORITHM_CATALOG) {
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
    items: ExtractedAlgorithm[],
    validPages: Set<number>
  ): ExtractedAlgorithm[] {
    const seen = new Set<MlAlgorithmId>();
    const out: ExtractedAlgorithm[] = [];

    for (const item of items) {
      if (seen.has(item.algorithmId)) continue;
      seen.add(item.algorithmId);

      const hasRationale = Boolean(item.selectionRationale && item.selectionRationale.trim().length >= 12);
      out.push({
        ...item,
        selectionRationale: hasRationale ? item.selectionRationale!.trim() : null,
        rationaleStatus: hasRationale ? 'reported' : 'insufficient_evidence',
        sourcePages: [...new Set(item.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      });
    }

    return out;
  }
}
