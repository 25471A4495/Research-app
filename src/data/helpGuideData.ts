export type HelpSectionId =
  | 'overview'
  | 'tutorial'
  | 'modules'
  | 'examples'
  | 'faq'
  | 'troubleshooting';

export interface WorkflowStage {
  step: number;
  label: string;
  route: string;
  summary: string;
}

export interface TutorialStep {
  step: number;
  title: string;
  route: string;
  routeLabel: string;
  purpose: string;
  instructions: string;
  expectedResult: string;
  tip?: string;
}

export interface ModuleGuide {
  id: string;
  title: string;
  sidebarLocation: string;
  route: string;
  actionLabel: string;
  iconKey:
    | 'dashboard'
    | 'discovery'
    | 'library'
    | 'upload'
    | 'analysis'
    | 'chat'
    | 'evidence'
    | 'web'
    | 'ml'
    | 'compare'
    | 'gaps'
    | 'review'
    | 'agent'
    | 'mcp'
    | 'settings';
  isStandalone?: boolean;
  whatIsIt: string;
  whyUseIt: string;
  whereToFind: string;
  steps: string[];
  inputNeeded: string;
  whatHappensOnClick: string;
  expectedOutput: string;
  whatNext: string;
  commonMistakes: string[];
  examples: string[];
  tip?: string;
  warning?: string;
}

export interface ExampleGroup {
  id: string;
  moduleTitle: string;
  route: string;
  actionLabel: string;
  description: string;
  prompts: string[];
}

export interface FaqItem {
  id: string;
  category: string;
  question: string;
  answer: string;
}

export interface TroubleshootingItem {
  id: string;
  title: string;
  symptom: string;
  owner: 'user' | 'backend' | 'both';
  userActions: string[];
  backendActions: string[];
  relatedRoute?: string;
  relatedLabel?: string;
}

export const SHORTCUTS = [
  { keys: 'Ctrl + K / ⌘K', description: 'Open global search & command palette' },
  { keys: 'Ctrl + B / ⌘B', description: 'Collapse or expand the workspace sidebar' },
  { keys: 'Esc', description: 'Close open dialogs, dropdowns, or command palette' },
  { keys: 'Enter', description: 'Send message in Research Chat (Shift+Enter for new line)' },
  { keys: 'Ctrl + Enter', description: 'Generate explanation in UnderstandX AI' },
];

export const WORKFLOW_STAGES: WorkflowStage[] = [
  { step: 1, label: 'Paper Discovery', route: '/integrations', summary: 'Search scholarly indexes' },
  { step: 2, label: 'Research Library', route: '/library', summary: 'Organize saved papers' },
  { step: 3, label: 'PDF Upload', route: '/upload', summary: 'Add your PDF files' },
  { step: 4, label: 'Document Processing', route: '/upload', summary: 'Extract, chunk & embed' },
  { step: 5, label: 'AI Research Analysis', route: '/analysis', summary: 'Structured summary & limits' },
  { step: 6, label: 'Research Chat', route: '/chat', summary: 'Ask grounded questions' },
  { step: 7, label: 'Evidence Explorer', route: '/evidence-explorer', summary: 'Verify passages & pages' },
  { step: 8, label: 'ML Intelligence', route: '/ml-intelligence', summary: 'Models, params & metrics' },
  { step: 9, label: 'Paper Comparison', route: '/compare', summary: 'Side-by-side matrix' },
  { step: 10, label: 'Research Gap Explorer', route: '/gaps', summary: 'Classify open gaps' },
  { step: 11, label: 'Literature Review', route: '/workspace?tab=review', summary: 'Synthesize multi-paper draft' },
];

export const PROCESSING_PIPELINE_DIAGRAM = [
  {
    stage: '1. Validation',
    detail: 'Checks PDF format, file size limit, storage quota, and SHA-256 hash to prevent duplicate uploads.',
  },
  {
    stage: '2. Text Extraction & OCR',
    detail: 'Reads selectable text page by page. If a page is a scanned image, OCR automatically reads the text.',
  },
  {
    stage: '3. Chunking',
    detail: 'Splits long pages into smaller overlapping passages ("chunks") while keeping page and section labels.',
  },
  {
    stage: '4. Embeddings',
    detail: 'Converts each passage into a numeric vector so search understands meaning, not just exact keywords.',
  },
  {
    stage: '5. Secure Storage',
    detail: 'Saves files privately, stores chunks and vectors in PostgreSQL, and links them to your account only.',
  },
];

