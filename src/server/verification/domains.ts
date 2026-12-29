import type { VerificationDomain } from '../../db/schema.ts';

export interface DomainProfile {
  id: VerificationDomain;
  label: string;
  description: string;
  keywords: string[];
  verificationCriteria: string[];
  claimFocus: string[];
}

export const DOMAIN_PROFILES: Record<VerificationDomain, DomainProfile> = {
  engineering: {
    id: 'engineering',
    label: 'Engineering',
    description: 'Mechanical, electrical, civil, aerospace, and systems engineering research.',
    keywords: [
      'stress', 'strain', 'finite element', 'fem', 'cfd', 'torque', 'voltage', 'circuit',
      'bandwidth', 'antenna', 'thermal', 'load', 'turbine', 'material', 'fatigue',
      'tolerance', 'prototype', 'actuator', 'sensor', 'control system', 'pid', 'efficiency',
      'power consumption', 'structural', 'fabrication', 'ieee', 'tensile', 'corrosion',
      'signal-to-noise', 'snr', 'reliability', 'failure mode',
    ],
    verificationCriteria: [
      'Verify exact operating conditions, loads, voltages, temperatures, or tolerances alongside reported performance metrics.',
      'Check SI units, error bounds, and whether measurements come from simulation (e.g., FEA/CFD) versus physical bench/field tests.',
      'Confirm referenced standards (e.g., ISO, ASTM, IEEE) and baseline design comparisons match the source tables.',
      'Flag any extrapolation from prototype or simulated conditions to full-scale deployment.',
    ],
    claimFocus: ['performance metrics', 'tolerances', 'test conditions', 'simulation vs experiment', 'design limits'],
  },
  computer_science: {
    id: 'computer_science',
    label: 'Computer Science',
    description: 'AI, ML, algorithms, systems, security, HCI, and software engineering.',
    keywords: [
      'algorithm', 'neural network', 'transformer', 'llm', 'machine learning', 'deep learning',
      'dataset', 'benchmark', 'accuracy', 'f1', 'bleu', 'rouge', 'latency', 'throughput',
      'gpu', 'token', 'embedding', 'gradient', 'ablation', 'hyperparameter', 'fine-tuning',
      'inference', 'compiler', 'database', 'encryption', 'protocol', 'complexity', 'retrieval',
      'rag', 'precision', 'recall', 'auc', 'classification', 'architecture',
    ],
    verificationCriteria: [
      'Verify exact benchmark names, dataset splits (train/val/test), and evaluation metrics (e.g., accuracy, F1, BLEU, latency).',
      'Confirm comparisons against baselines use the same test set, model scale, or compute budget where reported.',
      'Check ablation evidence for causal attribution to a specific module or technique.',
      'Distinguish empirical benchmark results from theoretical complexity bounds or qualitative claims.',
    ],
    claimFocus: ['benchmark scores', 'baseline comparisons', 'ablation findings', 'compute/latency', 'datasets'],
  },
  medicine: {
    id: 'medicine',
    label: 'Medicine',
    description: 'Clinical trials, epidemiology, diagnostics, surgery, and public health.',
    keywords: [
      'patient', 'clinical trial', 'randomized', 'rct', 'placebo', 'cohort', 'mortality',
      'morbidity', 'diagnosis', 'sensitivity', 'specificity', 'odds ratio', 'hazard ratio',
      'p-value', 'confidence interval', 'biopsy', 'surgery', 'therapy', 'adverse event',
      'symptom', 'disease', 'cancer', 'tumor', 'cardiac', 'hospital', 'incidence',
      'prevalence', 'prognosis', 'intervention', 'double-blind', 'efficacy', 'safety',
    ],
    verificationCriteria: [
      'Verify study design (RCT, observational cohort, case-control, meta-analysis) and sample size (n) before evaluating causal claims.',
      'Confirm statistical significance (p-value, confidence interval, hazard/odds ratio) and primary vs secondary endpoints.',
      'Check patient population demographics, inclusion/exclusion criteria, and follow-up duration.',
      'Verify whether adverse events, safety signals, or dropouts are reported alongside efficacy claims.',
    ],
    claimFocus: ['clinical outcomes', 'effect sizes & CIs', 'sample size & design', 'adverse events', 'population scope'],
  },
  pharmacy: {
    id: 'pharmacy',
    label: 'Pharmacy',
    description: 'Pharmacology, pharmacokinetics, drug delivery, toxicology, and formulation.',
    keywords: [
      'dosage', 'dose', 'mg/kg', 'pharmacokinetic', 'pharmacodynamic', 'pk/pd', 'bioavailability',
      'half-life', 'clearance', 'auc', 'cmax', 'tmax', 'ic50', 'ec50', 'mic', 'formulation',
      'nanoparticle', 'dissolution', 'stability', 'excipient', 'tablet', 'liposome',
      'cytotoxicity', 'toxicity', 'drug release', 'therapeutic', 'receptor', 'inhibitor',
      'metabolism', 'cyp450', 'in vivo', 'in vitro', 'antibiotic', 'antimicrobial',
    ],
    verificationCriteria: [
      'Verify exact drug concentrations, dosage regimens, units (mg/kg, µM, nM), and route of administration.',
      'Check whether efficacy or toxicity findings are from in vitro assays, animal models (in vivo), or human clinical studies.',
      'Confirm PK/PD parameters (Cmax, Tmax, AUC, half-life, clearance, bioavailability) and IC50/MIC values against source tables.',
      'Verify formulation stability, storage conditions, and drug-release timelines match reported durations.',
    ],
    claimFocus: ['dosage & units', 'in vitro vs in vivo', 'PK/PD parameters', 'IC50/MIC values', 'formulation stability'],
  },
  biotechnology: {
    id: 'biotechnology',
    label: 'Biotechnology',
    description: 'Genetic engineering, CRISPR, bioprocessing, synthetic biology, and omics.',
    keywords: [
      'crispr', 'cas9', 'pcr', 'qpcr', 'rnaseq', 'sequencing', 'plasmid', 'transfection',
      'expression', 'protein', 'enzyme', 'fermentation', 'bioreactor', 'cell line', 'hek293',
      'e. coli', 'monoclonal', 'antibody', 'assay', 'elisa', 'western blot', 'replicates',
      'bioinformatics', 'genomic', 'proteomic', 'recombinant', 'biosensor', 'knockout',
      'cloning', 'yield', 'culture', 'promoter',
    ],
    verificationCriteria: [
      'Verify biological/technical replicates, positive/negative controls, and exact cell lines, strains, or vectors used.',
      'Confirm assay methods (e.g., qPCR, ELISA, Western blot, sequencing) and fold-change or yield measurements.',
      'Distinguish proof-of-concept laboratory scale yields from industrial bioprocess scalability.',
      'Check off-target effects, validation controls, or batch variability where relevant.',
    ],
    claimFocus: ['controls & replicates', 'assay readouts', 'strains/cell lines', 'yield & scalability', 'off-target checks'],
  },
  biology: {
    id: 'biology',
    label: 'Biology',
    description: 'Ecology, evolution, molecular/cellular biology, neuroscience, and zoology.',
    keywords: [
      'species', 'ecosystem', 'habitat', 'biodiversity', 'evolution', 'phylogenetic',
      'organism', 'phenotype', 'genotype', 'neuron', 'synapse', 'photosynthesis',
      'mitochondria', 'migration', 'population', 'biomass', 'taxonomy', 'dna', 'rna',
      'gene', 'allele', 'behavior', 'cellular', 'tissue', 'embryo', 'microbiome',
    ],
    verificationCriteria: [
      'Verify species/strain taxonomy, sample size, replicates, and control groups.',
      'Check observational versus experimental evidence and whether confounding environmental variables were controlled.',
      'Confirm biological magnitudes, variance/SD/SEM, and p-values directly from source results.',
      'Flag generalizations beyond the studied species, developmental stage, or habitat.',
    ],
    claimFocus: ['species/model scope', 'controls & variance', 'causal vs correlational', 'environmental conditions'],
  },
  chemistry: {
    id: 'chemistry',
    label: 'Chemistry',
    description: 'Organic, inorganic, analytical, physical, and materials chemistry.',
    keywords: [
      'catalyst', 'synthesis', 'reaction', 'yield', 'purity', 'nmr', 'ftir', 'xrd', 'xps',
      'hplc', 'mass spectrometry', 'spectroscopy', 'stoichiometry', 'solvent', 'ph',
      'molar', 'enthalpy', 'entropy', 'kinetics', 'oxidation', 'reduction', 'polymer',
      'crystal', 'compound', 'ligand', 'selectivity', 'electrochemical', 'bandgap',
    ],
    verificationCriteria: [
      'Verify reaction conditions (temperature, pressure, solvent, catalyst loading, time) and exact chemical yields/selectivity.',
      'Confirm analytical characterization methods (NMR, XRD, XPS, FTIR, HPLC, MS) actually support structural/purity claims.',
      'Check molar units, stoichiometry, and detection limits (LOD/LOQ) against tables and spectra.',
      'Distinguish proposed reaction mechanisms from experimentally verified intermediates.',
    ],
    claimFocus: ['yields & selectivity', 'reaction conditions', 'spectroscopic proof', 'purity & stoichiometry'],
  },
  physics: {
    id: 'physics',
    label: 'Physics',
    description: 'Quantum, condensed matter, optics, astrophysics, plasma, and mechanics.',
    keywords: [
      'quantum', 'photon', 'electron', 'magnetic', 'superconduct', 'plasma', 'laser',
      'optics', 'relativity', 'wavefunction', 'hamiltonian', 'eigenvalue', 'momentum',
      'energy', 'wavelength', 'frequency', 'entropy', 'cosmology', 'particle', 'gravitational',
      'uncertainty', 'kelvin', 'ev', 'ghz', 'tesla', 'interferometer', 'lattice',
    ],
    verificationCriteria: [
      'Verify exact physical units, orders of magnitude, and experimental uncertainty bounds (±, sigma).',
      'Distinguish analytical/theoretical derivations, numerical simulations, and laboratory observations.',
      'Check underlying assumptions, boundary conditions, and parameter regimes.',
      'Confirm claimed discoveries or anomalies meet stated statistical significance thresholds.',
    ],
    claimFocus: ['units & magnitudes', 'uncertainty bounds', 'theory vs experiment', 'regime assumptions'],
  },
  agriculture: {
    id: 'agriculture',
    label: 'Agriculture',
    description: 'Agronomy, crop science, soil science, irrigation, and sustainable farming.',
    keywords: [
      'crop', 'yield', 'hectare', 'soil', 'irrigation', 'fertilizer', 'nitrogen', 'pesticide',
      'herbicide', 'drought', 'salinity', 'cultivar', 'wheat', 'rice', 'maize', 'soybean',
      'harvest', 'germination', 'livestock', 'greenhouse', 'mulch', 'tillage', 'compost',
      'agronomy', 'rainfall', 'season', 'field trial', 'pest',
    ],
    verificationCriteria: [
      'Verify field trial vs greenhouse setup, plot design, seasons/years tested, and geographic/climate context.',
      'Confirm soil properties, irrigation rates, fertilizer dosages, and exact yield units (e.g., t/ha, kg/ha).',
      'Check weather or pest anomalies that may confound multi-season comparisons.',
      'Flag claims generalizing single-season or single-site results across regions.',
    ],
    claimFocus: ['yield units & plots', 'climate & soil context', 'field vs greenhouse', 'multi-season rigor'],
  },
  psychology: {
    id: 'psychology',
    label: 'Psychology',
    description: 'Cognitive, clinical, behavioral, social, and developmental psychology.',
    keywords: [
      'participants', 'survey', 'questionnaire', 'likert', 'cognitive', 'anxiety', 'depression',
      'stress', 'memory', 'attention', 'emotion', 'perception', 'bias', 'cohen', 'cronbach',
      'anova', 'regression', 'correlation', 'effect size', 'mediation', 'intervention',
      'behavioral', 'mental health', 'psychometric', 'self-report', 'longitudinal',
    ],
    verificationCriteria: [
      'Verify sample size, demographics, recruitment setting, and whether measures are self-reported or behavioral.',
      'Confirm psychometric reliability (e.g., Cronbach’s α), effect sizes (Cohen’s d, η², r), and statistical tests.',
      'Distinguish correlational/cross-sectional associations from causal experimental or longitudinal evidence.',
      'Check whether null findings, attrition, or multiple-comparison corrections are acknowledged.',
    ],
    claimFocus: ['effect sizes', 'sample demographics', 'measurement validity', 'correlational vs causal'],
  },
  economics: {
    id: 'economics',
    label: 'Economics',
    description: 'Macro/microeconomics, econometrics, finance, policy, and development.',
    keywords: [
      'gdp', 'inflation', 'elasticity', 'econometric', 'regression', 'instrumental variable',
      'difference-in-differences', 'regression discontinuity', 'panel data', 'fiscal',
      'monetary', 'tariff', 'market', 'welfare', 'wage', 'employment', 'firm', 'household',
      'robustness', 'endogeneity', 'fixed effects', 'causal', 'policy', 'trade', 'pricing',
    ],
    verificationCriteria: [
      'Verify empirical identification strategy (DiD, IV, RDD, RCT, fixed effects) before accepting causal claims.',
      'Confirm dataset time period, geographic scope, sample frequency, and currency/real-vs-nominal units.',
      'Check coefficient signs, magnitudes, standard errors, and robustness checks against regression tables.',
      'Flag endogeneity, omitted-variable bias, or unstated assumptions in theoretical models.',
    ],
    claimFocus: ['identification strategy', 'regression coefficients', 'robustness checks', 'period & geography'],
  },
  interdisciplinary: {
    id: 'interdisciplinary',
    label: 'Interdisciplinary',
    description: 'Cross-disciplinary research spanning multiple scientific or engineering domains.',
    keywords: [],
    verificationCriteria: [
      'Verify exact quantitative metrics, units, sample/dataset sizes, and source page context.',
      'Confirm causal claims match the underlying experimental, observational, or computational design.',
      'Check that terminology and evaluation standards from each contributing discipline are applied consistently.',
      'Flag any over-generalization across populations, scales, or environments not tested in the paper.',
    ],
    claimFocus: ['quantitative accuracy', 'method-claim fit', 'cross-domain terms', 'scope limitations'],
  },
};

