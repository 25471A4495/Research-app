import type { DlArchitectureId, MetricFamily, MlAlgorithmId } from './types.ts';

export interface ArchitectureCatalogItem {
  id: DlArchitectureId;
  name: string;
  shortName: string;
  category: 'feedforward' | 'spatial' | 'sequential' | 'generative' | 'graph' | 'paradigm';
  keywords: RegExp;
  defaultComponents: string[];
}

export const DL_ARCHITECTURE_CATALOG: ArchitectureCatalogItem[] = [
  {
    id: 'ann',
    name: 'Artificial Neural Networks (ANN)',
    shortName: 'ANN / MLP',
    category: 'feedforward',
    keywords: /\b(artificial neural network|multilayer perceptron|\bmlp\b|\bann\b|feedforward neural|fully connected network|deep neural network|\bdnn\b)\b/i,
    defaultComponents: ['Input layer', 'Dense hidden layers', 'Activation functions', 'Output layer'],
  },
  {
    id: 'cnn',
    name: 'Convolutional Neural Networks (CNN)',
    shortName: 'CNN',
    category: 'spatial',
    keywords: /\b(convolutional neural network|\bcnn\b|convnet|resnet|vgg|densenet|efficientnet|mobilenet|inception|u-?net|yolo|conv2d|conv1d|convolution(?:al)? layers?)\b/i,
    defaultComponents: ['Convolutional layers', 'Pooling layers', 'Batch normalization', 'Classification/segmentation head'],
  },
  {
    id: 'rnn',
    name: 'Recurrent Neural Networks (RNN)',
    shortName: 'RNN',
    category: 'sequential',
    keywords: /\b(recurrent neural network|\brnn\b|vanilla rnn|bidirectional rnn|birnn|elman network)\b/i,
    defaultComponents: ['Recurrent hidden state', 'Sequence unrolling', 'Backpropagation through time'],
  },
  {
    id: 'lstm_gru',
    name: 'LSTM and GRU',
    shortName: 'LSTM / GRU',
    category: 'sequential',
    keywords: /\b(long short[- ]term memory|\blstm\b|bilstm|gated recurrent unit|\bgru\b|bigru)\b/i,
    defaultComponents: ['Gating mechanisms', 'Cell/hidden state', 'Sequence projection'],
  },
  {
    id: 'transformer',
    name: 'Transformers',
    shortName: 'Transformer',
    category: 'sequential',
    keywords: /\b(transformer|\bbert\b|roberta|\bgpt\b|\bt5\b|llama|self[- ]attention|multi[- ]head attention|encoder[- ]decoder attention)\b/i,
    defaultComponents: ['Multi-head self-attention', 'Positional encoding', 'Feed-forward block', 'Layer normalization'],
  },
  {
    id: 'vit',
    name: 'Vision Transformers (ViT)',
    shortName: 'ViT',
    category: 'spatial',
    keywords: /\b(vision transformer|\bvit\b|swin transformer|deit|patch embedding|beit|eva[- ]?\d)\b/i,
    defaultComponents: ['Patch embedding', 'Class token & positional embedding', 'Transformer encoder blocks'],
  },
  {
    id: 'gan',
    name: 'Generative Adversarial Networks (GANs)',
    shortName: 'GAN',
    category: 'generative',
    keywords: /\b(generative adversarial|\bgans?\b|dcgan|cyclegan|stylegan|wgan|pix2pix|generator.*discriminator)\b/i,
    defaultComponents: ['Generator network', 'Discriminator network', 'Adversarial min-max objective'],
  },
  {
    id: 'vae',
    name: 'Variational Autoencoders (VAEs)',
    shortName: 'VAE',
    category: 'generative',
    keywords: /\b(variational autoencoder|\bvaes?\b|beta[- ]vae|vq[- ]vae|reparameterization trick|elbo)\b/i,
    defaultComponents: ['Probabilistic encoder', 'Latent distribution (μ, σ)', 'Decoder & KL divergence term'],
  },
  {
    id: 'gnn',
    name: 'Graph Neural Networks (GNNs)',
    shortName: 'GNN',
    category: 'graph',
    keywords: /\b(graph neural network|\bgnns?\b|graph convolutional|\bgcn\b|graph attention|\bgat\b|graphsage|message passing neural|\bmpnn\b)\b/i,
    defaultComponents: ['Node/edge feature encoders', 'Message passing / aggregation layers', 'Graph readout'],
  },
  {
    id: 'autoencoder',
    name: 'Autoencoders',
    shortName: 'Autoencoder',
    category: 'generative',
    keywords: /\b(autoencoder|\bdae\b|denoising autoencoder|sparse autoencoder|stacked autoencoder|contractive autoencoder|bottleneck layer)\b/i,
    defaultComponents: ['Encoder', 'Latent bottleneck', 'Decoder', 'Reconstruction loss'],
  },
  {
    id: 'diffusion',
    name: 'Diffusion Models',
    shortName: 'Diffusion',
    category: 'generative',
    keywords: /\b(diffusion model|\bddpm\b|\bddim\b|score[- ]based generative|latent diffusion|stable diffusion|forward noising|denoising diffusion)\b/i,
    defaultComponents: ['Forward noise schedule', 'Denoising U-Net/Transformer backbone', 'Reverse sampling'],
  },
  {
    id: 'transfer_learning',
    name: 'Transfer Learning',
    shortName: 'Transfer Learning',
    category: 'paradigm',
    keywords: /\b(transfer learning|fine[- ]tun(?:e|ed|ing)|pre[- ]trained (?:model|backbone|weights|network)|domain adaptation|\blora\b|peft|imagenet weights)\b/i,
    defaultComponents: ['Pre-trained backbone', 'Frozen/adapted layers', 'Task-specific head'],
  },
  {
    id: 'self_supervised',
    name: 'Self-Supervised Learning',
    shortName: 'SSL',
    category: 'paradigm',
    keywords: /\b(self[- ]supervised|contrastive learning|simclr|moco|byol|\bmae\b.*masked|masked language model|masked autoencoder|clip pretrain|barlow twins)\b/i,
    defaultComponents: ['Pretext objective', 'Data view generator / masking', 'Representation encoder'],
  },
  {
    id: 'reinforcement_learning',
    name: 'Reinforcement Learning',
    shortName: 'RL',
    category: 'paradigm',
    keywords: /\b(reinforcement learning|\brlhf\b|\bdqn\b|\bppo\b|actor[- ]critic|q[- ]learning|markov decision process|\bmdp\b|policy gradient|reward function|sac\b)\b/i,
    defaultComponents: ['Agent policy network', 'Value/critic network', 'Environment & reward signal'],
  },
];

