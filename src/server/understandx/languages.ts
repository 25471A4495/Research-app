import type { LanguageGroup, LanguageQualityStatus, ScriptMode } from '../../types/understandx.ts';

export interface LanguageRegistryEntry {
  code: string;
  name: string;
  nativeName: string;
  group: LanguageGroup;
  supportedScripts: ScriptMode[];
  romanizationLabel?: string;
  supportsTransliteration: boolean;
  supportsRomanization: boolean;
  supportsCodeSwitching: boolean;
  capabilities: {
    explanation: boolean;
    translation: boolean;
    romanization: boolean;
    codeSwitching: boolean;
    autoDetect: boolean;
  };
  qualityStatus: LanguageQualityStatus;
  nativeScriptPattern?: RegExp;
  romanizedMarkers?: RegExp;
  nativeSample?: string;
  romanizedSample?: string;
  codeSwitchSample?: string;
}

// Keep backward-compatible alias
export type SupportedLanguage = LanguageRegistryEntry;

/**
 * Core English technical terms preserved naturally under code-switching
 * and technical terminology preservation modes.
 */
export const CORE_TECHNICAL_TERMS: readonly string[] = [
  'Machine Learning',
  'Deep Learning',
  'Neural Network',
  'Backpropagation',
  'Gradient Descent',
  'Transformer',
  'Self-Attention',
  'Overfitting',
  'Underfitting',
  'Regularization',
  'Regression',
  'Classification',
  'Optimization',
  'Loss Function',
  'Hyperparameter',
  'Database',
  'API',
  'Algorithm',
  'Data Structure',
  'Softmax',
  'Embedding',
  'Dropout',
  'Convolution',
  'Tokenization',
];