export const PDF_TUTORIAL_STEPS: TutorialStep[] = [
  {
    step: 1,
    title: 'Open Research Library',
    route: '/library',
    routeLabel: 'Open Research Library',
    purpose: 'See the papers you already have and check collections before adding a new PDF.',
    instructions:
      'Click "Research Library" under Workspace in the left sidebar. Browse existing papers, create a collection folder if helpful, and keep track of your project tags.',
    expectedResult:
      'You see your personal library table (or an empty-state screen if this is your first paper) with citation, download, page preview, and delete controls.',
  },
  {
    step: 2,
    title: 'Upload a research paper PDF',
    route: '/upload',
    routeLabel: 'Open My Research (Upload)',
    purpose: 'Add your source PDF so every downstream AI and evidence tool can read it accurately.',
    instructions:
      'Open "My Research" in the sidebar. Drag and drop a PDF file (or click to browse). You can upload up to 8 PDFs per batch (default limit up to 100 MB per PDF).',
    expectedResult:
      'Your file appears in the upload queue with file size, validation status, and live processing progress.',
    tip: 'Only valid PDF files are accepted. If you upload the exact same PDF twice, SHA-256 deduplication warns you instead of wasting storage.',
  },
  {
    step: 3,
    title: 'Wait until document processing completes',
    route: '/upload',
    routeLabel: 'Check Upload Status',
    purpose: 'Let the app finish reading and indexing every page before running analysis or chat.',
    instructions:
      'Stay on the My Research page (or return after a moment) until the document status changes to completed/analyzed. Large or scanned PDFs take slightly longer because OCR runs automatically.',
    expectedResult:
      'The paper shows a completed status, page count, and (if scanned) an "OCR applied" indicator.',
  },
  {
    step: 4,
    title: 'Understand what happens behind the scenes',
    route: '/upload',
    routeLabel: 'View Upload Pipeline',
    purpose: 'Know why NAROKA MIND can quote exact pages instead of guessing.',
    instructions:
      'During processing, your PDF passes through four simple stages: Text Extraction (reads words per page, with OCR for scans), Chunking (cuts text into overlapping passages), Embedding Generation (creates meaning-based search vectors), and Storage (saves chunks and vectors securely in PostgreSQL linked only to your account).',
    expectedResult:
      'Your paper is now searchable by both exact words and meaning, with every passage linked back to its original page number.',
  },
  {
    step: 5,
    title: 'Open AI Research Analysis',
    route: '/analysis',
    routeLabel: 'Open Paper Analysis',
    purpose: 'Get a fast, structured overview without reading the entire PDF cover to cover first.',
    instructions:
      'Select "Paper Analysis" under Research Tools in the sidebar, then choose your newly processed paper from the list.',
    expectedResult:
      'A structured breakdown loads showing Objectives, Research Questions, Algorithms & Models, Datasets & Benchmarks, Author-Reported Limitations, and Future Research Directions.',
  },
  {
    step: 6,
    title: 'Understand the summary, methodology, findings, and limitations',
    route: '/analysis',
    routeLabel: 'Review Simplification Levels',
    purpose: 'Turn dense academic writing into clear takeaways you can double-check.',
    instructions:
      'Read each structured panel carefully. If a section feels too technical, use the simplification level control to generate an easier explanation and save helpful findings to your insights.',
    expectedResult:
      'You understand the paper\'s goal, how the study was run, what it achieved, and what the authors admit it did not solve.',
    tip: 'Always double-check key numbers against the original PDF page before quoting them in your thesis or paper.',
  },
  {
    step: 7,
    title: 'Open Research Chat and ask questions about the paper',
    route: '/chat',
    routeLabel: 'Open Research Chat',
    purpose: 'Interrogate your uploaded paper conversationally with grounded answers.',
    instructions:
      'Click "Research Chat" under Research Tools. Select your paper scope and type a specific question such as "Which algorithm is used?" or "What dataset was used?"',
    expectedResult:
      'An AI response grounded strictly in your indexed passages, accompanied by inline citations you can click to verify the source page.',
  },
  {
    step: 8,
    title: 'Open Evidence Explorer to inspect supporting passages and citations',
    route: '/evidence-explorer',
    routeLabel: 'Open Evidence Explorer',
    purpose: 'Verify that every factual claim is directly backed by real text in your paper.',
    instructions:
      'Go to "Evidence Explorer" under Research Tools. In the default "Evidence Search" tab, type a question or technical term and click "Search Evidence". Click "Open Page" on any card to read the exact extracted page.',
    expectedResult:
      'You see a concise AI-synthesized answer (clearly separated from raw passages), a match percentage, page numbers, section tags, and warnings if evidence is insufficient.',
  },
  {
    step: 9,
    title: 'Open ML Intelligence to explore technical ML/DL details',
    route: '/ml-intelligence',
    routeLabel: 'Open DL & ML Intelligence',
    purpose: 'Extract machine learning specifics that general summaries often compress.',
    instructions:
      'Click "DL & ML Intelligence" under Intelligence in the sidebar and choose your paper. Explore the tabs: Architectures, Algorithms, Datasets, Hyperparameters, Experiments & Metrics, Compare Models, Reproducibility, and AI Explainer.',
    expectedResult:
      'A technical profile highlighting model layers, training parameters, benchmarks, evaluation metrics, and reproducibility cues.',
  },
  {
    step: 10,
    title: 'Upload or select additional papers for comparison',
    route: '/compare',
    routeLabel: 'Open Paper Comparison',
    purpose: 'Spot where two or more studies agree, differ, or use incompatible setups.',
    instructions:
      'Upload at least one more PDF via My Research and wait for processing. Then open "Paper Comparison" under Research Tools, select 2 or more analyzed papers, and run a comparison.',
    expectedResult:
      'A side-by-side comparison report contrasting methodologies, datasets, algorithms, findings, and limitations. You can verify or delete saved reports.',
  },
  {
    step: 11,
    title: 'Explore potential research gaps',
    route: '/gaps',
    routeLabel: 'Open Research Gap Explorer',
    purpose: 'Turn limitations across your papers into clear, testable research ideas.',
    instructions:
      'Open "Research Gap Explorer" under Research Tools. Filter gaps by "Author-Reported", "Evidence-Supported", or "AI Hypotheses". Verify promising gaps so they stay clearly marked as human-reviewed.',
    expectedResult:
      'A categorized list separating what authors explicitly noted as missing from evidence-derived observations and exploratory AI hypotheses.',
  },
  {
    step: 12,
    title: 'Use the Literature Review Generator to organize findings',
    route: '/workspace?tab=review',
    routeLabel: 'Open Literature Review',
    purpose: 'Bring findings, themes, and citations from multiple papers together into one structured draft.',
    instructions:
      'Open "Research Studio" under Workspace and select the "Literature Review" tab (or switch to "Writing Studio" to keep editing). Select your papers, generate the structured review, and export to PDF, DOCX, Markdown, TXT, BibTeX, or RIS.',
    expectedResult:
      'An organized multi-paper literature review draft stored in your workspace with citation links ready for editing and export.',
  },
];

