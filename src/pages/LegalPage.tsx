import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Mail, ShieldCheck, Trash2, FileText, AlertTriangle } from 'lucide-react';
import { BrandLogo, Button, Panel } from '../components/ui.tsx';

export type LegalDocKey = 'privacy' | 'terms' | 'data-deletion' | 'ai-disclosure' | 'contact';

interface LegalSection {
  heading: string;
  body: string[];
}

const LEGAL_DOCS: Record<
  LegalDocKey,
  {
    badge: string;
    title: string;
    summary: string;
    icon: typeof ShieldCheck;
    sections: LegalSection[];
  }
> = {
  privacy: {
    badge: 'Privacy & Data Retention',
    title: 'Privacy Policy',
    summary:
      'How NAROKA MIND handles your account, uploaded research papers, extracted text, and AI processing requests. Draft policy — review with qualified legal counsel prior to public commercial launch.',
    icon: ShieldCheck,
    sections: [
      {
        heading: '1. Information Processed',
        body: [
          'Account identity (email address, display name, profile photo URL, and authentication user ID) provided through Firebase Authentication.',
          'Research content you explicitly upload or create: PDF documents, extracted page text, analyses, RAG chunks, notes, comparisons, projects, writing drafts, and saved insights.',
          'Basic operational telemetry (request latency, status codes, error categories, and request IDs) used for reliability monitoring.',
        ],
      },
      {
        heading: '2. Data Isolation & Storage',
        body: [
          'Application records are scoped to your authenticated user ID inside PostgreSQL. Private API routes require a valid Firebase ID token and return private, non-cacheable responses (Cache-Control: no-store).',
          'Uploaded PDFs are stored privately (Google Cloud Storage with signed URLs when configured, or local disk fallback in development environments) and are never exposed publicly or cached by the service worker.',
        ],
      },
      {
        heading: '3. Third-Party AI & Scholarly Processing',
        body: [
          'When you request paper analysis, RAG chat, simplification, translation, or writing assistance, relevant text excerpts are transmitted server-side to configured AI models (Gemini API). API keys remain strictly server-side.',
          'Optional literature discovery queries contact public scholarly APIs (Crossref, OpenAlex, Semantic Scholar, PubMed/NCBI, arXiv, DOAJ) with search terms you submit.',
        ],
      },
      {
        heading: '4. Data Retention & Operator Review',
        body: [
          'Your research data remains stored in your workspace until you delete individual documents, clear account data in Settings, or request deletion from the service operator.',
          'Before public launch, the deploying operator must confirm jurisdiction-specific retention periods, cookie/GDPR/CCPA notices, data processing agreements, and legal entity contact details.',
        ],
      },
    ],
  },
  terms: {
    badge: 'Terms of Use',
    title: 'Terms of Service',
    summary:
      'Baseline terms governing access to NAROKA MIND. Draft template — requires review by qualified legal counsel and insertion of governing law and operator details before commercial launch.',
    icon: FileText,
    sections: [
      {
        heading: '1. Acceptable Use & Copyright',
        body: [
          'Only upload documents and PDFs you own or have lawful permission to process and analyze.',
          'Do not attempt to bypass authentication, probe other users’ data, abuse API rate limits, or use the platform for unlawful activity.',
        ],
      },
      {
        heading: '2. AI-Assisted Research Output',
        body: [
          'NAROKA MIND provides AI-assisted analysis, citations, comparisons, and learning aids. Outputs may contain inaccuracies or omissions and do not constitute legal, medical, clinical, or certified academic advice.',
          'You remain responsible for verifying scientific claims, statistics, citations, and conclusions against primary source documents.',
        ],
      },
      {
        heading: '3. Service Availability',
        body: [
          'Features involving uploads, AI processing, literature search, and cloud synchronization require an active internet connection. Availability may vary due to maintenance, upstream AI quotas, or network conditions.',
        ],
      },
      {
        heading: '4. Governing Entity Notice',
        body: [
          'No registered company name, certification, or compliance seal is claimed by this draft template. The deploying operator must insert legal entity details, jurisdiction, and dispute resolution terms prior to public release.',
        ],
      },
    ],
  },
  'data-deletion': {
    badge: 'User Control',
    title: 'Data Deletion Policy',
    summary:
      'You control your research workspace data. Learn how account data, PDFs, and derived records can be exported or removed.',
    icon: Trash2,
    sections: [
      {
        heading: '1. Self-Service Export & Deletion',
        body: [
          'Signed-in users can export workspace data and permanently delete uploaded research data directly from Profile & Settings (/settings).',
          'Deleting account data removes owned documents, extracted pages, chunks, analyses, comparisons, research gaps, conversations, learning records, saved insights, and associated stored PDF files after database commit.',
        ],
      },
      {
        heading: '2. Backup & Operational Log Retention',
        body: [
          'Database backups and anonymized operational telemetry may persist for the operator’s configured backup retention window before automatic expiration.',
        ],
      },
      {
        heading: '3. Complete Auth Account Removal',
        body: [
          'To delete your underlying authentication identity if not automated in your deployment environment, contact the service operator using the Contact page.',
        ],
      },
    ],
  },
  'ai-disclosure': {
    badge: 'Responsible AI',
    title: 'AI Limitations & Verification Disclosure',
    summary:
      'NAROKA MIND separates AI-generated drafts from human-verified research so scholars can evaluate evidence transparently.',
    icon: AlertTriangle,
    sections: [
      {
        heading: '1. Probabilistic Nature of AI',
        body: [
          'Summaries, extracted methodologies, research gap suggestions, comparisons, translations, and agent syntheses are generated by large language models and can contain hallucinations, missing caveats, or OCR errors.',
        ],
      },
      {
        heading: '2. Human-in-the-Loop Statuses',
        body: [
          'Analyses and research gaps carry explicit review states (AI Generated, Reviewed, Human Approved). Always inspect linked page excerpts before citing or publishing findings.',
        ],
      },
      {
        heading: '3. Domain Safety Notice',
        body: [
          'Do not rely solely on AI-generated outputs for clinical diagnosis, medical treatment, legal rulings, safety-critical engineering, or high-stakes regulatory decisions.',
        ],
      },
    ],
  },
  contact: {
    badge: 'Support & Operator Contact',
    title: 'Contact & Support',
    summary:
      'How to reach the NAROKA MIND deployment operator for technical support, privacy inquiries, or data deletion requests.',
    icon: Mail,
    sections: [
      {
        heading: 'Operator Contact Configuration Required',
        body: [
          'This deployment has not yet registered a public company support inbox, mailing address, or legal representative.',
          'Before public launch, the deploying operator should replace this notice with a monitored support email (e.g., support@yourdomain.com), privacy contact email, response SLA, and official registered business details.',
        ],
      },
      {
        heading: 'Helpful Self-Service Resources',
        body: [
          'Signed-in users can review keyboard shortcuts and workflow guidance in Help & Support (/help), manage themes and exports in Settings (/settings), and inspect system health under Literature Discovery & System Health (/integrations).',
        ],
      },
    ],
  },
};

