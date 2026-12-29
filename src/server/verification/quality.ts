import type {
  ClaimCategory,
  EpistemicType,
  EvidenceQualityAssessment,
  EvidenceQualityCriterion,
  EvidenceStrengthTier,
  VerificationEvidenceRef,
  VerificationStatus,
} from '../../db/schema.ts';

const METHOD_CUE_RE =
  /\b(method(?:ology|s)?|protocol|architecture|algorithm|model|procedure|randomiz|double[- ]blind|cohort|cross[- ]validation|ablation|hyperparameter|baseline|formulation|in vitro|in vivo|finite element|pinn|solver|loss function)\b/i;

const SAMPLE_DATASET_RE =
  /\b(n\s*=\s*\d+|sample size|patients?|participants?|subjects?|cohort|dataset|corpus|benchmark|training set|test set|validation set|specimens?|teeth|trials?|replicates?|epochs?|mesh|grid points?|collocation)\b/i;

const STAT_SIGNIFICANCE_RE =
  /\b(p\s*[<=>]\s*0?\.\d+|statistically significant|95%\s*ci|confidence interval|t[- ]test|anova|chi[- ]square|mann[- ]whitney|odds ratio|hazard ratio|f[- ]stat|wilcoxon)\b/i;

const STAT_EFFECT_RE =
  /(?:±|\bsd\s*=|\biqr\b|\br2\b|\br\^2\b|\brmse\b|\bmae\b|\bl2\s+error\b|\bauc\b|\bf1\b|\baccuracy\b|\bprecision\b|\brecall\b|\bcohen'?s?\s*d\b|\b\d+(?:\.\d+)?%\b)/i;

const REPRODUCIBILITY_RE =
  /\b(github|open[- ]source|code available|repository|seed|hyperparameter|learning rate|batch size|software|python|pytorch|tensorflow|matlab|spss|protocol|supplement(?:ary)?|appendix|dataset available|publicly available)\b/i;

const LIMITATION_BIAS_RE =
  /\b(limitation|caveat|bias|confound|small sample|generaliz|overfit|missing data|drop[- ]?out|single[- ]center|heterogeneity|constraint|assumption|error bound|sensitivity|future work|further study|preliminary|not statistically)\b/i;

const HYPOTHESIS_CUE_RE =
  /\b(hypothesiz|we hypothesize|suggests? that|may indicate|might|could potentially|potentially|likely to|we expect|proposed mechanism|appears to|it is possible|speculat)\b/i;

const OPINION_CUE_RE =
  /\b(we believe|in our view|in our opinion|arguably|promising|remarkable|groundbreaking|revolutionary|paradigm shift|ideal|best[- ]in[- ]class|clearly superior|should be adopted|we recommend|worth noting)\b/i;

const FUTURE_CUE_RE =
  /\b(future (?:work|research|studies|direction)|further investigation|remains? to be|warrants? further|should explore|next step)\b/i;

/**
 * Classifies the epistemic role of a scientific claim so users can clearly distinguish
 * experimentally demonstrated findings from hypotheses, opinions, and methodological reports.
 */
export function inferEpistemicType(
  claimStatement: string,
  claimCategory: ClaimCategory,
  explicit?: EpistemicType | null
): EpistemicType {
  if (explicit) return explicit;
  if (claimCategory === 'limitation') return 'limitation_report';
  if (claimCategory === 'future_recommendation') return 'future_recommendation';
  if (claimCategory === 'methodology' || claimCategory === 'dataset') {
    return 'methodological_statement';
  }
  if (FUTURE_CUE_RE.test(claimStatement)) return 'future_recommendation';
  if (OPINION_CUE_RE.test(claimStatement)) return 'author_opinion';
  if (HYPOTHESIS_CUE_RE.test(claimStatement)) return 'hypothesis';
  return 'demonstrated_finding';
}

/**
 * Builds a structured, qualitative scientific evidence quality assessment for a claim.
 * Explicitly separates overall evidence strength from statistical significance cues,
 * avoiding misleading arbitrary percentage scores.
 */
export function assessEvidenceQuality(params: {
  claimStatement: string;
  claimCategory: ClaimCategory;
  epistemicType: EpistemicType;
  status: VerificationStatus;
  evidenceRefs: VerificationEvidenceRef[];
  numericMismatches: string[];
  quoteVerifiedCount: number;
  hasConflict: boolean;
  ocrCaution: boolean;
  limitationsText: string;
}): EvidenceQualityAssessment {
  const {
    claimStatement,
    claimCategory,
    epistemicType,
    status,
    evidenceRefs,
    numericMismatches,
    quoteVerifiedCount,
    hasConflict,
    ocrCaution,
    limitationsText,
  } = params;

  const combinedEvidence = evidenceRefs
    .map((r) => `${r.quote} ${r.surroundingContext}`)
    .join('\n');
  const bestRetrieval = evidenceRefs.reduce((max, r) => Math.max(max, r.retrievalScore), 0);

  // 1. Source relevance
  const relevanceRating: EvidenceQualityCriterion['rating'] =
    evidenceRefs.length === 0
      ? 'missing'
      : bestRetrieval >= 0.48
        ? 'met'
        : bestRetrieval >= 0.25
          ? 'partial'
          : 'missing';

  // 2. Verbatim quote traceability
  const quoteRating: EvidenceQualityCriterion['rating'] =
    quoteVerifiedCount > 0 && !ocrCaution
      ? 'met'
      : quoteVerifiedCount > 0 && ocrCaution
        ? 'partial'
        : evidenceRefs.length > 0
          ? 'partial'
          : 'missing';

  // 3. Methodological transparency
  const hasMethodCue =
    METHOD_CUE_RE.test(combinedEvidence) ||
    evidenceRefs.some((r) => /method|experiment|setup|material|design/i.test(r.paperSection));
  const methodRating: EvidenceQualityCriterion['rating'] = hasMethodCue
    ? 'met'
    : evidenceRefs.length > 0
      ? 'partial'
      : 'missing';

  // 4. Sample / dataset info
  const hasSampleCue = SAMPLE_DATASET_RE.test(combinedEvidence);
  const sampleRating: EvidenceQualityCriterion['rating'] =
    claimCategory === 'methodology' && !hasSampleCue
      ? 'partial'
      : hasSampleCue
        ? 'met'
        : 'missing';

  // 5. Statistical reporting (distinct from evidence strength!)
  const hasSigCue = STAT_SIGNIFICANCE_RE.test(combinedEvidence) || STAT_SIGNIFICANCE_RE.test(claimStatement);
  const hasEffectCue = STAT_EFFECT_RE.test(combinedEvidence) || evidenceRefs.some((r) => r.hasStatisticalCue);
  const statsRating: EvidenceQualityCriterion['rating'] =
    hasSigCue && hasEffectCue
      ? 'met'
      : hasSigCue || hasEffectCue
        ? 'partial'
        : claimCategory === 'statistical' || claimCategory === 'metric'
          ? 'missing'
          : 'not_applicable';

  // 6. Reproducibility cues
  const hasReproCue = REPRODUCIBILITY_RE.test(combinedEvidence);
  const reproRating: EvidenceQualityCriterion['rating'] = hasReproCue
    ? 'met'
    : hasMethodCue && hasSampleCue
      ? 'partial'
      : 'missing';

  // 7. Limitations, bias, and consistency
  const hasLimCue = LIMITATION_BIAS_RE.test(combinedEvidence) || limitationsText.trim().length > 20;
  const consistencyRating: EvidenceQualityCriterion['rating'] = hasConflict || status === 'conflicting_evidence'
    ? 'missing'
    : hasLimCue
      ? 'met'
      : 'partial';

  const criteria: EvidenceQualityCriterion[] = [
    {
      id: 'source_relevance',
      label: 'Source Relevance',
      rating: relevanceRating,
      detail:
        evidenceRefs.length === 0
          ? 'No relevant passages retrieved from the indexed document.'
          : `Top retrieved passage aligns at ${bestRetrieval >= 0.48 ? 'high' : bestRetrieval >= 0.25 ? 'moderate' : 'low'} hybrid relevance across ${evidenceRefs.length} passage(s).`,
    },
    {
      id: 'quote_traceability',
      label: 'Quote Traceability',
      rating: quoteRating,
      detail:
        quoteVerifiedCount > 0
          ? `${quoteVerifiedCount} verbatim source quote(s) verified against extracted pages${ocrCaution ? ' (OCR source — verify symbols manually)' : ''}.`
          : evidenceRefs.length > 0
            ? 'Context passages located, but no verbatim quote matched the exact wording.'
            : 'No traceable quote available.',
    },
    {
      id: 'methodological_transparency',
      label: 'Methodological Transparency',
      rating: methodRating,
      detail: hasMethodCue
        ? 'Retrieved context references study design, protocol, model, or experimental procedure.'
        : 'Limited methodological context visible in the retrieved passage window.',
    },
    {
      id: 'sample_dataset_info',
      label: 'Sample / Dataset Context',
      rating: sampleRating,
      detail: hasSampleCue
        ? 'Mentions sample size, cohort, dataset, benchmark, or experimental discretization.'
        : 'Sample size, dataset, or cohort details were not reported inside the retrieved excerpts.',
    },
    {
      id: 'statistical_reporting',
      label: 'Statistical Reporting',
      rating: statsRating,
      detail:
        hasSigCue && hasEffectCue
          ? 'Includes both statistical test/significance indicators and quantitative effect/error metrics.'
          : hasEffectCue
            ? 'Includes quantitative metrics or error values, but no formal hypothesis-test significance cue.'
            : hasSigCue
              ? 'Mentions significance threshold without full effect size or variance in retrieved snippet.'
              : statsRating === 'not_applicable'
                ? 'Qualitative/non-statistical claim; formal p-value testing not strictly required.'
                : 'Quantitative or statistical claim lacks supporting statistical details in retrieved excerpts.',
    },
    {
      id: 'reproducibility_cues',
      label: 'Reproducibility Cues',
      rating: reproRating,
      detail: hasReproCue
        ? 'References code, repository, hyperparameters, software, protocol, or supplementary appendix.'
        : 'No explicit code, seed, or public-data reproducibility reference detected in this excerpt.',
    },
    {
      id: 'limitations_bias_consistency',
      label: 'Limitations & Consistency',
      rating: consistencyRating,
      detail:
        hasConflict || status === 'conflicting_evidence'
          ? 'Conflicting statements or counter-evidence detected; interpret cautiously pending resolution.'
          : hasLimCue
            ? 'Limitations, caveats, or scope boundaries are acknowledged alongside the finding.'
            : 'Potential confounders or scope limits are not explicitly stated in the retrieved snippet.',
    },
  ];

  // Determine qualitative evidence strength tier deterministically (no opaque % score!)
  let strengthTier: EvidenceStrengthTier;
  if (status === 'insufficient_evidence' || evidenceRefs.length === 0) {
    strengthTier = 'insufficient';
  } else if (status === 'conflicting_evidence' || hasConflict || status === 'not_supported') {
    strengthTier = 'limited';
  } else if (epistemicType === 'hypothesis' || epistemicType === 'author_opinion') {
    strengthTier = quoteVerifiedCount > 0 ? 'preliminary' : 'limited';
  } else if (
    status === 'directly_supported' &&
    quoteVerifiedCount > 0 &&
    numericMismatches.length === 0 &&
    hasMethodCue &&
    !ocrCaution
  ) {
    strengthTier = hasSampleCue || hasEffectCue ? 'strong' : 'moderate';
  } else if (status === 'partially_supported' || ocrCaution || numericMismatches.length > 0) {
    strengthTier = quoteVerifiedCount > 0 ? 'moderate' : 'limited';
  } else {
    strengthTier = 'preliminary';
  }

  const tierLabels: Record<EvidenceStrengthTier, string> = {
    strong: 'Strong internal evidence',
    moderate: 'Moderate internal evidence',
    limited: 'Limited evidence',
    preliminary: 'Preliminary / interpretive',
    insufficient: 'Insufficient evidence',
  };

  const statisticalSignificanceNote = hasSigCue
    ? 'Statistical significance cues appear in the source passage. Note: statistical significance (e.g., p-value) does NOT by itself establish strong scientific evidence, practical magnitude, reproducibility, or external validity.'
    : 'No formal statistical significance test was detected in this excerpt. Evidence strength here reflects source traceability, methodological transparency, and consistency—not statistical significance.';

  const crossStudyConsistency: EvidenceQualityAssessment['crossStudyConsistency'] =
    hasConflict || status === 'conflicting_evidence' ? 'conflicting' : 'single_paper';

  const metCount = criteria.filter((c) => c.rating === 'met').length;
  const summary = `${tierLabels[strengthTier]} (${metCount}/${criteria.filter((c) => c.rating !== 'not_applicable').length} applicable quality checks met)${numericMismatches.length > 0 ? `; ${numericMismatches.length} numeric mismatch(es) require manual review` : ''}.`;

  return {
    strengthTier,
    summary,
    statisticalSignificanceDetected: hasSigCue,
    statisticalSignificanceNote,
    criteria,
    crossStudyConsistency,
  };
}

/**
 * Computes a coarse, internal sorting weight (bps) solely to preserve schema compatibility
 * with existing `confidence_bps` integer column. Not displayed as a misleading certainty %.
 */
export function strengthTierToSortWeightBps(tier: EvidenceStrengthTier, quoteVerifiedCount: number): number {
  const base: Record<EvidenceStrengthTier, number> = {
    strong: 8800,
    moderate: 6800,
    preliminary: 5000,
    limited: 3600,
    insufficient: 1800,
  };
  return Math.min(9500, base[tier] + (quoteVerifiedCount > 0 ? 400 : 0));
}
