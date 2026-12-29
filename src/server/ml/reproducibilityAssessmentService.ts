import type {
  ExperimentalAnalysis,
  ExtractedArchitecture,
  ExtractedDataset,
  ExtractedHyperparameter,
  ReproducibilityAssessment,
  ReproducibilityClass,
  ReproducibilityCriterion,
} from './types.ts';

/**
 * ReproducibilityAssessmentService:
 * Evidence-based 4-tier reproducibility evaluation across 8 scientific criteria.
 * Never rewards vague mentions; distinguishes Sufficiently, Partially,
 * Insufficiently Documented, and Not Reported strictly from extracted evidence.
 */
export class ReproducibilityAssessmentService {
  static assess(params: {
    architectures: ExtractedArchitecture[];
    datasets: ExtractedDataset[];
    hyperparameters: ExtractedHyperparameter[];
    experiments: ExperimentalAnalysis;
    rawPageText?: string;
  }): ReproducibilityAssessment {
    const { architectures, datasets, hyperparameters, experiments, rawPageText = '' } = params;

    // 1. Dataset availability
    const hasPublicDataset = datasets.some((d) => d.availabilityStatus === 'public' || Boolean(d.source));
    const hasAnyDataset = datasets.length > 0;
    const dsStatus: ReproducibilityClass = hasPublicDataset
      ? 'sufficiently_documented'
      : hasAnyDataset
        ? 'partially_documented'
        : 'not_reported';

    // 2. Source code availability
    const hasCodeUrl = Boolean(
      experiments.codeRepository ||
        /(https?:\/\/(?:github\.com|gitlab\.com|huggingface\.co|zenodo\.org)\/[^\s)]+)/i.test(rawPageText)
    );
    const mentionsCode = /\b(code|repository|open[- ]source|implementation|github)\b/i.test(rawPageText);
    const codeStatus: ReproducibilityClass = hasCodeUrl
      ? 'sufficiently_documented'
      : mentionsCode
        ? 'partially_documented'
        : 'not_reported';

    // 3. Architecture details
    const archDetailed = architectures.some(
      (a) => Boolean(a.layerInformation) && (Boolean(a.inputDimensions) || a.coreComponents.length >= 2)
    );
    const archStatus: ReproducibilityClass = archDetailed
      ? 'sufficiently_documented'
      : architectures.length > 0
        ? 'partially_documented'
        : 'not_reported';

    // 4. Hyperparameters
    const reportedHpCount = hyperparameters.filter((h) => h.origin === 'reported' && h.value).length;
    const hpStatus: ReproducibilityClass =
      reportedHpCount >= 5
        ? 'sufficiently_documented'
        : reportedHpCount >= 2
          ? 'partially_documented'
          : reportedHpCount === 1
            ? 'insufficiently_documented'
            : 'not_reported';

    // 5. Training procedure
    const hasTrainingDetail = architectures.some(
      (a) => a.trainingMethodology && a.trainingMethodology !== 'Not reported' && a.trainingMethodology.length > 25
    );
    const trainStatus: ReproducibilityClass = hasTrainingDetail
      ? 'sufficiently_documented'
      : experiments.experimentalDesign !== 'Not reported'
        ? 'partially_documented'
        : 'not_reported';

    // 6. Evaluation protocol
    const hasSplit = datasets.some((d) => Boolean(d.splits.train || d.splits.test || d.splits.strategy));
    const hasVal = experiments.validationStrategy !== 'Not reported' || hasSplit;
    const evalStatus: ReproducibilityClass =
      hasVal && experiments.evaluationMethodology !== 'Not reported'
        ? 'sufficiently_documented'
        : hasVal || experiments.evaluationMethodology !== 'Not reported'
          ? 'partially_documented'
          : 'not_reported';

    // 7. Random seed
    const hasSeed = Boolean(
      experiments.randomSeedInfo || /\b(random seed|seed\s*=\s*\d+|set\.seed|manual_seed|deterministic)\b/i.test(rawPageText)
    );
    const seedStatus: ReproducibilityClass = hasSeed ? 'sufficiently_documented' : 'not_reported';

    // 8. Software & hardware
    const hasEnv = Boolean(experiments.computationalEnvironment);
    const hasHw = Boolean(experiments.hardwareInfo);
    const envStatus: ReproducibilityClass =
      hasEnv && hasHw
        ? 'sufficiently_documented'
        : hasEnv || hasHw
          ? 'partially_documented'
          : 'not_reported';

