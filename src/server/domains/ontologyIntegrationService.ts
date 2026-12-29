import type { DisciplineId, OntologyStandardStatus, OntologyTermEntry } from './types.ts';

/**
 * OntologyIntegrationService:
 * Manages verified scientific terminology standards with explicit licensing transparency.
 * NEVER bundles or queries restricted standards (such as SNOMED CT) without active license,
 * and NEVER invents external ontology IDs or unverified relationships.
 */
export const ONTOLOGY_STANDARDS: OntologyStandardStatus[] = [
  {
    id: 'mesh',
    name: 'MeSH (Medical Subject Headings)',
    scope: 'Biomedical, Clinical Medicine, Pharmacy, Public Health',
    licenseStatus: 'open_public',
    integrationStatus: 'verified_curated_reference',
    licenseNote: 'Publicly maintained by U.S. National Library of Medicine (NLM); free to reference for indexing and query expansion.',
    officialUrl: 'https://www.nlm.nih.gov/mesh/',
  },
  {
    id: 'snomed_ct',
    name: 'SNOMED CT',
    scope: 'Clinical terminology & electronic health records',
    licenseStatus: 'license_required',
    integrationStatus: 'not_bundled_license_required',
    licenseNote: 'License required from SNOMED International / National Release Center. Not bundled or queried directly in NAROKA MIND without an active institutional license.',
    officialUrl: 'https://www.snomed.org/',
  },
  {
    id: 'gene_ontology',
    name: 'Gene Ontology (GO)',
    scope: 'Biology, Genetics, Molecular Biology, Biotechnology',
    licenseStatus: 'open_public',
    integrationStatus: 'verified_curated_reference',
    licenseNote: 'Openly licensed under CC BY 4.0 by the Gene Ontology Consortium.',
    officialUrl: 'https://geneontology.org/',
  },
  {
    id: 'chebi',
    name: 'ChEBI (Chemical Entities of Biological Interest)',
    scope: 'Chemistry, Chemical Engineering, Pharmacology',
    licenseStatus: 'open_public',
    integrationStatus: 'verified_curated_reference',
    licenseNote: 'Openly licensed under CC BY 4.0 by EMBL-EBI.',
    officialUrl: 'https://www.ebi.ac.uk/chebi/',
  },
  {
    id: 'ieee_taxonomy',
    name: 'IEEE-Aligned Engineering Vocabulary',
    scope: 'CS, AI, ECE, Electrical, Mechanical, Aerospace, Civil Engineering',
    licenseStatus: 'curated_public_subset',
    integrationStatus: 'verified_curated_reference',
    licenseNote: 'Uses only general public scientific terms aligned with IEEE subject categories; full proprietary IEEE Thesaurus is not bundled.',
    officialUrl: 'https://www.ieee.org/publications/services/thesaurus.html',
  },
  {
    id: 'naroka_controlled',
    name: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    scope: 'Multidisciplinary concept bridges, Mathematics, Physics, Agriculture, Economics, Social Sciences',
    licenseStatus: 'open_public',
    integrationStatus: 'verified_curated_reference',
    licenseNote: 'Curated, verifiable cross-domain synonym and terminology mapping registry.',
    officialUrl: 'https://narokamind.local/ontology',
  },
];