const INITIAL_LANGUAGES: LanguageRegistryEntry[] = [
  {
    code: 'auto',
    name: 'Auto-Detect',
    nativeName: 'Detect input language',
    group: 'system',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: {
      explanation: true,
      translation: true,
      romanization: false,
      codeSwitching: true,
      autoDetect: true,
    },
    qualityStatus: 'verified',
  },
  // ==========================================
  // INDIAN LANGUAGES
  // ==========================================
  {
    code: 'te',
    name: 'Telugu',
    nativeName: 'తెలుగు',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Telugish',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0C00-\u0C7F]/,
    romanizedMarkers: /\b(ante|enti|cheppu|cheppandi|ela|ardham|kosam|gurinchi|telugu lo|telugish|nerchukune|valla|kavali|unna)\b/i,
    nativeSample: 'న్యూరల్ నెట్‌వర్క్ (Neural Network) అనేది డేటా నుండి patterns నేర్చుకుని predictions చేసే computational model.',
    romanizedSample: 'Neural Network ante data nunchi patterns nerchukuni predictions chese computational model. Simple ga cheppalante, idi example problems chusi rule nerchukune student laaga pani chestundi.',
    codeSwitchSample: 'Backpropagation ante output daggara vachina error ni calculate chesi, Gradient Descent help tho weights ni update chese process.',
  },
  {
    code: 'hi',
    name: 'Hindi',
    nativeName: 'हिन्दी',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Hinglish',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0900-\u097F]/,
    romanizedMarkers: /\b(kya|kaise|kyun|samjhao|samajh|batao|bataiye|hindi mein|hinglish|hota hai|karta hai|matlab|jaise|iske|aur|mein|hai)\b/i,
    nativeSample: 'न्यूरल नेटवर्क (Neural Network) एक computational model है जो डेटा से patterns सीखता है।',
    romanizedSample: 'Gradient Descent ek optimization algorithm hai jo loss function ko step-by-step minimize karta hai, taaki model ki predictions zyada accurate ho sakein.',
    codeSwitchSample: 'Jab model training data ko rat leta hai par naye data par fail hota hai, usse Overfitting kehte hain — Dropout isko reduce karta hai.',
  },
  {
    code: 'ta',
    name: 'Tamil',
    nativeName: 'தமிழ்',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Tanglish',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0B80-\u0BFF]/,
    romanizedMarkers: /\b(enna|epdi|eppadi|sollunga|sollu|puriyala|tanglish|tamil la|irukku|vandhu|kudunga|nu solla)\b/i,
    nativeSample: 'நியூரல் நெட்வொர்க் (Neural Network) என்பது தரவுகளிலிருந்து patterns கற்றுக்கொள்ளும் ஒரு computational model.',
    romanizedSample: 'Gradient Descent na loss function-oda value ah step-by-step kurachittu best weights kandupidikura optimization algorithm.',
    codeSwitchSample: 'Transformer architecture என்பது self-attention mechanism use panni context-a parallel-aa understand pannum model.',
  },
  {
    code: 'kn',
    name: 'Kannada',
    nativeName: 'ಕನ್ನಡ',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Kanglish',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0C80-\u0CFF]/,
    romanizedMarkers: /\b(andre|enu|hege|helu|heli|artha|kanglish|kannada dalli|agutte|madutte|bittu|gothilla)\b/i,
    nativeSample: 'ನ್ಯೂರಲ್ ನೆಟ್‌ವರ್ಕ್ (Neural Network) ಎಂದರೆ ಡೇಟಾದಿಂದ patterns ಕಲಿಯುವ computational model.',
    romanizedSample: 'Backpropagation andre error gradient annu layers mulaka hindege calculate maduva process. Idರಿಂದ model tanne weights update madutte.',
    codeSwitchSample: 'Overfitting andre model training data na jasthi memorize madutte, aadre new data mele accuracy kammi agutte.',
  },
  {
    code: 'ml',
    name: 'Malayalam',
    nativeName: 'മലയാളം',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Manglish',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0D00-\u0D7F]/,
    romanizedMarkers: /\b(entha|enthanu|engane|parayu|parayam|manasilayilla|manglish|malayalathil|cheyyum|aanu|ennu)\b/i,
    nativeSample: 'ന്യൂറൽ നെറ്റ്‌വർക്ക് (Neural Network) എന്നത് ഡാറ്റയിൽ നിന്ന് patterns പഠിക്കുന്ന computational model ആണ്.',
    romanizedSample: 'Machine Learning ennu parayunnath explicit rules ezhuthathe data-yil ninnu patterns padikkan computer-ine sahayikkunna technique aanu.',
    codeSwitchSample: 'Neural Network train cheyyumpol error reduce cheyyan Gradient Descent algorithm use cheyyുന്നു.',
  },
  {
    code: 'bn',
    name: 'Bengali',
    nativeName: 'বাংলা',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Bengali',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0980-\u09FF]/,
    romanizedMarkers: /\b(kibhabe|kothay|bujhiye|bujhlam|bolo|bolun|banglish|mane ki|hocche|kore)\b/i,
    nativeSample: 'নিউরাল নেটওয়ার্ক (Neural Network) হলো এমন একটি computational model যা ডেটা থেকে patterns শেখে।',
    romanizedSample: 'Overfitting mane holo jokhon kono model training data beshi mukhosto kore fele, kintu notun data te bhalo prediction korte pare na.',
    codeSwitchSample: 'Gradient Descent use kore amra Loss Function er value dhape dhape komai.',
  },
  {
    code: 'mr',
    name: 'Marathi',
    nativeName: 'मराठी',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Marathi',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0900-\u097F]/,
    romanizedMarkers: /\b(mhanje|kasa|kase|sanga|samjavun|marathi madhe|ahe|hote|karayche)\b/i,
    nativeSample: 'न्यूरल नेटवर्क (Neural Network) हे डेटावरून patterns शिकणारे computational model आहे.',
    romanizedSample: 'Algorithm mhanje konatihi samasya step-by-step sodavnyachi spashta paddhat.',
    codeSwitchSample: 'Backpropagation mule model chya weights madhe yogya badal houn accuracy vadhate.',
  },
  {
    code: 'gu',
    name: 'Gujarati',
    nativeName: 'ગુજરાતી',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Gujarati',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    nativeScriptPattern: /[\u0A80-\u0AFF]/,
    romanizedMarkers: /\b(shu|kevi|samjavo|kaho|gujarati ma|chhe|thai|etle)\b/i,
    nativeSample: 'ન્યુરલ નેટવર્ક (Neural Network) એ ડેટા પરથી patterns શીખતું computational model છે.',
    romanizedSample: 'Database etle evi organized system jema structured data safely store ane quickly retrieve kari shakay chhe.',
    codeSwitchSample: 'Machine Learning ma model training data par thi automatic patterns shikhe chhe.',
  },
  {
    code: 'pa',
    name: 'Punjabi',
    nativeName: 'ਪੰਜਾਬੀ',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Punjabi',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    nativeScriptPattern: /[\u0A00-\u0A7F]/,
    romanizedMarkers: /\b(ki|kiven|samjhao|dass|dasso|punjabi vich|hunda hai|karda hai|tusi)\b/i,
    nativeSample: 'ਨਿਊਰਲ ਨੈੱਟਵਰਕ (Neural Network) ਇੱਕ computational model ਹੈ ਜੋ ਡਾਟਾ ਤੋਂ patterns ਸਿੱਖਦਾ ਹੈ।',
    romanizedSample: 'API ik bridge warga hunda hai jo do alag software applications nu aapas vich data share karan vich madad karda hai.',
    codeSwitchSample: 'Gradient Descent naal Loss Function nu step-by-step ghataya janda hai.',
  },
  {
    code: 'or',
    name: 'Odia',
    nativeName: 'ଓଡ଼ିଆ',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Odia',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    nativeScriptPattern: /[\u0B00-\u0B7F]/,
    romanizedMarkers: /\b(kemit|kemiti|bujhao|bujha|kuha|odia re|kaana|kana|hei|karibaku)\b/i,
    nativeSample: 'ନ୍ୟୁରାଲ ନେଟୱର୍କ (Neural Network) ହେଉଛି ଏକ computational model ଯାହା ଡାଟାରୁ patterns ଶିଖେ।',
    romanizedSample: 'Algorithm mane kichi problem ku step-by-step solve karibara clear instruction set.',
    codeSwitchSample: 'Machine Learning re model data ru patterns sikhi accurate prediction diye.',
  },
  {
    code: 'as',
    name: 'Assamese',
    nativeName: 'অসমীয়া',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Assamese',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    nativeScriptPattern: /[\u0980-\u09FF]/,
    romanizedMarkers: /\b(kenekoi|bujai|assamese ot|mane ki hoi|kora hoi|asenai|xikhe)\b/i,
    nativeSample: 'নিউৰেল নেটৱৰ্ক (Neural Network) হৈছে এনে এটা computational model যিয়ে ডেটাৰ পৰা patterns শিকে।',
    romanizedSample: 'Database hoise organized data rakhba aru dorkar holi druto ulia ba system.',
    codeSwitchSample: 'Overfitting hobo pare jetiya model-tu training data-t besi memorize kore.',
  },
  {
    code: 'ur',
    name: 'Urdu',
    nativeName: 'اردو',
    group: 'indian',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Roman Urdu',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0600-\u06FF]/,
    romanizedMarkers: /\b(samjhaein|roman urdu|urdu mein|bataen|ka matlab|kya hota|kaise kaam)\b/i,
    nativeSample: 'نیورل نیٹ ورک (Neural Network) ایک computational model ہے جو ڈیٹا سے patterns سیکھتا ہے۔',
    romanizedSample: 'Neural Network ek aisa computational model hai jo examples aur data se khud patterns seekh kar naye results predict karta hai.',
    codeSwitchSample: 'Gradient Descent ke zariye hum Loss Function ko kam se kam karne ki koshish karte hain.',
  },
  // ==========================================
  // INTERNATIONAL LANGUAGES
  // ==========================================
  {
    code: 'en',
    name: 'English',
    nativeName: 'English',
    group: 'international',
    supportedScripts: ['native'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: false,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: false, autoDetect: true },
    qualityStatus: 'verified',
    nativeSample: 'A Neural Network learns layered representations from data and refines its weights through Backpropagation and Gradient Descent.',
  },
  {
    code: 'es',
    name: 'Spanish',
    nativeName: 'Español',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(explica|explicame|que es|cómo|como funciona|por favor|en español|aprendizaje)\b/i,
    nativeSample: 'Una red neuronal (Neural Network) es un modelo computacional que aprende patrones complejos directamente de los datos.',
    codeSwitchSample: 'El algoritmo de Gradient Descent ajusta los pesos para minimizar la Loss Function durante el entrenamiento.',
  },
  {
    code: 'fr',
    name: 'French',
    nativeName: 'Français',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(explique|expliquez|c'est quoi|comment|en français|pourquoi|avec des exemples)\b/i,
    nativeSample: 'Un réseau de neurones (Neural Network) apprend des représentations hiérarchiques à partir des données.',
    codeSwitchSample: 'La Backpropagation calcule le gradient afin que Gradient Descent mette à jour les paramètres du modèle.',
  },
  {
    code: 'de',
    name: 'German',
    nativeName: 'Deutsch',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(erkläre|erklaere|was ist|wie funktioniert|auf deutsch|warum|beispiel)\b/i,
    nativeSample: 'Ein neuronales Netz (Neural Network) erkennt komplexe Muster in Daten und passt seine Gewichte iterativ an.',
    codeSwitchSample: 'Gradient Descent minimiert die Loss Function, indem die Parameter schrittweise in Richtung des negativen Gradienten geändert werden.',
  },
  {
    code: 'pt',
    name: 'Portuguese',
    nativeName: 'Português',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(explique|o que é|o que e|como funciona|em portugues|em português)\b/i,
    nativeSample: 'Uma rede neural (Neural Network) aprende padrões nos dados ajustando seus pesos para reduzir o erro.',
    codeSwitchSample: 'O Gradient Descent reduz gradualmente o valor da Loss Function ao longo das épocas de treino.',
  },
  {
    code: 'it',
    name: 'Italian',
    nativeName: 'Italiano',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(spiega|spiegami|cos'è|come funziona|in italiano)\b/i,
    nativeSample: 'Una rete neurale (Neural Network) apprende rappresentazioni dai dati ottimizzando i pesi tramite Gradient Descent.',
  },
  {
    code: 'ja',
    name: 'Japanese',
    nativeName: '日本語',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romaji',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u3040-\u30FF]/,
    romanizedMarkers: /\b(romaji|setsumei|nani|douyatte|nihongo de|shite kudasai|wakarimasen)\b/i,
    nativeSample: 'Neural Network（ニューラルネットワーク）は、データからパターンを学習し予測を行う計算モデルです。',
    romanizedSample: 'Neural Network wa deta kara pataan o manande yosoku o okonau moderu desu. Gradient Descent o tsukatte erā o sukoshizutsu herashimasu.',
    codeSwitchSample: 'Backpropagation de kaku layer no gradient o keisan shi, model no weights o koushin shimasu.',
  },
  {
    code: 'zh',
    name: 'Chinese',
    nativeName: '中文',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Pinyin',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u4E00-\u9FFF]/,
    romanizedMarkers: /\b(pinyin|shenme shi|zenme|jieshi yixia|zhongwen)\b/i,
    nativeSample: 'Neural Network（神经网络）通过从数据中学习分层特征来完成预测任务。',
    romanizedSample: 'Gradient Descent shi yi zhong youhua suanfa, ta tongguo zhubu tiaozheng canshu lai jiangdi Loss Function de zhi.',
    codeSwitchSample: '在 Transformer 中，Self-Attention 机制会计算每个 token 之间的相关性。',
  },
  {
    code: 'ko',
    name: 'Korean',
    nativeName: '한국어',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Korean',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\uAC00-\uD7AF]/,
    romanizedMarkers: /\b(seolmyeong|mwoya|eotteoke|hangul|hangugo)\b/i,
    nativeSample: 'Neural Network(신경망)는 데이터에서 패턴을 학습하여 예측을 수행하는 모델입니다.',
    romanizedSample: 'Gradient Descent neun loss function eul jogeumssik jurineun optimization algorithm imnida.',
    codeSwitchSample: 'Backpropagation으로 각 layer의 gradient를 계산해 weights를 업데이트합니다.',
  },
  {
    code: 'ar',
    name: 'Arabic',
    nativeName: 'العربية',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Romanized Arabic (Arabizi)',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0600-\u06FF]/,
    romanizedMarkers: /\b(esh yaani|sharh|ezay|arabizi|ya3ni|bil arabi)\b/i,
    nativeSample: 'الشبكة العصبية (Neural Network) هي نموذج حاسوبي يتعلم الأنماط من البيانات لتحسين التوقعات.',
    romanizedSample: 'Gradient Descent howa algorithm bey2allel el loss function khotwa b khotwa 3ashan el model ye3mel predictions ahsan.',
    codeSwitchSample: 'عندما يحفظ النموذج training data بشكل مفرط يحدث Overfitting ويضعف الأداء على البيانات الجديدة.',
  },
  {
    code: 'ru',
    name: 'Russian',
    nativeName: 'Русский',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'Translit (Latin)',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    nativeScriptPattern: /[\u0400-\u04FF]/,
    romanizedMarkers: /\b(obyasni|chto takoe|kak rabotaet|po-russki)\b/i,
    nativeSample: 'Нейронная сеть (Neural Network) обучается находить закономерности в данных с помощью Backpropagation.',
    romanizedSample: 'Gradient Descent eto algoritm optimizatsii, kotoryi shag za shagom umenshaet loss function.',
  },
  {
    code: 'id',
    name: 'Indonesian',
    nativeName: 'Bahasa Indonesia',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'verified',
    romanizedMarkers: /\b(jelaskan|apa itu|bagaimana|dalam bahasa indonesia)\b/i,
    nativeSample: 'Neural Network adalah model komputasi yang mempelajari pola dari data menggunakan Backpropagation dan Gradient Descent.',
  },
  {
    code: 'vi',
    name: 'Vietnamese',
    nativeName: 'Tiếng Việt',
    group: 'international',
    supportedScripts: ['native', 'mixed'],
    supportsTransliteration: false,
    supportsRomanization: false,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: false, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    romanizedMarkers: /\b(giải thích|giai thich|la gi|nhu the nao|tieng viet)\b/i,
    nativeSample: 'Neural Network học các quy luật từ dữ liệu và cập nhật trọng số thông qua Backpropagation.',
  },
  {
    code: 'th',
    name: 'Thai',
    nativeName: 'ไทย',
    group: 'international',
    supportedScripts: ['native', 'transliteration', 'mixed'],
    romanizationLabel: 'RTGS (Romanized Thai)',
    supportsTransliteration: true,
    supportsRomanization: true,
    supportsCodeSwitching: true,
    capabilities: { explanation: true, translation: true, romanization: true, codeSwitching: true, autoDetect: true },
    qualityStatus: 'beta',
    nativeScriptPattern: /[\u0E00-\u0E7F]/,
    nativeSample: 'Neural Network คือโมเดลที่เรียนรู้รูปแบบจากข้อมูลและปรับค่าน้ำหนักด้วย Gradient Descent',
  },
];

// Extensible registry map (supports runtime registration of additional languages)
const REGISTRY_MAP = new Map<string, LanguageRegistryEntry>();
for (const entry of INITIAL_LANGUAGES) {
  REGISTRY_MAP.set(entry.code, entry);
}

/**
 * Dynamically register a new language entry into the universal registry
 * without modifying hardcoded switch statements or frontend lists.
 */
export function registerLanguage(entry: LanguageRegistryEntry): void {
  REGISTRY_MAP.set(entry.code, entry);
}

export function getAllLanguages(): LanguageRegistryEntry[] {
  return Array.from(REGISTRY_MAP.values());
}

/** Backward-compatible exported list (dynamically reflects registry additions). */
export const SUPPORTED_LANGUAGES: LanguageRegistryEntry[] = INITIAL_LANGUAGES;

export function getLanguageMeta(code: string): LanguageRegistryEntry {
  return (
    REGISTRY_MAP.get(code) ?? {
      code,
      name: code,
      nativeName: code,
      group: 'international',
      supportedScripts: ['native', 'mixed'],
      supportsTransliteration: false,
      supportsRomanization: false,
      supportsCodeSwitching: true,
      capabilities: {
        explanation: true,
        translation: true,
        romanization: false,
        codeSwitching: true,
        autoDetect: false,
      },
      qualityStatus: 'limited',
    }
  );
}

/** Returns public serializable language descriptors (strips RegExp fields). */
export function getPublicLanguageRegistry() {
  return getAllLanguages().map(({ nativeScriptPattern: _nsp, romanizedMarkers: _rm, ...rest }) => rest);
}

/**
 * Unicode script detection plus romanized Latin-script markers for Indian
 * and major international languages.
 */
export function heuristicDetectLanguage(text: string): {
  code: string;
  confidence: 'script' | 'latin' | 'fallback';
  inputScript: 'native' | 'latin';
} {
  const sample = text.trim();
  if (!sample) return { code: 'en', confidence: 'fallback', inputScript: 'latin' };

  // 1. Check distinctive native Unicode scripts first (exact deterministic detection)
  // Order matters so overlapping ranges (e.g., Marathi/Hindi Devanagari, Assamese/Bengali) resolve safely.
  if (/[\u0C00-\u0C7F]/.test(sample)) return { code: 'te', confidence: 'script', inputScript: 'native' };
  if (/[\u0B80-\u0BFF]/.test(sample)) return { code: 'ta', confidence: 'script', inputScript: 'native' };
  if (/[\u0C80-\u0CFF]/.test(sample)) return { code: 'kn', confidence: 'script', inputScript: 'native' };
  if (/[\u0D00-\u0D7F]/.test(sample)) return { code: 'ml', confidence: 'script', inputScript: 'native' };
  if (/[\u0B00-\u0B7F]/.test(sample)) return { code: 'or', confidence: 'script', inputScript: 'native' };
  if (/[\u0A80-\u0AFF]/.test(sample)) return { code: 'gu', confidence: 'script', inputScript: 'native' };
  if (/[\u0A00-\u0A7F]/.test(sample)) return { code: 'pa', confidence: 'script', inputScript: 'native' };
  if (/[\u0980-\u09FF]/.test(sample)) {
    // Distinguish Assamese-unique letters ৰ (\u09F0) and ৱ (\u09F1)
    if (/[\u09F0\u09F1]/.test(sample)) return { code: 'as', confidence: 'script', inputScript: 'native' };
    return { code: 'bn', confidence: 'script', inputScript: 'native' };
  }
  if (/[\u0900-\u097F]/.test(sample)) {
    // Marathi commonly uses ळ (\u0933)
    if (/\u0933/.test(sample)) return { code: 'mr', confidence: 'script', inputScript: 'native' };
    return { code: 'hi', confidence: 'script', inputScript: 'native' };
  }
  if (/[\u0600-\u06FF]/.test(sample)) {
    // Urdu-specific characters ٹ ڈ ڑ ے ں پ چ گ ژ
    if (/[\u0679\u0688\u0691\u06D2\u06BA\u067E\u0686\u06AF\u0698]/.test(sample)) {
      return { code: 'ur', confidence: 'script', inputScript: 'native' };
    }
    return { code: 'ar', confidence: 'script', inputScript: 'native' };
  }
  if (/[\u3040-\u30FF]/.test(sample)) return { code: 'ja', confidence: 'script', inputScript: 'native' };
  if (/[\uAC00-\uD7AF]/.test(sample)) return { code: 'ko', confidence: 'script', inputScript: 'native' };
  if (/[\u4E00-\u9FFF]/.test(sample)) return { code: 'zh', confidence: 'script', inputScript: 'native' };
  if (/[\u0400-\u04FF]/.test(sample)) return { code: 'ru', confidence: 'script', inputScript: 'native' };
  if (/[\u0E00-\u0E7F]/.test(sample)) return { code: 'th', confidence: 'script', inputScript: 'native' };

  // 2. Check romanized Latin-script markers across all registered languages
  for (const entry of REGISTRY_MAP.values()) {
    if (entry.code === 'auto' || entry.code === 'en') continue;
    if (entry.romanizedMarkers && entry.romanizedMarkers.test(sample)) {
      return { code: entry.code, confidence: 'latin', inputScript: 'latin' };
    }
  }

  return { code: 'en', confidence: 'fallback', inputScript: 'latin' };
}
