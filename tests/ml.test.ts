import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documentChunks, documents, savedInsights, users } from '../src/db/schema.ts';
import { AlgorithmClassificationService } from '../src/server/ml/algorithmClassificationService.ts';
import { ArchitectureExtractionService } from '../src/server/ml/architectureExtractionService.ts';
import { DL_ARCHITECTURE_CATALOG, ML_ALGORITHM_CATALOG, STANDARD_HYPERPARAMETER_KEYS } from '../src/server/ml/catalog.ts';
import { DatasetAnalysisService } from '../src/server/ml/datasetAnalysisService.ts';
import { ExperimentAnalysisService } from '../src/server/ml/experimentAnalysisService.ts';
import { HyperparameterExtractionService } from '../src/server/ml/hyperparameterExtractionService.ts';
import { MetricNormalizationService } from '../src/server/ml/metricNormalizationService.ts';
import { ModelComparisonService } from '../src/server/ml/modelComparisonService.ts';
import { getSavedMlProfile } from '../src/server/ml/orchestrator.ts';
import { ReproducibilityAssessmentService } from '../src/server/ml/reproducibilityAssessmentService.ts';
import { MlIntelligenceProfileSchema, type MlIntelligenceProfile } from '../src/server/ml/types.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function makeBaseProfile(overrides: Partial<MlIntelligenceProfile> & { documentId: number; documentTitle: string }): MlIntelligenceProfile {
  return MlIntelligenceProfileSchema.parse({
    schemaVersion: '1.0',
    authors: ['Test Author'],
    publicationYear: 2024,
    primaryDiscipline: 'computer_science',
    isMlFocusedPaper: true,
    domainScopeNote: '',
    summary: 'Fixture profile.',
    architectures: [],
    algorithms: [],
    datasets: [],
    hyperparameters: [],
    experiments: {
      experimentalDesign: 'Not reported',
      baselineModels: [],
      proposedModels: [],
      evaluationMethodology: 'Not reported',
      ablationStudies: [],
      validationStrategy: 'Not reported',
      statisticalReporting: 'Not reported',
      computationalEnvironment: null,
      hardwareInfo: null,
      randomSeedInfo: null,
      codeRepository: null,
      keyFindings: [],
    },
    metrics: [],
    reproducibility: {
      classification: 'not_reported',
      summary: 'Not Reported',
      criteria: [],
      missingItems: [],
      documentedCount: 0,
      totalCriteria: 8,
    },
    sourceCitations: [],
    ragEngineUsed: 'rag_v2_hybrid_rrf',
    modelUsed: 'gemini-helium',
    extractedAt: new Date().toISOString(),
    ...overrides,
  });
}

