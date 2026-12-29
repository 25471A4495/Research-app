import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen, GitCompare, Moon, Network, Search, ShieldCheck, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { BrandLogo, Button } from '../components/ui.tsx';
import { PWAInstallButton } from '../components/PWAInstallButton.tsx';

export function AuthPage() {
  const { signIn } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async () => {
    setError(null);
    setSigningIn(true);
    try {
      await signIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg text-fg flex flex-col">
      {/* Clean 3-zone top bar */}
      <header className="flex items-center justify-between gap-8 px-6 lg:px-12 h-16 border-b border-border bg-bg/90 backdrop-blur-md sticky top-0 z-30">
        <div className="flex items-center whitespace-nowrap shrink-0">
          <BrandLogo size="md" />
        </div>

        <nav className="hidden md:flex items-center gap-7 text-sm text-fg-secondary">
          <a href="#capabilities" className="hover:text-fg transition-colors whitespace-nowrap shrink-0">
            Capabilities
          </a>
          <a href="#workflow" className="hover:text-fg transition-colors whitespace-nowrap shrink-0">
            Workflow
          </a>
          <a href="#verification" className="hover:text-fg transition-colors whitespace-nowrap shrink-0">
            Verification
          </a>
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="p-2 rounded-lg text-fg-secondary hover:text-fg hover:bg-surface-hover border border-border transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <Button size="sm" onClick={handleSignIn} loading={signingIn}>
            Sign In
          </Button>
        </div>
      </header>

      {/* Main split hero */}
      <main className="flex-1 w-full max-w-[1320px] mx-auto px-6 lg:px-12 py-14 lg:py-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center">
            <p className="text-xs font-medium text-primary-text mb-4">
              Academic Research Intelligence Platform
            </p>
            <h1 className="font-display text-4xl lg:text-5xl font-semibold tracking-tight leading-[1.08] text-fg max-w-xl">
              Beyond Papers. Into Intelligence.
            </h1>
            <p className="text-base text-fg-secondary mt-5 max-w-xl leading-relaxed">
              Upload PDFs, run structured methodology extraction, ask questions grounded in exact page citations, compare studies side by side, discover candidate research gaps, and learn concepts in your preferred language.
            </p>

            <div className="mt-8 flex flex-col sm:flex-row sm:items-center gap-4">
              <Button size="lg" onClick={handleSignIn} loading={signingIn}>
                Continue with Google
                <ArrowRight className="w-4 h-4" />
              </Button>
              <span className="text-xs text-fg-muted">
                Private PostgreSQL workspace · Encrypted sessions
              </span>
            </div>

            {error && (
              <p className="mt-4 text-sm text-error" role="alert">
                {error}
              </p>
            )}
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[360px] rounded-2xl overflow-hidden border border-border bg-surface">
              <img
                src="/src/assets/images/research_hero_visual_1798005091380.jpg"
                alt="Modern academic research library reading table at dusk"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#171717]/92 via-[#25130B]/40 to-transparent flex flex-col justify-end p-8">
                <p className="text-sm font-medium text-white max-w-md leading-snug">
                  Every answer links directly back to extracted page text so researchers can verify every claim.
                </p>
                <p className="text-xs text-white/75 mt-2 font-mono">
                  PDF Extraction · OCR Fallback · Hybrid RAG · Human Approval
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Capabilities strip */}
        <section id="capabilities" className="mt-24 pt-12 border-t border-border">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8">
            <div>
              <BookOpen className="w-5 h-5 text-primary mb-3.5" />
              <h2 className="font-display text-base font-semibold text-fg">
                01. Structured Analysis
              </h2>
              <p className="text-sm text-fg-secondary mt-2 leading-relaxed">
                Extracts problem statements, objectives, algorithms, datasets, results, limitations, and future directions into PostgreSQL.
              </p>
            </div>
            <div>
              <Search className="w-5 h-5 text-secondary mb-3.5" />
              <h2 className="font-display text-base font-semibold text-fg">
                02. Page-Grounded Chat
              </h2>
              <p className="text-sm text-fg-secondary mt-2 leading-relaxed">
                Query single or multiple papers with semantic retrieval, explicit uncertainty notes, and click-to-inspect page citations.
              </p>
            </div>
            <div>
              <GitCompare className="w-5 h-5 text-primary mb-3.5" />
              <h2 className="font-display text-base font-semibold text-fg">
                03. Comparison & Gaps
              </h2>
              <p className="text-sm text-fg-secondary mt-2 leading-relaxed">
                Build comparative matrices across 9 dimensions and classify candidate gaps as author-reported, evidence-supported, or hypotheses.
              </p>
            </div>
            <div>
              <Network className="w-5 h-5 text-secondary mb-3.5" />
              <h2 className="font-display text-base font-semibold text-fg">
                04. Graph & Learning
              </h2>
              <p className="text-sm text-fg-secondary mt-2 leading-relaxed">
                Explore relationships across papers, authors, topics, and methods, track evolution over time, and learn with UnderstandX AI.
              </p>
            </div>
          </div>
        </section>

        {/* Verification highlight */}
        <section
          id="verification"
          className="mt-16 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center rounded-2xl border border-border bg-surface p-8 lg:p-10"
        >
          <div id="workflow" className="lg:col-span-8">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-success mb-2.5">
              <ShieldCheck className="w-4 h-4" />
              <span>Human-in-the-Loop Verification</span>
            </div>
            <h2 className="font-display text-2xl font-semibold text-fg">
              Clear separation between AI drafts and approved research
            </h2>
            <p className="text-sm text-fg-secondary mt-3 max-w-2xl leading-relaxed">
              NAROKA MIND never presents AI-generated hypotheses as verified scientific facts. Every extracted analysis, comparison report, and research gap carries an explicit status — AI Generated, Reviewed, or Human Approved — before you export it as verified work.
            </p>
          </div>
          <div className="lg:col-span-4 flex justify-center">
            <img
              src="/src/assets/images/scholar_abstract_art_1798005091471.jpg"
              alt="Geometric scientific knowledge graph illustration"
              referrerPolicy="no-referrer"
              className="w-48 h-48 object-cover rounded-xl border border-border"
            />
          </div>
        </section>
      </main>

      <footer className="border-t border-border py-6 px-6 lg:px-12 text-xs text-fg-muted flex flex-col md:flex-row items-center justify-between gap-3">
        <span>NAROKA MIND — Beyond Papers. Into Intelligence.</span>
        <nav aria-label="Legal and support" className="flex flex-wrap items-center justify-center gap-4">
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
        </nav>
      </footer>
    </div>
  );
}