// Curated, conservative, well-established scientific terminology entries (no fabricated ontology IDs!)
export const CURATED_ONTOLOGY_TERMS: OntologyTermEntry[] = [
  {
    term: 'randomized controlled trial',
    standardId: 'mesh',
    standardName: 'MeSH (Medical Subject Headings)',
    referenceNote: 'Established clinical experimental design descriptor.',
    domains: ['medicine_healthcare', 'pharmacy_pharmaceutical_sciences', 'psychology'],
    synonyms: ['rct', 'randomized clinical trial', 'randomised controlled trial'],
    abbreviations: ['RCT'],
    parentConcept: 'clinical study design',
    relatedConcepts: ['placebo', 'double-blind', 'control group', 'hazard ratio'],
    crossDomainLinks: [
      { domain: 'economics', equivalentTerm: 'field experiment', relationship: 'methodological analogue' },
      { domain: 'education', equivalentTerm: 'experimental intervention study', relationship: 'methodological analogue' },
    ],
  },
  {
    term: 'bioavailability',
    standardId: 'mesh',
    standardName: 'MeSH (Medical Subject Headings)',
    referenceNote: 'Fraction of an administered drug reaching systemic circulation unchanged.',
    domains: ['pharmacy_pharmaceutical_sciences', 'medicine_healthcare', 'chemistry'],
    synonyms: ['systemic availability', 'absolute bioavailability'],
    abbreviations: ['F', 'BA'],
    parentConcept: 'pharmacokinetics',
    relatedConcepts: ['ADME', 'half-life', 'Cmax', 'AUC', 'dissolution'],
    crossDomainLinks: [
      { domain: 'agriculture', equivalentTerm: 'nutrient availability', relationship: 'conceptual analogue' },
    ],
  },
  {
    term: 'pharmacokinetics',
    standardId: 'chebi',
    standardName: 'ChEBI (Chemical Entities of Biological Interest)',
    referenceNote: 'Study of drug absorption, distribution, metabolism, and excretion.',
    domains: ['pharmacy_pharmaceutical_sciences', 'medicine_healthcare', 'biotechnology'],
    synonyms: ['pk', 'drug disposition'],
    abbreviations: ['PK', 'ADME'],
    parentConcept: 'pharmacology',
    relatedConcepts: ['pharmacodynamics', 'bioavailability', 'clearance'],
    crossDomainLinks: [
      { domain: 'chemical_engineering', equivalentTerm: 'mass transfer & reaction kinetics', relationship: 'shared mathematical modeling' },
    ],
  },
  {
    term: 'gene expression',
    standardId: 'gene_ontology',
    standardName: 'Gene Ontology (GO)',
    referenceNote: 'Process by which information from a gene is used in synthesis of a functional product.',
    domains: ['genetics_molecular_biology', 'biotechnology', 'biology', 'medicine_healthcare'],
    synonyms: ['transcriptional expression', 'mrna expression'],
    abbreviations: ['DEG'],
    parentConcept: 'molecular process',
    relatedConcepts: ['RNA-seq', 'transcription', 'epigenetics', 'pathway enrichment'],
    crossDomainLinks: [
      { domain: 'data_science', equivalentTerm: 'high-dimensional feature matrix', relationship: 'analytical representation' },
    ],
  },
  {
    term: 'apoptosis',
    standardId: 'gene_ontology',
    standardName: 'Gene Ontology (GO)',
    referenceNote: 'Programmed cell death process regulated by intrinsic or extrinsic signaling.',
    domains: ['biology', 'genetics_molecular_biology', 'pharmacy_pharmaceutical_sciences', 'medicine_healthcare'],
    synonyms: ['programmed cell death'],
    abbreviations: [],
    parentConcept: 'cell death',
    relatedConcepts: ['cytotoxicity', 'caspase', 'proliferation'],
    crossDomainLinks: [],
  },
  {
    term: 'spectroscopy',
    standardId: 'chebi',
    standardName: 'ChEBI (Chemical Entities of Biological Interest)',
    referenceNote: 'Analytical measurement of interaction between matter and electromagnetic radiation.',
    domains: ['chemistry', 'physics', 'pharmacy_pharmaceutical_sciences', 'chemical_engineering'],
    synonyms: ['spectral analysis'],
    abbreviations: ['NMR', 'FTIR', 'UV-Vis'],
    parentConcept: 'analytical technique',
    relatedConcepts: ['chromatography', 'XRD', 'molecular structure'],
    crossDomainLinks: [
      { domain: 'electronics_communication_engineering', equivalentTerm: 'frequency-domain signal analysis', relationship: 'shared Fourier basis' },
    ],
  },
  {
    term: 'finite element analysis',
    standardId: 'ieee_taxonomy',
    standardName: 'IEEE-Aligned Engineering Vocabulary',
    referenceNote: 'Numerical technique for solving partial differential equations over discretized domains.',
    domains: ['mechanical_engineering', 'civil_engineering', 'aerospace_engineering', 'biomedical_engineering'],
    synonyms: ['finite element method', 'numerical stress analysis'],
    abbreviations: ['FEA', 'FEM'],
    parentConcept: 'numerical simulation',
    relatedConcepts: ['CFD', 'mesh generation', 'boundary conditions'],
    crossDomainLinks: [
      { domain: 'mathematics', equivalentTerm: 'variational PDE discretization', relationship: 'mathematical foundation' },
    ],
  },
  {
    term: 'sensitivity',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Cross-domain terminology bridge for true positive rate.',
    domains: ['medicine_healthcare', 'artificial_intelligence', 'data_science', 'biomedical_engineering'],
    synonyms: ['recall', 'true positive rate'],
    abbreviations: ['TPR'],
    parentConcept: 'classification evaluation',
    relatedConcepts: ['specificity', 'precision', 'ROC-AUC', 'F1 score'],
    crossDomainLinks: [
      { domain: 'artificial_intelligence', equivalentTerm: 'recall', relationship: 'identical mathematical definition' },
      { domain: 'medicine_healthcare', equivalentTerm: 'true positive rate', relationship: 'clinical diagnostic metric' },
    ],
  },
  {
    term: 'difference-in-differences',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Quasi-experimental causal inference estimator comparing treated and control trends.',
    domains: ['economics', 'finance', 'political_science', 'social_sciences', 'medicine_healthcare'],
    synonyms: ['did estimator', 'diff-in-diff'],
    abbreviations: ['DiD'],
    parentConcept: 'causal inference',
    relatedConcepts: ['parallel trends', 'panel data', 'instrumental variable'],
    crossDomainLinks: [
      { domain: 'medicine_healthcare', equivalentTerm: 'quasi-experimental controlled before-after study', relationship: 'methodological analogue' },
    ],
  },
  {
    term: 'soil organic carbon',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Carbon stored within soil organic matter; central indicator for agronomy and climate.',
    domains: ['agriculture', 'environmental_science', 'chemistry'],
    synonyms: ['soc', 'soil carbon stock'],
    abbreviations: ['SOC'],
    parentConcept: 'soil health indicator',
    relatedConcepts: ['crop yield', 'carbon sequestration', 'nitrogen cycle', 'tillage'],
    crossDomainLinks: [
      { domain: 'environmental_science', equivalentTerm: 'terrestrial carbon sink', relationship: 'climate system linkage' },
    ],
  },
  {
    term: 'neuroimaging',
    standardId: 'mesh',
    standardName: 'MeSH (Medical Subject Headings)',
    referenceNote: 'Structural or functional imaging of the nervous system.',
    domains: ['neuroscience', 'psychology', 'biomedical_engineering', 'medicine_healthcare'],
    synonyms: ['brain imaging'],
    abbreviations: ['fMRI', 'MRI', 'EEG', 'MEG'],
    parentConcept: 'diagnostic imaging',
    relatedConcepts: ['cortex', 'connectivity', 'voxel', 'cognitive task'],
    crossDomainLinks: [
      { domain: 'artificial_intelligence', equivalentTerm: '3D volumetric / temporal signal data', relationship: 'computational modality' },
    ],
  },
  {
    term: 'convolutional neural network',
    standardId: 'ieee_taxonomy',
    standardName: 'IEEE-Aligned Engineering Vocabulary',
    referenceNote: 'Deep learning architecture using spatial convolution kernels.',
    domains: ['artificial_intelligence', 'computer_science', 'biomedical_engineering'],
    synonyms: ['convnet'],
    abbreviations: ['CNN'],
    parentConcept: 'deep learning architecture',
    relatedConcepts: ['pooling', 'feature map', 'image classification', 'vision transformer'],
    crossDomainLinks: [
      { domain: 'electronics_communication_engineering', equivalentTerm: 'spatial filtering / 2D convolution', relationship: 'signal processing foundation' },
    ],
  },
  {
    term: 'cross-validation',
    standardId: 'ieee_taxonomy',
    standardName: 'IEEE-Aligned Engineering Vocabulary',
    referenceNote: 'Resampling procedure to estimate out-of-sample generalization error.',
    domains: ['data_science', 'artificial_intelligence', 'computer_science', 'economics', 'medicine_healthcare'],
    synonyms: ['k-fold validation', 'out-of-sample validation'],
    abbreviations: ['CV'],
    parentConcept: 'model validation',
    relatedConcepts: ['overfitting', 'data leakage', 'bias-variance tradeoff', 'bootstrap'],
    crossDomainLinks: [
      { domain: 'medicine_healthcare', equivalentTerm: 'external cohort validation', relationship: 'generalizability safeguard' },
      { domain: 'finance', equivalentTerm: 'walk-forward backtesting', relationship: 'temporal validation analogue' },
    ],
  },
  {
    term: 'crop yield',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Harvested agricultural output per unit land area.',
    domains: ['agriculture', 'environmental_science', 'economics'],
    synonyms: ['agricultural yield', 'grain yield'],
    abbreviations: [],
    parentConcept: 'agronomic outcome',
    relatedConcepts: ['soil organic carbon', 'irrigation', 'nitrogen use efficiency', 'cultivar'],
    crossDomainLinks: [
      { domain: 'economics', equivalentTerm: 'agricultural land productivity', relationship: 'output-per-hectare indicator' },
      { domain: 'data_science', equivalentTerm: 'regression target variable', relationship: 'predictive modeling outcome' },
    ],
  },
  {
    term: 'time complexity',
    standardId: 'ieee_taxonomy',
    standardName: 'IEEE-Aligned Engineering Vocabulary',
    referenceNote: 'Asymptotic measure of runtime growth relative to input size.',
    domains: ['computer_science', 'mathematics', 'artificial_intelligence'],
    synonyms: ['computational complexity', 'asymptotic runtime'],
    abbreviations: ['Big-O'],
    parentConcept: 'algorithm analysis',
    relatedConcepts: ['space complexity', 'scalability', 'amortized cost', 'NP-hardness'],
    crossDomainLinks: [
      { domain: 'information_technology', equivalentTerm: 'system latency scaling', relationship: 'operational performance analogue' },
    ],
  },
  {
    term: 'stem cells',
    standardId: 'mesh',
    standardName: 'MeSH (Medical Subject Headings)',
    referenceNote: 'Undifferentiated biological cells capable of self-renewal and lineage differentiation.',
    domains: ['medicine_healthcare', 'biology', 'biotechnology', 'biomedical_engineering', 'pharmacy_pharmaceutical_sciences'],
    synonyms: ['progenitor cells', 'pluripotent stem cells', 'mesenchymal stem cells'],
    abbreviations: ['MSC', 'iPSC', 'DPSC'],
    parentConcept: 'cellular biology',
    relatedConcepts: ['tissue engineering', 'regenerative medicine', 'differentiation', 'scaffold'],
    crossDomainLinks: [
      { domain: 'biomedical_engineering', equivalentTerm: 'cell-seeded biomaterial scaffold', relationship: 'translational delivery construct' },
    ],
  },
  {
    term: 'effect size',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Quantitative magnitude of an experimental difference or statistical association.',
    domains: ['psychology', 'education', 'medicine_healthcare', 'economics', 'social_sciences'],
    synonyms: ['magnitude of effect', 'cohens d'],
    abbreviations: ['ES'],
    parentConcept: 'statistical inference',
    relatedConcepts: ['p-value', 'confidence interval', 'statistical power', 'meta-analysis'],
    crossDomainLinks: [
      { domain: 'medicine_healthcare', equivalentTerm: 'odds ratio / hazard ratio / absolute risk reduction', relationship: 'clinical magnitude measure' },
    ],
  },
  {
    term: 'life cycle assessment',
    standardId: 'naroka_controlled',
    standardName: 'NAROKA MIND Controlled Cross-Domain Vocabulary',
    referenceNote: 'Cradle-to-grave accounting of environmental impacts across a product or process.',
    domains: ['environmental_science', 'chemical_engineering', 'civil_engineering', 'mechanical_engineering', 'agriculture', 'business_management'],
    synonyms: ['lca', 'cradle-to-grave analysis'],
    abbreviations: ['LCA'],
    parentConcept: 'sustainability assessment',
    relatedConcepts: ['carbon footprint', 'system boundary', 'GHG emissions'],
    crossDomainLinks: [
      { domain: 'business_management', equivalentTerm: 'ESG supply-chain accounting', relationship: 'corporate sustainability metric' },
    ],
  },
];

