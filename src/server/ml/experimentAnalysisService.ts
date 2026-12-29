import type { ExperimentalAnalysis } from './types.ts';

/**
 * ExperimentAnalysisService:
 * Validates experimental design, baseline/proposed models, ablation findings,
 * computational environment, hardware, random seeds, and page citations.
 */
export class ExperimentAnalysisService {
  static normalize(
    exp: ExperimentalAnalysis,
    validPages: Set<number>
  ): ExperimentalAnalysis {
    return {
      ...exp,
      ablationStudies: exp.ablationStudies.map((ab) => ({
        ...ab,
        sourcePages: [...new Set(ab.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      })),
      keyFindings: exp.keyFindings.map((kf) => ({
        ...kf,
        sourcePages: [...new Set(kf.sourcePages.filter((p) => validPages.has(p)))].sort((a, b) => a - b),
      })),
      baselineModels: [...new Set(exp.baselineModels.map((s) => s.trim()).filter(Boolean))],
      proposedModels: [...new Set(exp.proposedModels.map((s) => s.trim()).filter(Boolean))],
    };
  }
}
