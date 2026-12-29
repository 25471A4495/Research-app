import type {
  ComparisonFairnessIssue,
  MetricFamily,
  MlIntelligenceProfile,
  ModelComparisonResult,
  ModelComparisonRow,
  NormalizedMetric,
} from './types.ts';

const ALL_FAMILIES: MetricFamily[] = [
  'classification',
  'regression',
  'clustering',
  'nlp',
  'segmentation_vision',
  'other',
];

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * ModelComparisonService:
 * Builds structured cross-paper ML/DL comparisons and explicitly evaluates
 * methodological fairness & metric compatibility before comparing numbers.
 */
export class ModelComparisonService {
  static compare(
    profiles: MlIntelligenceProfile[],
    titleOverride?: string
  ): ModelComparisonResult {
    const fairnessIssues: ComparisonFairnessIssue[] = [];

    const rows: ModelComparisonRow[] = profiles.map((p) => {
      const metricsByFamily: Record<MetricFamily, NormalizedMetric[]> = {
        classification: [],
        regression: [],
        clustering: [],
        nlp: [],
        segmentation_vision: [],
        other: [],
      };
      for (const m of p.metrics) {
        metricsByFamily[m.family].push(m);
      }

      const keyHyperparameters: Record<string, string> = {};
      for (const hp of p.hyperparameters) {
        if (hp.origin === 'reported' && hp.value) {
          keyHyperparameters[hp.parameterLabel] = hp.value;
        }
      }

      return {
        documentId: p.documentId,
        documentTitle: p.documentTitle,
        publicationYear: p.publicationYear,
        architectures: p.architectures.map((a) => a.architectureName),
        algorithms: p.algorithms.map((a) => a.algorithmName),
        datasets: p.datasets.map((d) => d.name),
        preprocessing: [...new Set(p.datasets.flatMap((d) => d.preprocessing))],
        keyHyperparameters,
        metricsByFamily,
        hardware: p.experiments.hardwareInfo ?? 'Not reported',
        limitations: [...new Set(p.datasets.flatMap((d) => d.limitations))].slice(0, 4),
        reproducibility: p.reproducibility.classification,
      };
    });

    // 1. Dataset overlap / mismatch check
    const datasetSets = profiles.map((p) => new Set(p.datasets.map((d) => normalizeText(d.name)).filter(Boolean)));
    const allHaveDatasets = datasetSets.every((s) => s.size > 0);
    let sharedDatasets = 0;
    if (datasetSets.length >= 2) {
      for (const name of datasetSets[0]) {
        if (datasetSets.slice(1).every((s) => s.has(name))) sharedDatasets += 1;
      }
    }
    if (!allHaveDatasets) {
      fairnessIssues.push({
        severity: 'medium',
        category: 'missing_details',
        description: 'One or more papers do not report dataset names, preventing verified dataset alignment.',
      });
    } else if (sharedDatasets === 0) {
      fairnessIssues.push({
        severity: 'high',
        category: 'dataset_mismatch',
        description: 'Papers evaluate on different datasets; raw metric scores cannot be directly ranked against each other.',
      });
    }

    // 2. Split / validation strategy check
    const strategies = profiles.map((p) => normalizeText(p.experiments.validationStrategy));
    const distinctStrategies = new Set(strategies.filter((s) => s && s !== 'not reported'));
    if (distinctStrategies.size > 1) {
      fairnessIssues.push({
        severity: 'medium',
        category: 'split_mismatch',
        description: `Different validation strategies reported (${[...distinctStrategies].join(' vs ')}).`,
      });
    }

    // 3. Metric compatibility check (never compare incompatible families!)
    const activeFamiliesPerPaper = profiles.map(
      (p) => new Set(p.metrics.filter((m) => m.origin !== 'unavailable').map((m) => m.family))
    );
    const allActiveFamilies = ALL_FAMILIES.filter((f) => activeFamiliesPerPaper.some((s) => s.has(f)));
    const sharedFamilies = ALL_FAMILIES.filter((f) => activeFamiliesPerPaper.every((s) => s.has(f)));
    const incompatibleMetricFamilies = allActiveFamilies.filter((f) => !sharedFamilies.includes(f));

    if (sharedFamilies.length === 0 && allActiveFamilies.length > 0) {
      fairnessIssues.push({
        severity: 'high',
        category: 'metric_incompatibility',
        description: `Papers report incompatible metric families (${allActiveFamilies.join(', ')}). Direct numeric comparison is invalid.`,
      });
    } else if (incompatibleMetricFamilies.length > 0) {
      fairnessIssues.push({
        severity: 'info',
        category: 'metric_incompatibility',
        description: `Some metric families appear in only a subset of papers (${incompatibleMetricFamilies.join(', ')}) and are kept separated.`,
      });
    }

    // Compute exact metric keys present in ALL compared papers within shared families
    const keySets = profiles.map(
      (p) =>
        new Set(
          p.metrics
            .filter((m) => m.origin !== 'unavailable' && m.numericValue != null && sharedFamilies.includes(m.family))
            .map((m) => m.metricKey)
        )
    );
    const comparableMetricKeys =
      keySets.length > 0
        ? [...keySets[0]].filter((k) => keySets.slice(1).every((s) => s.has(k)))
        : [];

    const hasHigh = fairnessIssues.some((i) => i.severity === 'high');
    const hasMed = fairnessIssues.some((i) => i.severity === 'medium');
    const fairnessStatus: ModelComparisonResult['fairnessStatus'] = hasHigh
      ? 'incompatible'
      : hasMed
        ? 'partial'
        : 'fair';

    const fairnessSummary =
      fairnessStatus === 'incompatible'
        ? 'Not directly comparable: major dataset or metric-family mismatches prevent fair head-to-head ranking.'
        : fairnessStatus === 'partial'
          ? 'Partially comparable: compare cautiously while accounting for validation split or reporting differences.'
          : 'Methodologically compatible: shared dataset and metric family detected (always verify exact preprocessing & splits).';

    return {
      title:
        titleOverride?.trim() ||
        `ML Comparison (${profiles.length} papers): ${profiles.map((p) => p.documentTitle.slice(0, 22)).join(' vs ')}`,
      documentIds: profiles.map((p) => p.documentId),
      fairnessStatus,
      fairnessSummary,
      fairnessIssues,
      comparableMetricKeys,
      incompatibleMetricFamilies,
      rows,
      createdAt: new Date().toISOString(),
    };
  }
}