export class OntologyIntegrationService {
  static getStandardsRegistry(): OntologyStandardStatus[] {
    return ONTOLOGY_STANDARDS;
  }

  static searchTerms(query: string, domainFilter?: DisciplineId): OntologyTermEntry[] {
    const q = query.trim().toLowerCase();
    return CURATED_ONTOLOGY_TERMS.filter((entry) => {
      if (domainFilter && domainFilter !== 'interdisciplinary' && !entry.domains.includes(domainFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        entry.term.toLowerCase().includes(q) ||
        entry.synonyms.some((s) => s.toLowerCase().includes(q)) ||
        entry.abbreviations.some((a) => a.toLowerCase() === q || a.toLowerCase().includes(q)) ||
        entry.relatedConcepts.some((r) => r.toLowerCase().includes(q))
      );
    });
  }

  static expandQueryTerms(query: string, domainFilter?: DisciplineId): string[] {
    const lower = query.toLowerCase();
    const extras = new Set<string>();
    for (const entry of CURATED_ONTOLOGY_TERMS) {
      if (domainFilter && !entry.domains.includes(domainFilter)) {
        // Still allow exact cross-domain synonyms when matching an explicit term
        const directMatch =
          lower.includes(entry.term) ||
          entry.synonyms.some((s) => lower.includes(s)) ||
          entry.abbreviations.some((a) => new RegExp(`\\b${a}\\b`, 'i').test(query));
        if (!directMatch) continue;
      }
      const matched =
        lower.includes(entry.term) ||
        entry.synonyms.some((s) => lower.includes(s)) ||
        entry.abbreviations.some((a) => new RegExp(`\\b${a}\\b`, 'i').test(query));
      if (!matched) continue;
      extras.add(entry.term);
      for (const s of entry.synonyms.slice(0, 2)) extras.add(s);
      for (const link of entry.crossDomainLinks) extras.add(link.equivalentTerm);
    }
    return [...extras].slice(0, 8);
  }

  static matchText(text: string): OntologyTermEntry[] {
    const lower = text.toLowerCase();
    return CURATED_ONTOLOGY_TERMS.filter((entry) => {
      if (lower.includes(entry.term)) return true;
      if (entry.synonyms.some((s) => s.length >= 4 && lower.includes(s))) return true;
      if (entry.abbreviations.some((a) => a.length >= 2 && new RegExp(`\\b${a}\\b`).test(text))) return true;
      return false;
    });
  }
}