export const MODULE_GUIDES: ModuleGuide[] = [
  {
    id: 'dashboard',
    title: 'Dashboard / Overview',
    sidebarLocation: 'Workspace → Overview',
    route: '/',
    actionLabel: 'Open Overview',
    iconKey: 'dashboard',
    whatIsIt:
      'Your home base showing paper counts, recent processing activity, quick-launch actions, and the optional beginner onboarding checklist.',
    whyUseIt:
      'It tells you at a glance whether your papers are ready, what needs attention next, and lets you jump directly into any tool.',
    whereToFind: 'Left sidebar → Workspace → Overview (route: /).',
    steps: [
      'Sign in with your Google account to load your personal workspace.',
      'Check the summary cards to confirm how many papers and indexed insights you have.',
      'Follow the "Next steps" onboarding checklist if it is visible.',
      'Click any recent activity row or quick action card to open that paper or tool.',
    ],
    inputNeeded: 'No input required — it loads automatically from your saved workspace data.',
    whatHappensOnClick:
      'Clicking a metric, checklist item, or recent paper takes you straight to the matching module without re-selecting everything.',
    expectedOutput:
      'Up-to-date counts, recent activity timestamps, and live notifications in the top bar bell menu.',
    whatNext:
      'If your library is empty, go to My Research (/upload) to upload your first PDF, or Discovery & APIs (/integrations) to find papers first.',
    commonMistakes: [
      'If you dismissed the onboarding checklist earlier, use the "Restart Onboarding Checklist" button at the top of this Help & Support page to bring it back.',
      'Counts only update after PDF processing completes — refresh if a large PDF just finished.',
    ],
    examples: [
      'Check whether a newly uploaded PDF finished processing before starting Research Chat.',
      'Use the top-bar search icon or Ctrl+K / ⌘K to jump directly to any module.',
    ],
  },
  {
    id: 'discovery',
    title: 'Intelligent Paper Discovery',
    sidebarLocation: 'Research Tools → Discovery & APIs',
    route: '/integrations',
    actionLabel: 'Open Discovery & APIs',
    iconKey: 'discovery',
    whatIsIt:
      'A unified scholarly search screen connected to external academic indexes alongside a Service Health tab for checking connector and system status.',
    whyUseIt:
      'Find real, citable academic papers on a topic before downloading or uploading PDFs, and check whether external search providers are responding.',
    whereToFind: 'Left sidebar → Research Tools → Discovery & APIs (route: /integrations).',
    steps: [
      'Open Discovery & APIs and make sure the "Literature Discovery" tab is selected.',
      'Enter a topic, method, author, or research keyword in the search box.',
      'Run the search to query connected scholarly APIs in parallel.',
      'Review paper titles, years, authors, source labels, and latency badges.',
      'Open the paper source link, save it to your workflow, or switch to the "Service Health" tab to inspect provider availability.',
    ],
    inputNeeded: 'A concise search query (for example: "physics informed neural networks" or "transformer quantization").',
    whatHappensOnClick:
      'The backend sends your query to official scholarly indexes simultaneously, merges metadata, and displays provider response times and any upstream errors.',
    expectedOutput:
      'Real paper records with source attribution, publication details, and links to original sources (or a clear status message if a provider returned no matches).',
    whatNext:
      'Download any open-access PDF you want to read in depth and upload it via My Research (/upload), or click through to Literature Review to start organizing the topic.',
    commonMistakes: [
      'Using full multi-sentence questions instead of focused keywords can reduce scholarly API matches.',
      'External scholarly indexes do not guarantee free PDF downloads for paywalled journals.',
    ],
    examples: [
      'physics informed neural networks phase field',
      'CRISPR off-target mitigation clinical trials',
      'low-rank adaptation LLM fine-tuning',
    ],
  },
  {
    id: 'library',
    title: 'Research Library',
    sidebarLocation: 'Workspace → Research Library',
    route: '/library',
    actionLabel: 'Open Research Library',
    iconKey: 'library',
    whatIsIt:
      'Your central catalog for managing uploaded PDFs, organizing collections, saving research insights/notes, exporting BibTeX/APA citations, and inspecting extracted pages.',
    whyUseIt:
      'Keeping papers organized by collection and reviewing saved insights makes multi-paper comparison and literature reviews much faster.',
    whereToFind: 'Left sidebar → Workspace → Research Library (route: /library).',
    steps: [
      'Browse your uploaded documents list and filter/search by title or collection.',
      'Create a Research Collection to group papers belonging to the same thesis or project.',
      'Use row action buttons to export BibTeX/APA citations, download the original PDF, inspect extracted pages, or delete a document.',
      'Switch to Saved Papers or Insights & Notes to review and add personal notes.',
    ],
    inputNeeded: 'Optional search text, collection name, or new research insight note.',
    whatHappensOnClick:
      'Citation export copies/generates a formatted reference; Inspect opens the page-by-page extracted text drawer; Delete permanently removes the paper and all linked chunks/analyses after confirmation.',
    expectedOutput:
      'A clean, searchable repository of your papers, collections, formatted citations, and saved research insights.',
    whatNext:
      'Open Paper Analysis (/analysis) for structured breakdowns, or upload more PDFs via My Research (/upload).',
    commonMistakes: [
      'Deleting a document also deletes its extracted chunks, embeddings, and linked analysis — always confirm you have a backup copy if needed.',
      'Looking for the upload dropzone? Uploads live in "My Research" (/upload), right above Research Library in the sidebar.',
    ],
    examples: [
      'Create a collection named "Phase-Field ML" to group related PDFs.',
      'Click "Export BibTeX / APA citation" to copy a formatted reference into your paper draft.',
    ],
  },
  {
    id: 'upload',
    title: 'PDF Upload and Processing',
    sidebarLocation: 'Workspace → My Research',
    route: '/upload',
    actionLabel: 'Open My Research',
    iconKey: 'upload',
    whatIsIt:
      'The ingestion pipeline where you upload PDF research papers and track validation, OCR, text extraction, chunking, embedding generation, and indexing.',
    whyUseIt:
      'AI Analysis, Research Chat, Evidence Explorer, ML Intelligence, Comparison, and Gap Explorer all rely on properly processed PDFs.',
    whereToFind: 'Left sidebar → Workspace → My Research (route: /upload).',
    steps: [
      'Drag and drop up to 8 PDF files into the upload zone (or click to browse your device).',
      'Wait for file validation (magic-byte check, size cap, quota check, and SHA-256 duplicate check).',
      'Large PDFs (> 10 MB) automatically use resumable cloud upload when Google Cloud Storage is connected.',
      'Watch status updates as the system extracts text page by page (with automatic OCR fallback for scanned PDFs), builds overlapping chunks, generates vector embeddings, and runs structured extraction.',
      'Confirm the paper reaches completed status before opening Analysis or Chat.',
    ],
    inputNeeded: 'PDF files only (.pdf / application/pdf), up to 8 per batch, default max 100 MB per file.',
    whatHappensOnClick:
      'Your file is uploaded privately, hashed to prevent duplicates, split into page-numbered chunks, embedded into vectors for semantic search, and queued for structured analysis.',
    expectedOutput:
      'A processed document entry showing file size, page count, completed status, and an "OCR applied" tag if scanned pages were read via OCR.',
    whatNext:
      'Click through to Paper Analysis (/analysis) or Research Chat (/chat) to explore your newly indexed paper.',
    commonMistakes: [
      'Uploading Word (.docx) or PowerPoint files here — My Research accepts PDFs only. Use "File Analyzer" (/doc-analyzer) for spreadsheets or other document types.',
      'Leaving a paper before processing finishes and wondering why Research Chat finds no passages.',
    ],
    warning: 'Scanned PDFs with very blurry images or heavy handwriting may produce imperfect OCR text. Inspect extracted pages in Research Library if anything looks odd.',
    examples: [
      'Upload a single 15-page conference paper to test the full Analysis → Chat → Evidence flow.',
      'Batch-upload 3 related PDFs at once so you can compare them immediately afterward.',
    ],
  },
  {
    id: 'analysis',
    title: 'AI Research Analysis',
    sidebarLocation: 'Research Tools → Paper Analysis',
    route: '/analysis',
    actionLabel: 'Open Paper Analysis',
    iconKey: 'analysis',
    whatIsIt:
      'Structured extraction and simplification for an individual uploaded paper — breaking it into Objectives, Research Questions, Algorithms & Models, Datasets & Benchmarks, Author-Reported Limitations, and Future Directions.',
    whyUseIt:
      'Quickly grasp a complex paper\'s core logic and generate easier explanations at different reading levels before committing to a deep read.',
    whereToFind: 'Left sidebar → Research Tools → Paper Analysis (route: /analysis).',
    steps: [
      'Select any completed paper from the selector.',
      'Review the structured cards: Objectives, Research Questions, Algorithms & Models, Datasets & Benchmarks, Author-Reported Limitations, and Future Research Directions.',
      'Use the simplification controls to request an explanation suited to your experience level.',
      'Click "Save to insights" on useful findings to send them into your Research Library.',
    ],
    inputNeeded: 'A processed PDF paper from your library (and optionally a target simplification level).',
    whatHappensOnClick:
      'When generating a simplification, the backend reads your paper\'s indexed content and builds key takeaways and plain-English explanations tailored to that reading level.',
    expectedOutput:
      'Cleanly grouped structured findings, simplified takeaways, and saved insight entries linked to the paper.',
    whatNext:
      'Move to Research Chat (/chat) for follow-up questions or Evidence Explorer (/evidence-explorer) to inspect exact source pages.',
    commonMistakes: [
      'Treating AI-generated summaries as final truth without verifying critical numbers on the original PDF page.',
      'Opening Paper Analysis before any PDF has finished uploading and processing.',
    ],
    examples: [
      'What is the main objective of this paper?',
      'Explain the methodology in simple English.',
      'What are the major findings?',
      'What limitations are mentioned?',
    ],
  },
  {
    id: 'chat',
    title: 'RAG Research Chat',
    sidebarLocation: 'Research Tools → Research Chat',
    route: '/chat',
    actionLabel: 'Open Research Chat',
    iconKey: 'chat',
    whatIsIt:
      'A Retrieval-Augmented Generation (RAG) chat interface that answers your questions using only indexed passages from your uploaded papers, citing exact pages and sections.',
    whyUseIt:
      'Unlike a generic chatbot, it stays anchored to your own documents, warns you when evidence is weak, and lets you verify where every claim came from.',
    whereToFind: 'Left sidebar → Research Tools → Research Chat (route: /chat).',
    steps: [
      'Select the paper(s) you want to ask about (or search across your library).',
      'If prompted, click the option to upgrade an older paper to the section-aware RAG v2 index for better citation quality.',
      'Type a clear question and press Enter (Shift+Enter inserts a new line).',
      'Read the response and click inline citations to inspect the exact source excerpt and page.',
    ],
    inputNeeded: 'A specific question about your selected indexed paper(s). You can also choose a preferred language.',
    whatHappensOnClick:
      'NAROKA MIND runs hybrid search (meaning + keyword + full-text ranking) over your document chunks, sends the top passages to the AI model, validates citation numbers, and displays the answer with clickable evidence.',
    expectedOutput:
      'A grounded, cited answer referencing your actual PDFs — or an honest notice if your papers do not contain enough evidence to answer.',
    whatNext:
      'Use Evidence Explorer (/evidence-explorer) to verify passages side by side, or save key answers to your notes.',
    commonMistakes: [
      'Asking questions about topics completely outside your uploaded papers (the chat will intentionally abstain rather than guess).',
      'Asking overly vague one-word prompts like "explain" without naming the method, section, or metric you care about.',
    ],
    examples: [
      'Which algorithm is used?',
      'What dataset was used?',
      'Explain the experimental results.',
      'What future work is suggested?',
    ],
  },
  {
    id: 'evidence',
    title: 'Evidence Explorer',
    sidebarLocation: 'Research Tools → Evidence Explorer',
    route: '/evidence-explorer',
    actionLabel: 'Open Evidence Explorer',
    iconKey: 'evidence',
    whatIsIt:
      'Your verification workspace with 5 tabs: Evidence Search (fast semantic passage search + grounded summary), Claims, Cross-Paper Synthesis, Research Gaps, and Evidence Graph.',
    whyUseIt:
      'Proves whether a claim is actually supported by text in your PDFs, flags weak evidence or unverified numbers, and lets you jump directly to the source PDF page.',
    whereToFind: 'Left sidebar → Research Tools → Evidence Explorer (route: /evidence-explorer).',
    steps: [
      'Start on the default "Evidence Search" tab.',
      'Optionally filter by a single paper or keep "All papers" selected.',
      'Enter a claim, method, metric, or question and click "Search Evidence" (click "Cancel" anytime to abort).',
      'Inspect the timing/backend strip, the clearly separated "AI-Synthesized Answer", and the "Verified Retrieved Evidence" cards below it.',
      'Click "Open Page" on any evidence card to open the extracted page drawer with highlighted excerpts.',
      'Switch to Claims, Cross-Paper Synthesis, Research Gaps, or Evidence Graph for deeper verification runs.',
    ],
    inputNeeded: 'A search phrase or research question (at least 2 characters), plus optional paper scope.',
    whatHappensOnClick:
      'Hybrid retrieval searches your indexed `pgvector` chunks strictly scoped to your account, removes duplicate passages, checks whether evidence is strong enough (abstaining if unrelated), synthesizes a grounded answer, and strips invalid citations.',
    expectedOutput:
      'Ranked passages showing `[SOURCE N]`, document title, page number, section name, match %, `Cited` badge, and an AI answer flagged as `Evidence-Backed` or `Insufficient Evidence`.',
    whatNext:
      'Save synthesized gaps to Research Gap Explorer (/gaps) or inspect technical ML claims in DL & ML Intelligence (/ml-intelligence).',
    commonMistakes: [
      'Expecting pre-populated rows on the Claims tab before running Evidence Verification inside a paper — use the default Evidence Search tab to search indexed PDFs immediately.',
      'Ignoring an amber "Insufficient Evidence" or "Unverified numeric figure" banner — always verify against the original page.',
    ],
    examples: [
      'Find evidence supporting the main research findings.',
      'Show the passages discussing the methodology.',
      'Find the limitations mentioned in this paper.',
    ],
  },
  {
    id: 'web',
    title: 'Live Web Search',
    sidebarLocation: 'Research Tools → Live Web Search',
    route: '/web-search',
    actionLabel: 'Open Live Web Search',
    iconKey: 'web',
    whatIsIt:
      'Fast multi-provider live research search pulling verified results in parallel from arXiv, OpenAlex, PubMed, and Wikipedia, paired with a concise grounded synthesis and Firestore-synced saved notes.',
    whyUseIt:
      'Check recent papers, benchmarks, definitions, or background topics outside your uploaded library without leaving NAROKA MIND.',
    whereToFind: 'Left sidebar → Research Tools → Live Web Search (route: /web-search).',
    steps: [
      'Choose a search focus mode: General, Academic, Recent News, or Benchmarks.',
      'Type your query and click "Search Web" (click "Cancel" to stop an in-flight request).',
      'Check the latency & provider status strip to see how many real sources each provider returned.',
      'Review the grounded Markdown summary and verify details in the source cards (provider label, domain, publication date, snippet, and external link).',
      'Click "Save to Library" to store the report in your synced Saved Search Notes list.',
    ],
    inputNeeded: 'A search query (at least 2 characters) and focus filter.',
    whatHappensOnClick:
      'Queries arXiv, OpenAlex, PubMed, and Wikipedia in parallel with fast timeouts, deduplicates URLs/DOIs/titles, synthesizes a grounded summary with verified `[SOURCE N]` markers, and caches repeated queries for 5 minutes.',
    expectedOutput:
      'A grounded summary plus clickable source cards with real URLs, domains, snippets, and retrieval timestamps. If AI summary fails, verified source cards are still displayed.',
    whatNext:
      'Open interesting academic source links to download PDFs you want to upload into My Research (/upload).',
    commonMistakes: [
      'Expecting private uploaded PDFs to appear here — Live Web Search queries external public sources only; use Evidence Explorer for your uploaded library.',
      'Writing long multi-sentence prompts instead of concise keywords can reduce results from arXiv, OpenAlex, and PubMed.',
    ],
    warning:
      'Gemini\'s built-in Google Search grounding tool can hit quota exhaustion (HTTP 429) on free-tier API keys. NAROKA MIND automatically uses independent verified providers (arXiv, OpenAlex, PubMed, Wikipedia) so Live Web Search continues working without relying on Google grounding.',
    examples: [
      'physics informed neural networks',
      'CRISPR gene editing clinical progress',
      'LLM evaluation benchmarks MMLU GSM8K',
    ],
  },
  {
    id: 'ml',
    title: 'Deep Learning & ML Intelligence',
    sidebarLocation: 'Intelligence → DL & ML Intelligence',
    route: '/ml-intelligence',
    actionLabel: 'Open DL & ML Intelligence',
    iconKey: 'ml',
    whatIsIt:
      'A specialized workspace for inspecting machine learning and deep learning papers across 8 dedicated tabs: Architectures, Algorithms, Datasets, Hyperparameters, Experiments & Metrics, Compare Models, Reproducibility, and AI Explainer.',
    whyUseIt:
      'General summaries often gloss over learning rates, layer configs, baselines, and evaluation metrics. This module extracts and organizes them cleanly.',
    whereToFind: 'Left sidebar → Intelligence → DL & ML Intelligence (route: /ml-intelligence).',
    steps: [
      'Open DL & ML Intelligence and select a paper from your library.',
      'Run or load the paper\'s ML/DL profile if it has not been extracted yet.',
      'Browse tabs for Architectures, Algorithms, Datasets, Hyperparameters, and Experiments & Metrics.',
      'Use Compare Models to review model tradeoffs, Reproducibility to inspect missing implementation details, and AI Explainer to ask technical questions.',
    ],
    inputNeeded: 'A processed research paper from your library (plus optional question in AI Explainer).',
    whatHappensOnClick:
      'Extracts structured ML/DL metadata from your indexed paper text and flags unsupported warnings if a claim lacks clear backing.',
    expectedOutput:
      'Organized technical tables and panels covering model design, hyperparameters, datasets, experimental results, and reproducibility notes.',
    whatNext:
      'Send multiple papers to Paper Comparison (/compare) to compare architectures and datasets side by side.',
    commonMistakes: [
      'Expecting hyperparameters on non-ML papers (for example, clinical case studies without training code).',
      'Ignoring unsupported-claim warnings inside AI Explainer.',
    ],
    examples: [
      'Identify the model architecture.',
      'Extract the hyperparameters.',
      'Explain the evaluation metrics.',
    ],
  },
  {
    id: 'compare',
    title: 'Research Paper Comparison',
    sidebarLocation: 'Research Tools → Paper Comparison',
    route: '/compare',
    actionLabel: 'Open Paper Comparison',
    iconKey: 'compare',
    whatIsIt:
      'Side-by-side comparison across 2 or more analyzed papers to highlight similarities, differences, methodologies, datasets, findings, and limitations.',
    whyUseIt:
      'Quickly spot why two papers reached different conclusions or which approach best fits your research goal.',
    whereToFind: 'Left sidebar → Research Tools → Paper Comparison (route: /compare).',
    steps: [
      'Confirm you have at least 2 analyzed papers in your library.',
      'Select the papers you want to compare.',
      'Click the compare action to generate a structured comparison report.',
      'Review the comparison matrix and use "Verify Comparison Report" once you have checked the key points (or delete old reports).',
    ],
    inputNeeded: 'At least 2 processed/analyzed papers selected from your library.',
    whatHappensOnClick:
      'Pulls structured analysis and retrieved evidence from each selected paper and aligns them across shared comparison dimensions.',
    expectedOutput:
      'A saved comparison report showing side-by-side strengths, datasets, algorithms, results, and methodological differences.',
    whatNext:
      'Use Research Gap Explorer (/gaps) to identify missing experiments across the compared studies, then draft a Literature Review (/workspace?tab=review).',
    commonMistakes: [
      'Trying to run a comparison with fewer than 2 analyzed papers.',
      'Comparing papers from completely unrelated fields and treating differing metrics as contradictions.',
    ],
    examples: [
      'Compare the methodologies of these papers.',
      'Which datasets are used?',
      'What are the differences in their findings?',
    ],
  },
  {
    id: 'gaps',
    title: 'Research Gap Explorer',
    sidebarLocation: 'Research Tools → Research Gap Explorer',
    route: '/gaps',
    actionLabel: 'Open Research Gap Explorer',
    iconKey: 'gaps',
    whatIsIt:
      'A structured gap tracker that classifies every candidate research gap into three transparent categories: Author-Reported, Evidence-Supported, and AI Hypotheses.',
    whyUseIt:
      'Helps students and researchers distinguish real limitations explicitly stated by authors from speculative ideas that need human validation.',
    whereToFind: 'Left sidebar → Research Tools → Research Gap Explorer (route: /gaps).',
    steps: [
      'Open Research Gap Explorer after analyzing at least one paper (or saving gaps from Cross-Paper Synthesis in Evidence Explorer).',
      'Use the filter buttons: All, Author-Reported, Evidence-Supported, and AI Hypotheses.',
      'Read each gap\'s description, linked evidence, and category label carefully.',
      'Click "Mark Research Gap as Human Verified" on gaps you validate yourself, or delete irrelevant entries.',
    ],
    inputNeeded: 'Analyzed papers in your library (optional category filter).',
    whatHappensOnClick:
      'Filters gaps instantly by epistemic type; verifying saves your human review status in the database.',
    expectedOutput:
      'A categorized list of open questions, limitations, and potential future research directions with clear provenance.',
    whatNext:
      'Move validated gaps into Research Studio (/workspace?tab=review) or Agent Intelligence (/agents) to outline a new research proposal or review.',
    commonMistakes: [
      'Presenting an "AI Hypothesis" gap as a confirmed fact without verifying it against the source papers first.',
    ],
    examples: [
      'Filter by Author-Reported to find limitations directly admitted in your PDFs.',
      'Filter by Evidence-Supported to inspect gaps backed by cross-paper comparisons.',
    ],
  },
  {
    id: 'review',
    title: 'Literature Review Generator',
    sidebarLocation: 'Workspace → Research Studio → Literature Review',
    route: '/workspace?tab=review',
    actionLabel: 'Open Literature Review',
    iconKey: 'review',
    whatIsIt:
      'Built inside Research Studio (/workspace), this module organizes findings across your selected papers into a structured Literature Review draft alongside Projects & Collab, Smart Library, Notes & Annotations, Citations, Writing Studio, and Timeline & Search.',
    whyUseIt:
      'Moves you smoothly from scattered PDF notes to an organized, citation-backed draft with database autosave, version history, and multi-format export.',
    whereToFind: 'Left sidebar → Workspace → Research Studio → Literature Review tab (route: /workspace?tab=review). For the 4-stage multi-agent article pipeline (Researcher → Evidence Validator → Writer → Critic), also see Research Tools → Article Generator (/article-generator).',
    steps: [
      'Open Research Studio and switch to the "Literature Review" tab.',
      'Provide a title/topic and select the papers you want to synthesize.',
      'Generate the structured review outline and draft sections.',
      'Edit and polish inside the "Writing Studio" tab (which supports database autosave and version history).',
      'Export your finished draft as PDF, DOCX, Markdown, TXT, BibTeX, or RIS.',
    ],
    inputNeeded: 'Review topic/title and papers from your Research Library.',
    whatHappensOnClick:
      'Gathers extracted findings, methodologies, limitations, and citations from your papers and structures them into coherent literature review sections.',
    expectedOutput:
      'A saved, editable literature review document linked to your project with exportable references.',
    whatNext:
      'If you want automated claim validation and critic feedback on a longer article, try Article Generator (/article-generator).',
    commonMistakes: [
      'Skipping citation verification before exporting a final submission PDF or DOCX.',
      'Drafting before your core papers have finished processing in My Research.',
    ],
    examples: [
      'Synthesize methodologies and limitations from 3 uploaded papers into a Literature Review.',
      'Export citations as BibTeX or RIS for Overleaf, Zotero, or Mendeley.',
    ],
  },
  {
    id: 'agent',
    title: 'Autonomous Research Agent',
    sidebarLocation: 'Intelligence → Agent Intelligence',
    route: '/agents',
    actionLabel: 'Open Agent Intelligence',
    iconKey: 'agent',
    whatIsIt:
      'A multi-step workflow orchestrator where you give a high-level research goal and inspect step-by-step agent execution, results, and saved task runs.',
    whyUseIt:
      'Automates multi-stage research tasks (such as pulling gaps and drafting outlines) while keeping logs transparent so you can review or delete runs anytime.',
    whereToFind: 'Left sidebar → Intelligence → Agent Intelligence (route: /agents).',
    steps: [
      'Open Agent Intelligence in the Intelligence section of the sidebar.',
      'Enter a focused research objective or select a starter prompt.',
      'Launch the agent workflow and monitor progress across its steps.',
      'Inspect the final synthesized output and supporting findings.',
      'Delete finished tasks you no longer need from your task history.',
    ],
    inputNeeded: 'A clear, goal-oriented prompt (for example, identifying evidence-supported gaps and outlining an introduction).',
    whatHappensOnClick:
      'Plans and executes structured sub-tasks using your workspace tools and AI backend, storing execution status and outputs in your account.',
    expectedOutput:
      'A structured task run showing intermediate steps, synthesized output, and status.',
    whatNext:
      'Review generated claims in Evidence Explorer (/evidence-explorer) and move approved drafts into Research Studio (/workspace).',
    commonMistakes: [
      'Giving an overly broad prompt without mentioning your goal or whether to use your uploaded papers.',
      'Expecting instant answers on long multi-step runs — allow a moment for all steps to complete.',
    ],
    examples: [
      'Identify evidence-supported research gaps and author-reported limitations, then draft an introduction outline.',
      'Compare key methodologies across my indexed papers and summarize open questions.',
    ],
  },
  {
    id: 'mcp',
    title: 'MCP Integration (Optional Subsystem)',
    sidebarLocation: 'Standalone Python package (mcp_agent/)',
    route: '/integrations',
    actionLabel: 'View Discovery & APIs',
    iconKey: 'mcp',
    isStandalone: true,
    whatIsIt:
      'An isolated, optional Model Context Protocol (MCP) Python subsystem included in the repository (`mcp_agent/`). It exposes 13 research/analysis/library tools via FastMCP and a separate Streamlit chat UI backed by its own SQLite database (`mcp_agent/database/research.db`).',
    whyUseIt:
      'Developers and power users can experiment with dynamic MCP tool discovery and approval-gated write operations (`update_paper_metadata`, `delete_saved_paper`) completely isolated from the main web app.',
    whereToFind:
      'There is NO separate MCP page inside the web sidebar. It runs separately from the `mcp_agent/` directory (`server.py`, `agent.py`, `app.py`, `README.md`).',
    steps: [
      'Locate the `mcp_agent/` folder in the repository (outside the React web app).',
      'Install its isolated Python dependencies from `mcp_agent/requirements.txt` (requires Python with `mcp<2`, `pydantic`, `streamlit`, `google-genai`).',
      'Follow `mcp_agent/README.md` to start the FastMCP server (`server.py`) and optional Streamlit interface (`app.py`).',
      'When invoking destructive tools (`update_paper_metadata`, `delete_saved_paper`), explicitly approve (`YES`) or deny (`NO`) the safety gate dialog.',
    ],
    inputNeeded: 'Python runtime, isolated dependencies, and natural-language research prompts in the Streamlit client.',
    whatHappensOnClick:
      'The MCP client dynamically discovers all 13 registered tools via `session.list_tools()`, executes read-only tools directly, and pauses for human YES/NO approval before mutating the isolated SQLite DB.',
    expectedOutput:
      'Tool execution traces, structured results from the isolated SQLite library, and approval audit entries in `approval_logs`.',
    whatNext:
      'For everyday PDF research in the browser, stay inside the main NAROKA MIND web app (My Research, Analysis, Chat, and Evidence Explorer).',
    commonMistakes: [
      'Looking for an MCP button inside the web sidebar — `mcp_agent/` is an optional standalone Python CLI/Streamlit package.',
      'Expecting papers uploaded in the web app to appear automatically inside the isolated SQLite MCP database.',
    ],
    warning:
      'The MCP subsystem uses its own isolated SQLite database seeded with sample papers — it does NOT read or modify your main PostgreSQL library or Firebase account.',
    examples: [
      'Use `search_research_papers` and `retrieve_paper_chunks` via the MCP server.',
      'Test approval gating with `update_paper_metadata` (writes require explicit YES).',
    ],
  },
  {
    id: 'settings',
    title: 'Profile & Settings',
    sidebarLocation: 'Preferences → Profile & Settings',
    route: '/settings',
    actionLabel: 'Open Profile & Settings',
    iconKey: 'settings',
    whatIsIt:
      'Account preferences for theme (Light / Dark / System), default language and script preferences, export settings, and privacy/data controls including Delete All Research Data.',
    whyUseIt:
      'Tailor readability, multilingual output defaults (including Romanized scripts where supported), and maintain full control over your saved data.',
    whereToFind: 'Left sidebar → Preferences → Profile & Settings (route: /settings).',
    steps: [
      'Open Profile & Settings under Preferences in the left sidebar.',
      'Choose your preferred visual theme and default language/script settings.',
      'Save any changed preferences.',
      'If you ever need a full reset, use the destructive "Delete All Research Data" action carefully after confirming.',
    ],
    inputNeeded: 'Theme selection, preferred language/script defaults, or confirmation on data deletion.',
    whatHappensOnClick:
      'Theme updates immediately across all pages; language defaults apply to supported tools such as UnderstandX AI and Research Chat; Delete All Research Data permanently removes your papers, chunks, and analyses.',
    expectedOutput:
      'Updated personal preferences saved to your profile.',
    whatNext:
      'Return to Overview (/) or check Help & Support (/help) anytime you need workflow guidance.',
    commonMistakes: [
      'Forgetting that "Delete All Research Data" permanently wipes your papers, chunks, and analyses — export anything you want to keep first.',
      'Checking Profile & Settings when you want to restart the beginner checklist — use the "Restart Onboarding" button at the top of Help & Support (/help).',
    ],
    warning:
      '"Delete All Research Data" is irreversible. Download any PDFs and export citations you want to keep before confirming.',
    examples: [
      'Switch between Dark, Light, and System themes for long reading sessions.',
      'Set your default language preference for UnderstandX AI explanations.',
    ],
  },
];

