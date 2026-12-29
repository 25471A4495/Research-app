import type { ExtractedDataset } from './types.ts';

/**
 * DatasetAnalysisService:
 * Validates extracted dataset metadata, filters page references against real pages,
 * and explicitly enumerates missing metadata fields so incomplete reporting is transparent.
 */
export class DatasetAnalysisService {
  static normalize(
    datasets: ExtractedDataset[],
    validPages: Set<number>
  ): ExtractedDataset[] {
    return datasets.map((ds) => {
      const missing: string[] = [...ds.missingMetadataFields];

      if (!ds.source) missing.push('Dataset source/repository');
      if (!ds.size) missing.push('Dataset size / sample count');
      if (!ds.numFeatures) missing.push('Number of features');
      if (!ds.numClasses) missing.push('Number of classes/targets');
      if (!ds.splits.train && !ds.splits.test && !ds.splits.strategy) {
        missing.push('Train/validation/test split');
      }
      if (ds.preprocessing.length === 0) missing.push('Preprocessing steps');
      if (!ds.missingValueHandling) missing.push('Missing-value handling');
      if (!ds.classImbalanceHandling) missing.push('Class imbalance handling');

      return {
        ...ds,
        missingMetadataFields: [...new Set(missing)],
        sourcePages: [...new Set(ds.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      };
    });
  }
}
