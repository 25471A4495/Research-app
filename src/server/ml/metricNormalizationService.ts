import { METRIC_CATALOG } from './catalog.ts';
import type { MetricFamily, NormalizedMetric } from './types.ts';

/**
 * MetricNormalizationService:
 * Normalizes extracted performance metrics across classification, regression,
 * clustering, NLP, and vision/segmentation families.
 * Never fabricates missing metrics, distinguishes reported vs calculated vs unavailable,
 * and prevents direct comparison of incompatible metric families.
 */
export class MetricNormalizationService {
  static parseNumericValue(raw: string | null | undefined): {
    value: number | null;
    unit: NormalizedMetric['unit'];
  } {
    if (!raw) return { value: null, unit: 'none' };
    const cleaned = raw.trim().replace(/,/g, '');
    const pctMatch = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
    if (pctMatch) {
      return { value: Number(pctMatch[1]), unit: 'percent' };
    }
    const sciMatch = cleaned.match(/^(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)/i);
    if (sciMatch) {
      const n = Number(sciMatch[1]);
      if (!Number.isFinite(n)) return { value: null, unit: 'none' };
      const unit: NormalizedMetric['unit'] =
        n >= 0 && n <= 1 && !cleaned.includes('e') && cleaned.includes('.') ? 'ratio_0_1' : 'raw';
      return { value: n, unit };
    }
    return { value: null, unit: 'none' };
  }

  static canonicalizeKeyAndFamily(metricName: string, fallbackFamily: MetricFamily): {
    key: string;
    label: string;
    family: MetricFamily;
    higherIsBetter: boolean | null;
  } {
    for (const item of METRIC_CATALOG) {
      if (item.aliases.test(metricName)) {
        return {
          key: item.key,
          label: item.label,
          family: item.family,
          higherIsBetter: item.higherIsBetter,
        };
      }
    }
    return {
      key: metricName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom_metric',
      label: metricName.trim(),
      family: fallbackFamily,
      higherIsBetter: null,
    };
  }

  static normalize(
    metrics: NormalizedMetric[],
    validPages: Set<number>
  ): NormalizedMetric[] {
    return metrics.map((m) => {
      const canon = this.canonicalizeKeyAndFamily(m.metricLabel || m.metricKey, m.family);
      const parsed = this.parseNumericValue(m.rawValue);
      const numericValue =
        m.numericValue != null && Number.isFinite(m.numericValue)
          ? m.numericValue
          : parsed.value;
      const unit = numericValue == null ? 'none' : m.unit !== 'none' ? m.unit : parsed.unit;

      return {
        ...m,
        metricKey: canon.key,
        metricLabel: canon.label,
        family: canon.family,
        higherIsBetter: canon.higherIsBetter,
        numericValue,
        unit,
        origin: numericValue == null ? 'unavailable' : m.origin,
        sourcePages: [...new Set(m.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      };
    });
  }

  /**
   * Checks whether two metrics are directly comparable (same key & compatible family).
   */
  static areComparable(a: NormalizedMetric, b: NormalizedMetric): boolean {
    if (a.origin === 'unavailable' || b.origin === 'unavailable') return false;
    if (a.numericValue == null || b.numericValue == null) return false;
    return a.family === b.family && a.metricKey === b.metricKey;
  }

  /**
   * Converts accuracy/F1/etc. into comparable percentage scale ONLY when same metric & family.
   */
  static toComparableDisplayValue(m: NormalizedMetric): number | null {
    if (m.numericValue == null || m.origin === 'unavailable') return null;
    if (m.family === 'classification' || m.family === 'segmentation_vision') {
      if (m.unit === 'ratio_0_1' && m.numericValue <= 1) {
        return Math.round(m.numericValue * 10000) / 100;
      }
    }
    return Math.round(m.numericValue * 10000) / 10000;
  }
}