export const PRACTICAL_EXAMPLES: ExampleGroup[] = [
  {
    id: 'ex-analysis',
    moduleTitle: 'Research Analysis',
    route: '/analysis',
    actionLabel: 'Open Paper Analysis',
    description: 'Use these prompts and focus areas when reviewing an analyzed paper.',
    prompts: [
      'What is the main objective of this paper?',
      'Explain the methodology in simple English.',
      'What are the major findings?',
      'What limitations are mentioned?',
    ],
  },
  {
    id: 'ex-chat',
    moduleTitle: 'Research Chat',
    route: '/chat',
    actionLabel: 'Open Research Chat',
    description: 'Copy and paste directly into RAG Research Chat after selecting your paper.',
    prompts: [
      'Which algorithm is used?',
      'What dataset was used?',
      'Explain the experimental results.',
      'What future work is suggested?',
    ],
  },
  {
    id: 'ex-evidence',
    moduleTitle: 'Evidence Explorer',
    route: '/evidence-explorer',
    actionLabel: 'Open Evidence Explorer',
    description: 'Run inside the default Evidence Search tab to inspect exact supporting passages.',
    prompts: [
      'Find evidence supporting the main research findings.',
      'Show the passages discussing the methodology.',
      'Find the limitations mentioned in this paper.',
    ],
  },
  {
    id: 'ex-ml',
    moduleTitle: 'ML Intelligence',
    route: '/ml-intelligence',
    actionLabel: 'Open DL & ML Intelligence',
    description: 'Great checks inside the ML Intelligence tabs and AI Explainer.',
    prompts: [
      'Identify the model architecture.',
      'Extract the hyperparameters.',
      'Explain the evaluation metrics.',
    ],
  },
  {
    id: 'ex-compare',
    moduleTitle: 'Comparison',
    route: '/compare',
    actionLabel: 'Open Paper Comparison',
    description: 'Select 2 or more analyzed papers to answer these cross-paper questions.',
    prompts: [
      'Compare the methodologies of these papers.',
      'Which datasets are used?',
      'What are the differences in their findings?',
    ],
  },
];