export function LegalPage({ docKey, authenticated = false }: { docKey: LegalDocKey; authenticated?: boolean }) {
  const navigate = useNavigate();
  const doc = LEGAL_DOCS[docKey];
  const Icon = doc.icon;

  return (
    <div className={authenticated ? 'max-w-3xl mx-auto py-4 space-y-6' : 'min-h-screen bg-bg text-fg flex flex-col'}>
      {!authenticated && (
        <header className="flex items-center justify-between gap-4 px-6 lg:px-12 h-16 border-b border-border bg-bg/90 backdrop-blur-md sticky top-0 z-30">
          <Link to="/" className="shrink-0">
            <BrandLogo size="md" />
          </Link>
          <Button variant="secondary" size="sm" onClick={() => navigate('/')}>
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Button>
        </header>
      )}

      <main className={authenticated ? 'space-y-6' : 'flex-1 w-full max-w-3xl mx-auto px-6 py-12 space-y-6'}>
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-primary-text">
            <Icon className="w-4 h-4" aria-hidden="true" />
            <span>{doc.badge}</span>
          </div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-fg">{doc.title}</h1>
          <p className="text-sm text-fg-secondary leading-relaxed">{doc.summary}</p>
        </div>

        <Panel className="p-6 sm:p-8 space-y-6">
          {doc.sections.map((section) => (
            <section key={section.heading} className="space-y-2">
              <h2 className="font-display text-base font-semibold text-fg">{section.heading}</h2>
              {section.body.map((para, idx) => (
                <p key={idx} className="text-sm text-fg-secondary leading-relaxed">
                  {para}
                </p>
              ))}
            </section>
          ))}
        </Panel>

        <div className="flex flex-wrap items-center gap-4 text-xs text-fg-muted pt-2">
          <Link to="/privacy" className="hover:text-fg transition-colors">
            Privacy Policy
          </Link>
          <Link to="/terms" className="hover:text-fg transition-colors">
            Terms of Service
          </Link>
          <Link to="/data-deletion" className="hover:text-fg transition-colors">
            Data Deletion
          </Link>
          <Link to="/ai-disclosure" className="hover:text-fg transition-colors">
            AI Disclosure
          </Link>
          <Link to="/contact" className="hover:text-fg transition-colors">
            Contact
          </Link>
        </div>
      </main>
    </div>
  );
}
