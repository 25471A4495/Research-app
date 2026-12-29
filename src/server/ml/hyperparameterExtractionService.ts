import { STANDARD_HYPERPARAMETER_KEYS } from './catalog.ts';
import type { ExtractedHyperparameter } from './types.ts';

/**
 * HyperparameterExtractionService:
 * Ensures all 10 standard hyperparameter dimensions are accounted for explicitly,
 * distinguishing reported values from inferred or unavailable values.
 * Never fabricates missing hyperparameters.
 */
export class HyperparameterExtractionService {
  static normalize(
    items: ExtractedHyperparameter[],
    validPages: Set<number>,
    includeStandardPlaceholders = true
  ): ExtractedHyperparameter[] {
    const out: ExtractedHyperparameter[] = [];
    const seenKeys = new Set<string>();

    for (const item of items) {
      const cleanedVal = item.value?.trim() || null;
      const origin = cleanedVal
        ? item.origin === 'unavailable'
          ? 'reported'
          : item.origin
        : 'unavailable';

      const normKey = item.parameterKey.toLowerCase().replace(/\s+/g, '_');
      seenKeys.add(normKey);

      out.push({
        ...item,
        parameterKey: normKey,
        value: cleanedVal,
        origin,
        sourcePages: [...new Set(item.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      });
    }

    if (includeStandardPlaceholders) {
      for (const std of STANDARD_HYPERPARAMETER_KEYS) {
        if (!seenKeys.has(std.key)) {
          out.push({
            modelName: 'Primary Model',
            parameterKey: std.key,
            parameterLabel: std.label,
            value: null,
            origin: 'unavailable',
            notes: 'Not explicitly reported in the retrieved paper sections.',
            sourcePages: [],
          });
        }
      }
    }

    return out;
  }

  static extractRegexHints(
    pages: Array<{ pageNumber: number; textContent: string }>
  ): Array<{ key: string; label: string; value: string; pageNumber: number }> {
    const hints: Array<{ key: string; label: string; value: string; pageNumber: number }> = [];
    const patterns: Array<{ key: string; label: string; re: RegExp }> = [
      { key: 'learning_rate', label: 'Learning Rate', re: /learning rate\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?(?:e[-−]?\d+)?|\d+\s*[×x]\s*10[-−]?\d+)/i },
      { key: 'batch_size', label: 'Batch Size', re: /batch size\s*(?:of|=|:|is)?\s*(\d{1,5})/i },
      { key: 'epochs', label: 'Epochs', re: /(?:for|trained for|epochs?\s*(?:=|of|:)?)\s*(\d{1,5})\s*epochs?\b/i },
      { key: 'optimizer', label: 'Optimizer', re: /\b(AdamW|Adam|SGD|RMSprop|Adagrad|L-?BFGS|AdaFactor)\b/i },
      { key: 'dropout', label: 'Dropout', re: /dropout(?:\s+rate)?\s*(?:of|=|:|is)?\s*(0?\.\d+|\d+%)/i },
    ];

    const seen = new Set<string>();
    for (const p of pages) {
      for (const pat of patterns) {
        if (seen.has(pat.key)) continue;
        const m = p.textContent.match(pat.re);
        if (m?.[1]) {
          seen.add(pat.key);
          hints.push({ key: pat.key, label: pat.label, value: m[1].trim(), pageNumber: p.pageNumber });
        }
      }
    }
    return hints;
  }
}