export const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-1',
    category: 'Getting Started',
    question: 'What is the fastest way to get started as a first-time user?',
    answer:
      'Go to My Research (/upload), upload one PDF research paper, wait until processing completes, then open Paper Analysis (/analysis) for a quick overview, Research Chat (/chat) to ask questions, and Evidence Explorer (/evidence-explorer) to verify exact page passages.',
  },
  {
    id: 'faq-2',
    category: 'Documents & Upload',
    question: 'What file types and sizes are supported for paper upload?',
    answer:
      'My Research (/upload) accepts PDF files (.pdf / application/pdf) only — up to 8 files per batch and up to the configured per-file limit (default 100 MB per PDF). Duplicate files are detected using SHA-256 hashing. For spreadsheets or other non-PDF formats, use File Analyzer (/doc-analyzer).',
  },
  {
    id: 'faq-3',
    category: 'Documents & Upload',
    question: 'Can NAROKA MIND read scanned image PDFs?',
    answer:
      'Yes. During processing, pages without selectable text automatically fall back to OCR (Optical Character Recognition). When OCR runs on a paper, an "OCR applied" label appears in your upload status.',
  },
  {
    id: 'faq-4',
    category: 'Accuracy & Citations',
    question: 'Why did Research Chat or Evidence Explorer say "Insufficient Evidence"?',
    answer:
      'By design, NAROKA MIND refuses to invent answers when your uploaded papers do not contain strong supporting passages for your question. Try rephrasing with terms used in the paper, check whether the paper finished processing, or upload a paper that covers the topic.',
  },
  {
    id: 'faq-5',
    category: 'Live Web Search',
    question: 'Why does Live Web Search use arXiv, OpenAlex, PubMed, and Wikipedia instead of only Google Search?',
    answer:
      'Gemini\'s built-in Google Search grounding tool can return HTTP 429 quota-exhaustion errors on free-tier API keys. Querying arXiv, OpenAlex, PubMed, and Wikipedia directly in parallel keeps Live Web Search fast (~1–4 seconds), reliable, and backed by verifiable source URLs.',
  },
  {
    id: 'faq-6',
    category: 'Privacy & Data',
    question: 'Can other users see my uploaded PDFs or chat history?',
    answer:
      'No. All uploaded documents, extracted chunks, vector embeddings, analyses, comparisons, and chats are strictly scoped to your authenticated Google account on the server.',
  },
  {
    id: 'faq-7',
    category: 'Integrations',
    question: 'Where is the MCP Integration page?',
    answer:
      'There is no MCP page inside the web sidebar. The MCP Integration lives as a standalone, optional Python subsystem in the `mcp_agent/` repository folder with its own isolated SQLite database and Streamlit UI.',
  },
  {
    id: 'faq-8',
    category: 'Support',
    question: 'How do I contact support or report an issue?',
    answer:
      'This deployment does not currently register a public support email inbox. For live status checks, open Discovery & APIs → Service Health (/integrations), Performance & Evaluation (/performance), or the Contact notice (/contact).',
  },
];