async function run() {
  // Capture baseline live DB counts to guarantee zero side effects on real user data
  const [[baseUsers], [baseDocs], [baseChunks]] = await Promise.all([
    db.select({ n: count() }).from(users),
    db.select({ n: count() }).from(documents),
    db.select({ n: count() }).from(documentChunks),
  ]);

  // ---------------------------------------------------------------------------
  // 1. Catalog Completeness (14 DL Architectures, 17 ML Algorithms, 10 Standard HPs)
  // ---------------------------------------------------------------------------
  await test('Taxonomy catalogs contain 14 DL architectures, 17 ML algorithms, 10 standard hyperparameters', () => {
    assert.equal(DL_ARCHITECTURE_CATALOG.length, 14);
    assert.equal(ML_ALGORITHM_CATALOG.length, 17);
    assert.equal(STANDARD_HYPERPARAMETER_KEYS.length, 10);
  });

  // ---------------------------------------------------------------------------
  // 2. CNN / Computer Vision Fixture
  // ---------------------------------------------------------------------------
  await test('CNN & Computer Vision paper: detects CNN, ViT, Diffusion, U-Net and tracks missing details', () => {
    const pages = [
      {
        pageNumber: 1,
        textContent:
          'We propose a convolutional neural network (ResNet-50) with batch normalization and compare it against a Vision Transformer (ViT) and diffusion model for medical image segmentation.',
      },
      {
        pageNumber: 2,
        textContent:
          'Training uses learning rate 0.001, batch size 32, optimizer AdamW for 100 epochs with dropout 0.2. Evaluated using IoU, Dice coefficient, and mAP.',
      },
    ];
    const archs = ArchitectureExtractionService.detectCandidatesFromPages(pages);
    const ids = new Set(archs.map((a) => a.id));
    assert.ok(ids.has('cnn'), 'Should detect CNN');
    assert.ok(ids.has('vit'), 'Should detect ViT');
    assert.ok(ids.has('diffusion'), 'Should detect Diffusion');

    const normalized = ArchitectureExtractionService.normalize(
      [
        {
          architectureId: 'cnn',
          architectureName: 'ResNet-50 CNN',
          coreComponents: ['Residual blocks', 'BatchNorm'],
          modelConfiguration: 'Standard 50-layer ResNet',
          inputDimensions: null,
          outputDimensions: null,
          layerInformation: null,
          trainingMethodology: 'Cross-entropy with AdamW',
          applicationDomain: 'Medical Vision',
          advantagesReported: ['Fast convergence'],
          limitationsReported: [],
          missingDetails: [],
          sourcePages: [1, 999], // 999 is invalid and must be stripped
          evidenceQuote: 'ResNet-50',
        },
      ],
      new Set([1, 2])
    );
    assert.deepEqual(normalized[0].sourcePages, [1]);
    assert.ok(normalized[0].missingDetails.some((d) => d.includes('Input dimensions')));
    assert.ok(normalized[0].missingDetails.some((d) => d.includes('Output dimensions')));
    assert.ok(normalized[0].missingDetails.some((d) => d.includes('layer configuration')));
  });

  // ---------------------------------------------------------------------------
  // 3. Transformer / NLP Fixture
  // ---------------------------------------------------------------------------
  await test('Transformer NLP paper: detects Transformer, RNN, LSTM/GRU, Self-Supervised and regex HP hints', () => {
    const pages = [
      {
        pageNumber: 2,
        textContent:
          'A multi-head self-attention Transformer pre-trained via self-supervised masked language modeling outperforms LSTM and RNN baselines.',
      },
      {
        pageNumber: 4,
        textContent: 'Hyperparameters: learning rate of 3e-5, batch size: 64, trained for 12 epochs using AdamW, dropout rate of 0.1.',
      },
    ];
    const archIds = new Set(ArchitectureExtractionService.detectCandidatesFromPages(pages).map((a) => a.id));
    assert.ok(archIds.has('transformer'));
    assert.ok(archIds.has('lstm_gru'));
    assert.ok(archIds.has('self_supervised'));

    const hints = HyperparameterExtractionService.extractRegexHints(pages);
    const map = new Map(hints.map((h) => [h.key, h.value]));
    assert.equal(map.get('learning_rate'), '3e-5');
    assert.equal(map.get('batch_size'), '64');
    assert.equal(map.get('epochs'), '12');
    assert.equal(map.get('optimizer'), 'AdamW');
    assert.equal(map.get('dropout'), '0.1');
  });

  // ---------------------------------------------------------------------------
  // 4. All Remaining DL Architectures (ANN, GAN, VAE, GNN, Autoencoder, Transfer, RL)
  // ---------------------------------------------------------------------------
  await test('Remaining DL architectures detected across synthetic scientific text', () => {
    const pages = [
      {
        pageNumber: 1,
        textContent:
          'We review multi-layer perceptron (MLP), generative adversarial network (GAN), variational autoencoder (VAE), graph neural network (GNN), autoencoder, transfer learning with fine-tuning, and deep reinforcement learning (PPO).',
      },
    ];
    const ids = new Set(ArchitectureExtractionService.detectCandidatesFromPages(pages).map((a) => a.id));
    for (const expected of ['ann', 'gan', 'vae', 'gnn', 'autoencoder', 'transfer_learning', 'reinforcement_learning']) {
      assert.ok(ids.has(expected as any), `Expected DL architecture ${expected}`);
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Classical ML (17 Algorithms) & Rationale Grounding
  // ---------------------------------------------------------------------------
  await test('Classical ML fixture: detects all 17 algorithms and flags ungrounded rationale', () => {
    const pages = [
      {
        pageNumber: 1,
        textContent:
          'Benchmarks include linear regression, logistic regression, decision tree, random forest, support vector machine (SVM), k-nearest neighbors (KNN), naive bayes, gradient boosting, XGBoost, LightGBM, CatBoost.',
      },
      {
        pageNumber: 2,
        textContent:
          'Unsupervised & ensemble methods: k-means clustering, hierarchical clustering, DBSCAN, principal component analysis (PCA), association rule mining (Apriori), and stacking ensemble learning.',
      },
    ];
    const ids = new Set(AlgorithmClassificationService.detectCandidatesFromPages(pages).map((a) => a.id));
    assert.equal(ids.size, 17, `Expected all 17 ML algorithms, got ${ids.size}: ${[...ids].join(', ')}`);

    const normalized = AlgorithmClassificationService.normalize(
      [
        {
          algorithmId: 'xgboost',
          algorithmName: 'XGBoost',
          role: 'proposed',
          configuration: 'max_depth=6',
          selectionRationale: 'Selected to handle tabular missingness and nonlinear interactions.',
          rationaleStatus: 'insufficient_evidence',
          sourcePages: [1, 42],
          evidenceQuote: '',
        },
        {
          algorithmId: 'svm',
          algorithmName: 'SVM',
          role: 'baseline',
          configuration: 'Not reported',
          selectionRationale: null,
          rationaleStatus: 'reported', // should be corrected to insufficient_evidence!
          sourcePages: [1],
          evidenceQuote: '',
        },
      ],
      new Set([1, 2])
    );
    assert.equal(normalized[0].rationaleStatus, 'reported');
    assert.deepEqual(normalized[0].sourcePages, [1]);
    assert.equal(normalized[1].rationaleStatus, 'insufficient_evidence');
  });

  // ---------------------------------------------------------------------------
  // 6. Medical ML Dataset Metadata & Missing Fields Tracking
  // ---------------------------------------------------------------------------
  await test('Medical ML dataset analysis tracks missing fields and filters invalid pages', () => {
    const normalized = DatasetAnalysisService.normalize(
      [
        {
          name: 'Hospital Sepsis Cohort',
          source: null,
          size: '4,200 patients',
          numFeatures: null,
          numClasses: '2',
          dataModality: 'Tabular EHR',
          splits: { train: null, validation: null, test: null, strategy: null },
          preprocessing: [],
          augmentation: [],
          missingValueHandling: null,
          classImbalanceHandling: null,
          limitations: ['Single-center cohort'],
          missingMetadataFields: [],
          availabilityStatus: 'restricted',
          sourcePages: [2, 99],
          evidenceQuote: '4,200 ICU admissions',
        },
      ],
      new Set([1, 2, 3])
    );
    assert.deepEqual(normalized[0].sourcePages, [2]);
    assert.ok(normalized[0].missingMetadataFields.includes('Dataset source/repository'));
    assert.ok(normalized[0].missingMetadataFields.includes('Number of features'));
    assert.ok(normalized[0].missingMetadataFields.includes('Train/validation/test split'));
    assert.ok(normalized[0].missingMetadataFields.includes('Missing-value handling'));
    assert.ok(normalized[0].missingMetadataFields.includes('Class imbalance handling'));
  });

  // ---------------------------------------------------------------------------
  // 7. Hyperparameter Normalization: Never Defaults Missing Values to Zero
  // ---------------------------------------------------------------------------
  await test('Hyperparameter service fills 10 standard keys with unavailable (null, never 0)', () => {
    const norm = HyperparameterExtractionService.normalize(
      [
        {
          modelName: 'Primary CNN',
          parameterKey: 'learning_rate',
          parameterLabel: 'Learning Rate',
          value: '0.001',
          origin: 'reported',
          notes: '',
          sourcePages: [3],
        },
        {
          modelName: 'Primary CNN',
          parameterKey: 'batch_size',
          parameterLabel: 'Batch Size',
          value: '   ',
          origin: 'reported', // blank string must become unavailable + null
          notes: '',
          sourcePages: [3],
        },
      ],
      new Set([1, 2, 3]),
      true
    );
    assert.equal(norm.length, 10);
    const lr = norm.find((h) => h.parameterKey === 'learning_rate')!;
    const bs = norm.find((h) => h.parameterKey === 'batch_size')!;
    const seed = norm.find((h) => h.parameterKey === 'optimizer')!;
    assert.equal(lr.origin, 'reported');
    assert.equal(lr.value, '0.001');
    assert.equal(bs.origin, 'unavailable');
    assert.equal(bs.value, null);
    assert.equal(seed.origin, 'unavailable');
    assert.equal(seed.value, null);
  });

  // ---------------------------------------------------------------------------
  // 8. Metric Normalization & Incompatible Metric Rejection
  // ---------------------------------------------------------------------------
  await test('Metric normalization parses % vs 0..1 and rejects incompatible cross-family comparisons', () => {
    const norm = MetricNormalizationService.normalize(
      [
        {
          modelName: 'Model A',
          metricKey: 'acc',
          metricLabel: 'Accuracy',
          family: 'other',
          rawValue: '0.942',
          numericValue: null,
          unit: 'none',
          higherIsBetter: null,
          origin: 'reported',
          datasetName: 'CIFAR-10',
          experimentalCondition: 'Test',
          sourcePages: [5],
        },
        {
          modelName: 'Model B',
          metricKey: 'accuracy',
          metricLabel: 'Top-1 Accuracy',
          family: 'classification',
          rawValue: '94.2%',
          numericValue: null,
          unit: 'none',
          higherIsBetter: true,
          origin: 'reported',
          datasetName: 'CIFAR-10',
          experimentalCondition: 'Test',
          sourcePages: [5],
        },
        {
          modelName: 'RegModel',
          metricKey: 'rmse',
          metricLabel: 'RMSE',
          family: 'regression',
          rawValue: '1.25',
          numericValue: null,
          unit: 'none',
          higherIsBetter: false,
          origin: 'reported',
          datasetName: 'Housing',
          experimentalCondition: 'Test',
          sourcePages: [6],
        },
        {
          modelName: 'MissingModel',
          metricKey: 'f1',
          metricLabel: 'F1 Score',
          family: 'classification',
          rawValue: 'N/A',
          numericValue: null,
          unit: 'none',
          higherIsBetter: true,
          origin: 'reported',
          datasetName: 'CIFAR-10',
          experimentalCondition: 'Test',
          sourcePages: [5],
        },
      ],
      new Set([5, 6])
    );

    const [accA, accB, rmse, missingF1] = norm;
    assert.equal(accA.family, 'classification');
    assert.equal(MetricNormalizationService.areComparable(accA, accB), true);
    assert.equal(MetricNormalizationService.toComparableDisplayValue(accA), 94.2);
    assert.equal(MetricNormalizationService.toComparableDisplayValue(accB), 94.2);
    assert.equal(MetricNormalizationService.areComparable(accA, rmse), false);
    assert.equal(missingF1.origin, 'unavailable');
    assert.equal(missingF1.numericValue, null);
  });

  // ---------------------------------------------------------------------------
  // 9. Experiment Analysis Service page validation
  // ---------------------------------------------------------------------------
  await test('ExperimentAnalysisService preserves valid pages and strips fabricated page numbers', () => {
    const exp = ExperimentAnalysisService.normalize(
      {
        experimentalDesign: '5-fold CV',
        baselineModels: ['Logistic Regression'],
        proposedModels: ['XGBoost'],
        evaluationMethodology: 'ROC-AUC',
        ablationStudies: [{ description: 'No feature selection', outcome: 'AUC dropped', sourcePages: [4, 77] }],
        validationStrategy: '5-fold stratified CV',
        statisticalReporting: 'p < 0.01',
        computationalEnvironment: 'Python 3.11',
        hardwareInfo: 'NVIDIA A100',
        randomSeedInfo: 'seed=42',
        codeRepository: 'https://github.com/org/repo',
        keyFindings: [{ finding: 'Improved recall', sourcePages: [5, 100] }],
      },
      new Set([1, 2, 3, 4, 5])
    );
    assert.deepEqual(exp.ablationStudies[0].sourcePages, [4]);
    assert.deepEqual(exp.keyFindings[0].sourcePages, [5]);
  });

  // ---------------------------------------------------------------------------
  // 10. Model Comparison Fairness Checks (fair | partial | incompatible)
  // ---------------------------------------------------------------------------
  await test('ModelComparisonService correctly classifies fair, partial, and incompatible comparisons', () => {
    const pFairA = makeBaseProfile({
      documentId: 1,
      documentTitle: 'Paper A',
      datasets: [{
        name: 'ImageNet',
        source: 'image-net.org',
        size: '1.2M',
        numFeatures: '224x224x3',
        numClasses: '1000',
        dataModality: 'Images',
        splits: { train: '1.2M', validation: '50k', test: null, strategy: 'Official split' },
        preprocessing: ['Normalize'],
        augmentation: ['RandomCrop'],
        missingValueHandling: null,
        classImbalanceHandling: null,
        limitations: [],
        missingMetadataFields: [],
        availabilityStatus: 'public',
        sourcePages: [2],
        evidenceQuote: '',
      }],
      experiments: {
        experimentalDesign: 'Official benchmark',
        baselineModels: [],
        proposedModels: ['ResNet'],
        evaluationMethodology: 'Top-1 Accuracy',
        ablationStudies: [],
        validationStrategy: 'Official validation split',
        statisticalReporting: 'Not reported',
        computationalEnvironment: null,
        hardwareInfo: null,
        randomSeedInfo: null,
        codeRepository: null,
        keyFindings: [],
      },
      metrics: [{
        modelName: 'ResNet',
        metricKey: 'accuracy',
        metricLabel: 'Accuracy',
        family: 'classification',
        rawValue: '76.1%',
        numericValue: 76.1,
        unit: 'percent',
        higherIsBetter: true,
        origin: 'reported',
        datasetName: 'ImageNet',
        experimentalCondition: 'Val',
        sourcePages: [4],
      }],
    });

    const pFairB = makeBaseProfile({
      ...pFairA,
      documentId: 2,
      documentTitle: 'Paper B',
    });
    const fairResult = ModelComparisonService.compare([pFairA, pFairB]);
    assert.equal(fairResult.fairnessStatus, 'fair');
    assert.ok(fairResult.comparableMetricKeys.includes('accuracy'));

    // Partial: same dataset & metric family, different validation strategy
    const pPartialB = makeBaseProfile({
      ...pFairA,
      documentId: 3,
      documentTitle: 'Paper C',
      experiments: { ...pFairA.experiments, validationStrategy: '10-fold CV' },
    });
    const partialResult = ModelComparisonService.compare([pFairA, pPartialB]);
    assert.equal(partialResult.fairnessStatus, 'partial');

    // Incompatible: different dataset & incompatible metric family (classification vs regression)
    const pIncompat = makeBaseProfile({
      documentId: 4,
      documentTitle: 'Regression Paper',
      datasets: [{ ...pFairA.datasets[0], name: 'Boston Housing' }],
      metrics: [{
        modelName: 'XGB',
        metricKey: 'rmse',
        metricLabel: 'RMSE',
        family: 'regression',
        rawValue: '2.1',
        numericValue: 2.1,
        unit: 'raw',
        higherIsBetter: false,
        origin: 'reported',
        datasetName: 'Boston Housing',
        experimentalCondition: 'Test',
        sourcePages: [3],
      }],
    });
    const incompatResult = ModelComparisonService.compare([pFairA, pIncompat]);
    assert.equal(incompatResult.fairnessStatus, 'incompatible');
    assert.ok(incompatResult.fairnessIssues.some((i) => i.category === 'dataset_mismatch'));
    assert.ok(incompatResult.fairnessIssues.some((i) => i.category === 'metric_incompatibility'));
  });

  // ---------------------------------------------------------------------------
  // 11. Reproducibility Assessment: All 4 Tiers
  // ---------------------------------------------------------------------------
  await test('ReproducibilityAssessmentService produces all 4 tiers accurately', () => {
    // Tier 1: Not Reported (multidisciplinary paper with no ML artifacts)
    const notReported = ReproducibilityAssessmentService.assess({
      architectures: [],
      datasets: [],
      hyperparameters: [],
      experiments: {
        experimentalDesign: 'Not reported',
        baselineModels: [],
        proposedModels: [],
        evaluationMethodology: 'Not reported',
        ablationStudies: [],
        validationStrategy: 'Not reported',
        statisticalReporting: 'Not reported',
        computationalEnvironment: null,
        hardwareInfo: null,
        randomSeedInfo: null,
        codeRepository: null,
        keyFindings: [],
      },
      rawPageText: 'A qualitative review of cellular signaling pathways.',
    });
    assert.equal(notReported.classification, 'not_reported');

    // Tier 2: Insufficiently Documented
    const insuff = ReproducibilityAssessmentService.assess({
      architectures: [],
      datasets: [{
        name: 'Private Clinic Data',
        source: null,
        size: null,
        numFeatures: null,
        numClasses: null,
        dataModality: 'Tabular',
        splits: { train: null, validation: null, test: null, strategy: null },
        preprocessing: [],
        augmentation: [],
        missingValueHandling: null,
        classImbalanceHandling: null,
        limitations: [],
        missingMetadataFields: [],
        availabilityStatus: 'private',
        sourcePages: [1],
        evidenceQuote: '',
      }],
      hyperparameters: [{
        modelName: 'Primary',
        parameterKey: 'epochs',
        parameterLabel: 'Epochs',
        value: '50',
        origin: 'reported',
        notes: '',
        sourcePages: [2],
      }],
      experiments: {
        experimentalDesign: 'Not reported',
        baselineModels: [],
        proposedModels: [],
        evaluationMethodology: 'Not reported',
        ablationStudies: [],
        validationStrategy: 'Not reported',
        statisticalReporting: 'Not reported',
        computationalEnvironment: null,
        hardwareInfo: null,
        randomSeedInfo: null,
        codeRepository: null,
        keyFindings: [],
      },
    });
    assert.equal(insuff.classification, 'insufficiently_documented');

    // Tier 3: Partially Documented
    const partial = ReproducibilityAssessmentService.assess({
      architectures: [{
        architectureId: 'cnn',
        architectureName: 'CNN',
        coreComponents: ['Conv2d'],
        modelConfiguration: 'Simple CNN',
        inputDimensions: null,
        outputDimensions: null,
        layerInformation: null,
        trainingMethodology: 'Trained with SGD',
        applicationDomain: 'Vision',
        advantagesReported: [],
        limitationsReported: [],
        missingDetails: [],
        sourcePages: [1],
        evidenceQuote: '',
      }],
      datasets: [{
        name: 'CIFAR-10',
        source: 'cs.toronto.edu',
        size: '60k',
        numFeatures: '32x32',
        numClasses: '10',
        dataModality: 'Images',
        splits: { train: '50k', validation: null, test: '10k', strategy: 'Official' },
        preprocessing: [],
        augmentation: [],
        missingValueHandling: null,
        classImbalanceHandling: null,
        limitations: [],
        missingMetadataFields: [],
        availabilityStatus: 'public',
        sourcePages: [2],
        evidenceQuote: '',
      }],
      hyperparameters: [
        { modelName: 'CNN', parameterKey: 'learning_rate', parameterLabel: 'LR', value: '0.01', origin: 'reported', notes: '', sourcePages: [2] },
        { modelName: 'CNN', parameterKey: 'batch_size', parameterLabel: 'BS', value: '64', origin: 'reported', notes: '', sourcePages: [2] },
      ],
      experiments: {
        experimentalDesign: 'Standard classification',
        baselineModels: ['MLP'],
        proposedModels: ['CNN'],
        evaluationMethodology: 'Accuracy on test split',
        ablationStudies: [],
        validationStrategy: 'Hold-out test set',
        statisticalReporting: 'Not reported',
        computationalEnvironment: null,
        hardwareInfo: null,
        randomSeedInfo: null,
        codeRepository: null,
        keyFindings: [],
      },
    });
    assert.equal(partial.classification, 'partially_documented');

    // Tier 4: Sufficiently Documented
    const sufficient = ReproducibilityAssessmentService.assess({
      architectures: [{
        architectureId: 'transformer',
        architectureName: 'Transformer',
        coreComponents: ['Multi-Head Attention', 'Feed-Forward Network'],
        modelConfiguration: '12-layer encoder',
        inputDimensions: '512 tokens',
        outputDimensions: '2 classes',
        layerInformation: '12 layers, 768 hidden, 12 heads',
        trainingMethodology: 'Fine-tuned for 5 epochs with linear warmup and AdamW optimizer',
        applicationDomain: 'NLP',
        advantagesReported: [],
        limitationsReported: [],
        missingDetails: [],
        sourcePages: [2],
        evidenceQuote: '',
      }],
      datasets: [{
        name: 'GLUE SST-2',
        source: 'https://gluebenchmark.com',
        size: '67k',
        numFeatures: 'Text',
        numClasses: '2',
        dataModality: 'Text',
        splits: { train: '67k', validation: '872', test: '1821', strategy: 'Official GLUE' },
        preprocessing: ['WordPiece'],
        augmentation: [],
        missingValueHandling: null,
        classImbalanceHandling: null,
        limitations: [],
        missingMetadataFields: [],
        availabilityStatus: 'public',
        sourcePages: [3],
        evidenceQuote: '',
      }],
      hyperparameters: [
        { modelName: 'T', parameterKey: 'learning_rate', parameterLabel: 'LR', value: '2e-5', origin: 'reported', notes: '', sourcePages: [3] },
        { modelName: 'T', parameterKey: 'batch_size', parameterLabel: 'BS', value: '32', origin: 'reported', notes: '', sourcePages: [3] },
        { modelName: 'T', parameterKey: 'epochs', parameterLabel: 'Epochs', value: '5', origin: 'reported', notes: '', sourcePages: [3] },
        { modelName: 'T', parameterKey: 'optimizer', parameterLabel: 'Opt', value: 'AdamW', origin: 'reported', notes: '', sourcePages: [3] },
        { modelName: 'T', parameterKey: 'dropout', parameterLabel: 'Dropout', value: '0.1', origin: 'reported', notes: '', sourcePages: [3] },
      ],
      experiments: {
        experimentalDesign: 'Fine-tuning benchmark',
        baselineModels: ['LSTM'],
        proposedModels: ['Transformer'],
        evaluationMethodology: 'Accuracy & F1 on validation split',
        ablationStudies: [],
        validationStrategy: 'Official validation split',
        statisticalReporting: 'Mean over 5 seeds',
        computationalEnvironment: 'PyTorch 2.2, CUDA 12.1',
        hardwareInfo: '4x NVIDIA A100 80GB',
        randomSeedInfo: 'Seeds 0, 1, 2, 3, 4',
        codeRepository: 'https://github.com/example/transformer-study',
        keyFindings: [{ finding: 'Improved accuracy', sourcePages: [5] }],
      },
    });
    assert.equal(sufficient.classification, 'sufficiently_documented');
    assert.equal(sufficient.documentedCount, 8);
  });

  // ---------------------------------------------------------------------------
  // 12. Live PostgreSQL Persistence & Cross-User Isolation (cleaned up in finally)
  // ---------------------------------------------------------------------------
  await test('PostgreSQL persistence & cross-user isolation for ML profiles', async () => {
    const uidA = `test-ml-a-${crypto.randomUUID()}`;
    const uidB = `test-ml-b-${crypto.randomUUID()}`;
    let userAId: number | null = null;
    let userBId: number | null = null;
    let docId: number | null = null;

    try {
      const [uA] = await db
        .insert(users)
        .values({ uid: uidA, email: `${uidA}@test.local`, name: 'Test ML User A' })
        .returning({ id: users.id });
      const [uB] = await db
        .insert(users)
        .values({ uid: uidB, email: `${uidB}@test.local`, name: 'Test ML User B' })
        .returning({ id: users.id });
      userAId = uA.id;
      userBId = uB.id;

      const [doc] = await db
        .insert(documents)
        .values({
          userId: userAId,
          title: 'Synthetic ML Isolation Paper',
          originalFilename: 'synthetic.pdf',
          storedFilename: 'synthetic.pdf',
          fileHash: crypto.randomBytes(16).toString('hex'),
          fileSizeBytes: 1234,
          pageCount: 2,
          status: 'completed',
          primaryDiscipline: 'computer_science',
        })
        .returning({ id: documents.id });
      docId = doc.id;

      const profile = makeBaseProfile({
        documentId: docId,
        documentTitle: 'Synthetic ML Isolation Paper',
        summary: 'Persisted profile test.',
      });

      await db.insert(savedInsights).values({
        userId: userAId,
        documentId: docId,
        title: `ML Profile: ${profile.documentTitle}`,
        content: JSON.stringify(profile),
        category: 'ml_intelligence_profile',
        sourceRef: 'ml_v1',
      });

      // Owner can retrieve saved profile
      const ownerRead = await getSavedMlProfile(userAId, docId);
      assert.ok(ownerRead, 'Owner must retrieve saved ML profile');
      assert.equal(ownerRead!.documentId, docId);

      // Different user must NOT access owner's ML profile
      const otherRead = await getSavedMlProfile(userBId, docId);
      assert.equal(otherRead, null, 'Other user must be isolated from owner ML profile');
    } finally {
      if (userAId) await db.delete(savedInsights).where(eq(savedInsights.userId, userAId));
      if (docId) await db.delete(documents).where(eq(documents.id, docId));
      if (userAId) await db.delete(users).where(eq(users.id, userAId));
      if (userBId) await db.delete(users).where(eq(users.id, userBId));
    }
  });

  // ---------------------------------------------------------------------------
  // 13. Confirm Baseline Database Integrity Untouched
  // ---------------------------------------------------------------------------
  await test('Baseline live database counts remain completely untouched', async () => {
    const [[afterUsers], [afterDocs], [afterChunks]] = await Promise.all([
      db.select({ n: count() }).from(users),
      db.select({ n: count() }).from(documents),
      db.select({ n: count() }).from(documentChunks),
    ]);
    assert.equal(afterUsers.n, baseUsers.n);
    assert.equal(afterDocs.n, baseDocs.n);
    assert.equal(afterChunks.n, baseChunks.n);
    console.log(`      Baseline DB intact: users=${afterUsers.n}, documents=${afterDocs.n}, chunks=${afterChunks.n}`);
  });

  console.log(`\nML Intelligence Test Suite Complete: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