export const ALL_DOMAINS: VerificationDomain[] = [
  'engineering',
  'computer_science',
  'medicine',
  'pharmacy',
  'biotechnology',
  'biology',
  'chemistry',
  'physics',
  'agriculture',
  'psychology',
  'economics',
  'interdisciplinary',
];

export function isValidDomain(value: string): value is VerificationDomain {
  return (ALL_DOMAINS as string[]).includes(value);
}

/**
 * Deterministic zero-cost multidisciplinary domain classifier.
 * Falls back to `interdisciplinary` when two or more fields score closely
 * or no single discipline dominates.
 */
export function detectResearchDomain(input: {
  title: string;
  topics: string[];
  abstract: string;
  methodology: string;
  algorithms: string[];
  datasets: string[];
}): { domain: VerificationDomain; scores: Record<string, number>; runnerUp: VerificationDomain | null } {
  const haystack = [
    input.title,
    input.topics.join(' '),
    input.abstract,
    input.methodology,
    input.algorithms.join(' '),
    input.datasets.join(' '),
  ]
    .join(' ')
    .toLowerCase();

  const scores: Record<string, number> = {};
  const ranked: Array<{ domain: VerificationDomain; score: number }> = [];

  for (const domain of ALL_DOMAINS) {
    if (domain === 'interdisciplinary') continue;
    const profile = DOMAIN_PROFILES[domain];
    let score = 0;
    for (const kw of profile.keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = kw.length <= 4 ? new RegExp(`\\b${escaped}\\b`, 'i') : new RegExp(escaped, 'i');
      if (regex.test(haystack)) {
        // Weight title/topic matches higher
        const inTitle = new RegExp(escaped, 'i').test(input.title.toLowerCase());
        const inTopics = input.topics.some((t) => new RegExp(escaped, 'i').test(t.toLowerCase()));
        score += inTitle ? 3 : inTopics ? 2.5 : 1;
      }
    }
    scores[domain] = Math.round(score * 10) / 10;
    ranked.push({ domain, score });
  }

  ranked.sort((a, b) => b.score - a.score);
  const top = ranked[0];
  const second = ranked[1];

  if (!top || top.score < 2) {
    return { domain: 'interdisciplinary', scores, runnerUp: null };
  }

  // If the second discipline is almost tied (>= 85% of top score and substantial), mark interdisciplinary
  if (second && second.score >= 4 && second.score >= top.score * 0.85) {
    return { domain: 'interdisciplinary', scores, runnerUp: top.domain };
  }

  return {
    domain: top.domain,
    scores,
    runnerUp: second && second.score >= 2 ? second.domain : null,
  };
}

export function getDomainProfile(domain: VerificationDomain): DomainProfile {
  return DOMAIN_PROFILES[domain] ?? DOMAIN_PROFILES.interdisciplinary;
}