export const TROUBLESHOOTING_ITEMS: TroubleshootingItem[] = [
  {
    id: 'ts-upload',
    title: 'PDF upload failures',
    symptom: 'File is rejected, skipped, or upload stops before completing.',
    owner: 'both',
    userActions: [
      'Confirm the file is a valid .pdf (not a renamed Word doc, web page, or password-protected/corrupted file).',
      'Check that the file size is within the displayed per-file MB limit and upload no more than 8 files per batch.',
      'Check your internet connection and retry if a large file timed out.',
    ],
    backendActions: [
      'If uploads fail with storage errors across all PDFs, the operator should inspect storage quota, disk permissions, or `GCS_BUCKET_NAME` configuration on the server.',
    ],
    relatedRoute: '/upload',
    relatedLabel: 'Open My Research',
  },
  {
    id: 'ts-processing',
    title: 'Document processing failures',
    symptom: 'A PDF stays stuck, fails extraction, or shows missing pages.',
    owner: 'both',
    userActions: [
      'Wait briefly on large or scanned PDFs — OCR and vector embedding take longer than plain-text PDFs.',
      'Verify the PDF is readable on your own computer and not encrypted with a password.',
      'Try re-uploading a cleaner, non-encrypted export of the PDF.',
    ],
    backendActions: [
      'If multiple PDFs stall or fail during embedding/extraction, an administrator should inspect server logs, PostgreSQL connectivity, and Gemini API quota in Performance & Evaluation (/performance).',
    ],
    relatedRoute: '/performance',
    relatedLabel: 'Open Performance',
  },
  {
    id: 'ts-no-papers',
    title: 'No papers found',
    symptom: 'Discovery & APIs or Live Web Search returns 0 matching papers.',
    owner: 'user',
    userActions: [
      'Shorten your query to 2–5 core technical keywords instead of a full sentence.',
      'Check for typos, remove very restrictive terms, or switch the focus tab (e.g., from Recent News to Academic or General).',
      'Verify external provider statuses in the response badge strip or Discovery & APIs → Service Health.',
    ],
    backendActions: [
      'If every provider reports `timeout` or `error` simultaneously, the operator should verify outbound network access and rate limits from the server.',
    ],
    relatedRoute: '/integrations',
    relatedLabel: 'Open Service Health',
  },
  {
    id: 'ts-chat-no-ev',
    title: 'Research Chat returning no evidence',
    symptom: 'Chat abstains or says no indexed passages matched your question.',
    owner: 'user',
    userActions: [
      'Confirm at least one paper has completed processing in My Research (/upload).',
      'Check which paper(s) are currently selected in Research Chat — widen your scope to all papers if unsure.',
      'Rephrase your question using terminology found in the paper (e.g., model name, dataset name, or section title).',
      'If an older paper offers an upgrade button to RAG v2, run it for improved section-aware retrieval.',
    ],
    backendActions: [
      'If indexed papers still return 0 chunks across every query, an administrator should verify `embeddingCoveragePct` and `pgvector` health on `/api/health` or Performance & Evaluation.',
    ],
    relatedRoute: '/chat',
    relatedLabel: 'Open Research Chat',
  },
  {
    id: 'ts-evidence-err',
    title: 'Evidence Explorer errors',
    symptom: 'Evidence Search fails to load, times out, or Claims tab appears empty.',
    owner: 'both',
    userActions: [
      'Note that the Claims tab only fills after running Evidence Verification inside a paper — use the default Evidence Search tab to search indexed PDFs immediately.',
      'Click "Retry" on the inline error banner or click "Cancel" and submit a shorter query.',
      'Refresh the page if your browser tab was idle for a long time.',
    ],
    backendActions: [
      'Persistent 500 errors or database disconnects require backend inspection of PostgreSQL connectivity and API error logs.',
    ],
    relatedRoute: '/evidence-explorer',
    relatedLabel: 'Open Evidence Explorer',
  },
  {
    id: 'ts-web-quota',
    title: 'Live Web Search quota exhaustion',
    symptom: 'Message mentioning HTTP 429 quota limits or unavailable AI summary.',
    owner: 'backend',
    userActions: [
      'Continue reviewing the verified source cards shown below the notice — arXiv, OpenAlex, PubMed, and Wikipedia results still load even when AI synthesis is unavailable.',
      'Wait briefly before retrying if you sent many searches in a row.',
    ],
    backendActions: [
      'Gemini\'s `google_search` grounding tool requires a billed/paid tier key when free-tier daily quota is exhausted (HTTP 429). An administrator must upgrade the `GEMINI_API_KEY` billing plan (or configure another web search API provider) for full Google grounding.',
    ],
    relatedRoute: '/web-search',
    relatedLabel: 'Open Live Web Search',
  },
  {
    id: 'ts-missing-citations',
    title: 'Missing citations',
    symptom: 'An answer shows fewer `[SOURCE N]` markers or a notice that invalid citations were removed.',
    owner: 'both',
    userActions: [
      'Inspect the Verified Retrieved Evidence / source cards directly below the answer to view exact titles, page numbers, and URLs.',
      'Ask a narrower question pointing to a single section, metric, or method so retrieval pulls tighter evidence.',
    ],
    backendActions: [
      'Invalid citation markers are intentionally stripped by backend safety guardrails to prevent invented references. If this happens frequently, an administrator can inspect retrieval quality in Performance & Evaluation.',
    ],
    relatedRoute: '/evidence-explorer',
    relatedLabel: 'Open Evidence Explorer',
  },
  {
    id: 'ts-auth',
    title: 'Authentication issues',
    symptom: 'HTTP 401 errors, failed profile load, or being redirected to sign in.',
    owner: 'both',
    userActions: [
      'Refresh the page to renew your Firebase sign-in token.',
      'Sign out and sign back in with the same Google account that owns your research library.',
      'Confirm browser cookies/storage are enabled and no extension is blocking auth requests.',
    ],
    backendActions: [
      'If sign-in fails for all users or profile requests return HTML instead of JSON, the administrator should check Firebase Auth configuration, authorized domains, and Express server health.',
    ],
    relatedRoute: '/settings',
    relatedLabel: 'Open Profile & Settings',
  },
  {
    id: 'ts-timeout',
    title: 'AI service timeouts',
    symptom: 'A request takes too long, gets canceled, or shows a temporary unavailability notice.',
    owner: 'both',
    userActions: [
      'Use the Cancel button and retry with a shorter, more focused question or smaller paper selection.',
      'Avoid running many heavy AI tasks (Synthesis, Analysis, Comparison) simultaneously.',
    ],
    backendActions: [
      'Repeated timeouts indicate upstream model latency, rate limits, or circuit-breaker cooldowns. An administrator should review `modelCooldowns` and `circuitBreaker` state in Service Health / Performance & Evaluation.',
    ],
    relatedRoute: '/performance',
    relatedLabel: 'Open Performance',
  },
];