    const criteria: ReproducibilityCriterion[] = [
      {
        id: 'dataset_availability',
        label: 'Dataset Availability',
        status: dsStatus,
        evidence: hasPublicDataset
          ? `Identified ${datasets.length} dataset(s) with source/availability metadata.`
          : hasAnyDataset
            ? `Dataset named (${datasets[0]?.name}), but public repository or download source is missing.`
            : 'No dataset availability details reported.',
        sourcePages: [...new Set(datasets.flatMap((d) => d.sourcePages))],
      },
      {
        id: 'source_code_availability',
        label: 'Source Code Availability',
        status: codeStatus,
        evidence: hasCodeUrl
          ? `Repository or artifact reference detected: ${experiments.codeRepository ?? 'URL cited in paper'}.`
          : mentionsCode
            ? 'Paper mentions code/implementation, but no verifiable repository URL was extracted.'
            : 'No source code repository or availability statement detected.',
        sourcePages: [],
      },
      {
        id: 'architecture_details',
        label: 'Model Architecture Details',
        status: archStatus,
        evidence: archDetailed
          ? `Extracted ${architectures.length} architecture(s) including layer/component specifications.`
          : architectures.length > 0
            ? 'Architecture identified, but exact layer sizes or input/output dimensions are incomplete.'
            : 'No deep learning architecture specifications reported.',
        sourcePages: [...new Set(architectures.flatMap((a) => a.sourcePages))],
      },
      {
        id: 'hyperparameters',
        label: 'Hyperparameters',
        status: hpStatus,
        evidence:
          reportedHpCount > 0
            ? `${reportedHpCount} explicitly reported hyperparameter(s) extracted.`
            : 'No concrete hyperparameter values were reported in the paper.',
        sourcePages: [...new Set(hyperparameters.filter((h) => h.origin === 'reported').flatMap((h) => h.sourcePages))],
      },
      {
        id: 'training_procedure',
        label: 'Training Procedure',
        status: trainStatus,
        evidence: hasTrainingDetail
          ? 'Training methodology documented alongside model configuration.'
          : 'Limited or high-level training procedure description only.',
        sourcePages: [...new Set(architectures.flatMap((a) => a.sourcePages))],
      },
      {
        id: 'evaluation_protocol',
        label: 'Evaluation Protocol',
        status: evalStatus,
        evidence:
          evalStatus === 'sufficiently_documented'
            ? `Validation/split strategy and evaluation methodology documented (${experiments.validationStrategy}).`
            : evalStatus === 'partially_documented'
              ? 'Partial evaluation or split details present; verify full protocol against original PDF.'
              : 'Evaluation protocol and data split details not reported.',
        sourcePages: [...new Set(experiments.keyFindings.flatMap((k) => k.sourcePages))],
      },
      {
        id: 'random_seed',
        label: 'Random Seed / Determinism',
        status: seedStatus,
        evidence: hasSeed
          ? `Random seed or determinism note reported: ${experiments.randomSeedInfo ?? 'present in source text'}.`
          : 'No random seed or deterministic initialization information reported.',
        sourcePages: [],
      },
      {
        id: 'software_hardware',
        label: 'Software & Hardware Environment',
        status: envStatus,
        evidence:
          hasEnv && hasHw
            ? `Environment: ${experiments.computationalEnvironment}; Hardware: ${experiments.hardwareInfo}.`
            : hasEnv || hasHw
              ? `${experiments.computationalEnvironment ?? experiments.hardwareInfo}`
              : 'No software stack, framework version, or GPU/CPU hardware details reported.',
        sourcePages: [],
      },
    ];

    const scoreMap: Record<ReproducibilityClass, number> = {
      sufficiently_documented: 3,
      partially_documented: 1.5,
      insufficiently_documented: 0.5,
      not_reported: 0,
    };

    const totalScore = criteria.reduce((sum, c) => sum + scoreMap[c.status], 0);
    const maxScore = criteria.length * 3;
    const ratio = totalScore / maxScore;
    const documentedCount = criteria.filter((c) => c.status === 'sufficiently_documented').length;
    const missingItems = criteria
      .filter((c) => c.status === 'not_reported' || c.status === 'insufficiently_documented')
      .map((c) => `${c.label}: ${c.evidence}`);

    let classification: ReproducibilityClass;
    if (totalScore === 0) {
      classification = 'not_reported';
    } else if (ratio >= 0.72 && documentedCount >= 5) {
      classification = 'sufficiently_documented';
    } else if (ratio >= 0.4) {
      classification = 'partially_documented';
    } else {
      classification = 'insufficiently_documented';
    }

    const labels: Record<ReproducibilityClass, string> = {
      sufficiently_documented: 'Sufficiently Documented',
      partially_documented: 'Partially Documented',
      insufficiently_documented: 'Insufficiently Documented',
      not_reported: 'Not Reported',
    };

    return {
      classification,
      summary: `${labels[classification]} — ${documentedCount}/${criteria.length} reproducibility criteria sufficiently documented based strictly on extracted paper evidence.`,
      criteria,
      missingItems,
      documentedCount,
      totalCriteria: criteria.length,
    };
  }
}