export interface AlgorithmCatalogItem {
  id: MlAlgorithmId;
  name: string;
  family: 'linear' | 'tree_ensemble' | 'kernel_instance' | 'probabilistic' | 'clustering' | 'dimensionality_rules';
  keywords: RegExp;
}

export const ML_ALGORITHM_CATALOG: AlgorithmCatalogItem[] = [
  { id: 'linear_regression', name: 'Linear Regression', family: 'linear', keywords: /\b(linear regression|ordinary least squares|\bols\b|ridge regression|lasso regression|elastic[- ]?net)\b/i },
  { id: 'logistic_regression', name: 'Logistic Regression', family: 'linear', keywords: /\b(logistic regression|multinomial logistic)\b/i },
  { id: 'decision_tree', name: 'Decision Trees', family: 'tree_ensemble', keywords: /\b(decision trees?|cart\b|c4\.5|id3\b|gini impurity|information gain)\b/i },
  { id: 'random_forest', name: 'Random Forest', family: 'tree_ensemble', keywords: /\b(random forests?|\brf\b classifier|\brf\b model|extra trees)\b/i },
  { id: 'svm', name: 'Support Vector Machines (SVM)', family: 'kernel_instance', keywords: /\b(support vector machines?|support vector regression|\bsvm\b|\bsvr\b|rbf kernel|libsvm)\b/i },
  { id: 'knn', name: 'K-Nearest Neighbors (KNN)', family: 'kernel_instance', keywords: /\b(k[- ]?nearest neighb(?:o|ou)rs?|\bknn\b)\b/i },
  { id: 'naive_bayes', name: 'Naive Bayes', family: 'probabilistic', keywords: /\b(na[iï]ve bayes|gaussian nb|multinomial nb|bernoulli nb)\b/i },
  { id: 'gradient_boosting', name: 'Gradient Boosting', family: 'tree_ensemble', keywords: /\b(gradient boosting|gbdt|gbm\b|adaboost|stochastic gradient boosting)\b/i },
  { id: 'xgboost', name: 'XGBoost', family: 'tree_ensemble', keywords: /\b(xgboost|extreme gradient boosting)\b/i },
  { id: 'lightgbm', name: 'LightGBM', family: 'tree_ensemble', keywords: /\b(lightgbm|\blgbm\b)\b/i },
  { id: 'catboost', name: 'CatBoost', family: 'tree_ensemble', keywords: /\b(catboost)\b/i },
  { id: 'k_means', name: 'K-Means Clustering', family: 'clustering', keywords: /\b(k[- ]?means|mini[- ]batch k[- ]?means|lloyd'?s algorithm)\b/i },
  { id: 'hierarchical_clustering', name: 'Hierarchical Clustering', family: 'clustering', keywords: /\b(hierarchical clustering|agglomerative clustering|ward linkage|dendrogram)\b/i },
  { id: 'dbscan', name: 'DBSCAN', family: 'clustering', keywords: /\b(dbscan|hdbscan|density[- ]based spatial clustering)\b/i },
  { id: 'pca', name: 'Principal Component Analysis (PCA)', family: 'dimensionality_rules', keywords: /\b(principal component analysis|\bpca\b)\b/i },
  { id: 'association_rules', name: 'Association Rule Learning', family: 'dimensionality_rules', keywords: /\b(association rule|apriori algorithm|fp[- ]growth|eclat)\b/i },
  { id: 'ensemble_learning', name: 'Ensemble Learning', family: 'tree_ensemble', keywords: /\b(ensemble learning|stacking classifier|voting classifier|bagging|model ensemble|soft voting|hard voting)\b/i },
];

export interface MetricCatalogItem {
  key: string;
  label: string;
  family: MetricFamily;
  higherIsBetter: boolean | null;
  aliases: RegExp;
}

export const METRIC_CATALOG: MetricCatalogItem[] = [
  // Classification
  { key: 'accuracy', label: 'Accuracy', family: 'classification', higherIsBetter: true, aliases: /\b(acc(?:uracy)?|top[- ]?1 acc)\b/i },
  { key: 'precision', label: 'Precision', family: 'classification', higherIsBetter: true, aliases: /\b(precision|ppv|positive predictive value)\b/i },
  { key: 'recall', label: 'Recall', family: 'classification', higherIsBetter: true, aliases: /\b(recall|sensitivity|tpr|true positive rate)\b/i },
  { key: 'f1_score', label: 'F1-score', family: 'classification', higherIsBetter: true, aliases: /\b(f1[- ]?score|f[- ]?measure|macro[- ]?f1|micro[- ]?f1|weighted[- ]?f1|\bf1\b)\b/i },
  { key: 'roc_auc', label: 'ROC-AUC', family: 'classification', higherIsBetter: true, aliases: /\b(roc[- ]?auc|auroc|area under (?:the )?roc)\b/i },
  { key: 'pr_auc', label: 'PR-AUC', family: 'classification', higherIsBetter: true, aliases: /\b(pr[- ]?auc|auprc|average precision|\bap\b score)\b/i },
  { key: 'specificity', label: 'Specificity', family: 'classification', higherIsBetter: true, aliases: /\b(specificity|tnr|true negative rate)\b/i },
  // Regression
  { key: 'mae', label: 'MAE', family: 'regression', higherIsBetter: false, aliases: /\b(mae|mean absolute error|l1 error)\b/i },
  { key: 'mse', label: 'MSE', family: 'regression', higherIsBetter: false, aliases: /\b(mse|mean squared error)\b/i },
  { key: 'rmse', label: 'RMSE', family: 'regression', higherIsBetter: false, aliases: /\b(rmse|root mean squared error|l2 error|relative l2)\b/i },
  { key: 'r_squared', label: 'R-squared', family: 'regression', higherIsBetter: true, aliases: /\b(r[- ]?squared|r\^?2|r²|coefficient of determination)\b/i },
  // Clustering
  { key: 'silhouette', label: 'Silhouette Score', family: 'clustering', higherIsBetter: true, aliases: /\b(silhouette(?: score| coefficient)?)\b/i },
  { key: 'davies_bouldin', label: 'Davies-Bouldin Index', family: 'clustering', higherIsBetter: false, aliases: /\b(davies[- ]?bouldin(?: index)?|dbi)\b/i },
  { key: 'calinski_harabasz', label: 'Calinski-Harabasz Index', family: 'clustering', higherIsBetter: true, aliases: /\b(calinski[- ]?harabasz(?: index)?|variance ratio criterion)\b/i },
  // NLP
  { key: 'bleu', label: 'BLEU', family: 'nlp', higherIsBetter: true, aliases: /\b(bleu(?:[- ]\d)?)\b/i },
  { key: 'rouge', label: 'ROUGE', family: 'nlp', higherIsBetter: true, aliases: /\b(rouge(?:[- ]?[12l])?)\b/i },
  { key: 'perplexity', label: 'Perplexity', family: 'nlp', higherIsBetter: false, aliases: /\b(perplexity|\bppl\b)\b/i },
  // Vision / Segmentation
  { key: 'iou', label: 'IoU', family: 'segmentation_vision', higherIsBetter: true, aliases: /\b(miou|iou|intersection over union|jaccard)\b/i },
  { key: 'dice', label: 'Dice Score', family: 'segmentation_vision', higherIsBetter: true, aliases: /\b(dice(?: score| coefficient| similarity)?|dsc)\b/i },
  { key: 'map', label: 'mAP', family: 'segmentation_vision', higherIsBetter: true, aliases: /\b(map(?:@50|@0\.5|:0\.5|50[- ]?95)?|mean average precision)\b/i },
];

export const STANDARD_HYPERPARAMETER_KEYS: Array<{ key: string; label: string }> = [
  { key: 'learning_rate', label: 'Learning Rate' },
  { key: 'batch_size', label: 'Batch Size' },
  { key: 'epochs', label: 'Epochs' },
  { key: 'optimizer', label: 'Optimizer' },
  { key: 'loss_function', label: 'Loss Function' },
  { key: 'activation_function', label: 'Activation Function' },
  { key: 'dropout', label: 'Dropout' },
  { key: 'regularization', label: 'Regularization' },
  { key: 'weight_initialization', label: 'Weight Initialization' },
  { key: 'lr_scheduler', label: 'LR Schedule' },
];
