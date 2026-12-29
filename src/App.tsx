import { Suspense, lazy, type ComponentType } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ThemeProvider, useTheme } from './context/ThemeContext.tsx';
import { AppLayout } from './layouts/AppLayout.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { BrandLogo, SkeletonRows } from './components/ui.tsx';
import { AuthPage } from './pages/AuthPage.tsx';

function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(msg)) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return factory();
      }
      throw err;
    }
  });
}

// Route-level code splitting for fast initial paint & lean chunks
const DashboardPage = lazyWithRetry(() =>
  import('./pages/DashboardPage.tsx').then((m) => ({ default: m.DashboardPage }))
);
const UploadPage = lazyWithRetry(() =>
  import('./pages/UploadPage.tsx').then((m) => ({ default: m.UploadPage }))
);
const AnalysisPage = lazyWithRetry(() =>
  import('./pages/AnalysisPage.tsx').then((m) => ({ default: m.AnalysisPage }))
);
const EvidenceExplorerPage = lazyWithRetry(() =>
  import('./pages/EvidenceExplorerPage.tsx').then((m) => ({ default: m.EvidenceExplorerPage }))
);
const ChatPage = lazyWithRetry(() =>
  import('./pages/ChatPage.tsx').then((m) => ({ default: m.ChatPage }))
);
const ComparePage = lazyWithRetry(() =>
  import('./pages/ComparePage.tsx').then((m) => ({ default: m.ComparePage }))
);
const GapsPage = lazyWithRetry(() =>
  import('./pages/GapsPage.tsx').then((m) => ({ default: m.GapsPage }))
);
const GraphPage = lazyWithRetry(() =>
  import('./pages/GraphPage.tsx').then((m) => ({ default: m.GraphPage }))
);
const EvolutionPage = lazyWithRetry(() =>
  import('./pages/EvolutionPage.tsx').then((m) => ({ default: m.EvolutionPage }))
);
const LibraryPage = lazyWithRetry(() =>
  import('./pages/LibraryPage.tsx').then((m) => ({ default: m.LibraryPage }))
);
const LearningPage = lazyWithRetry(() =>
  import('./pages/LearningPage.tsx').then((m) => ({ default: m.LearningPage }))
);
const UnderstandXPage = lazyWithRetry(() =>
  import('./pages/UnderstandXPage.tsx').then((m) => ({ default: m.UnderstandXPage }))
);
const PerformancePage = lazyWithRetry(() =>
  import('./pages/PerformancePage.tsx').then((m) => ({ default: m.PerformancePage }))
);
const SettingsPage = lazyWithRetry(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage }))
);
const HelpPage = lazyWithRetry(() =>
  import('./pages/HelpPage.tsx').then((m) => ({ default: m.HelpPage }))
);
const ArticleGeneratorPage = lazyWithRetry(() =>
  import('./pages/ArticleGeneratorPage.tsx').then((m) => ({ default: m.ArticleGeneratorPage }))
);
const IntegrationsPage = lazyWithRetry(() =>
  import('./pages/IntegrationsPage.tsx').then((m) => ({ default: m.IntegrationsPage }))
);
const ThreeDLabPage = lazyWithRetry(() =>
  import('./pages/ThreeDLabPage.tsx').then((m) => ({ default: m.ThreeDLabPage }))
);
const WebSearchPage = lazyWithRetry(() =>
  import('./pages/WebSearchPage.tsx').then((m) => ({ default: m.WebSearchPage }))
);
const AudioTranscriptionPage = lazyWithRetry(() =>
  import('./pages/AudioTranscriptionPage.tsx').then((m) => ({ default: m.AudioTranscriptionPage }))
);
const DocAnalyzerPage = lazyWithRetry(() =>
  import('./pages/DocAnalyzerPage.tsx').then((m) => ({ default: m.DocAnalyzerPage }))
);
const SmartSearchPage = lazyWithRetry(() =>
  import('./pages/SmartSearchPage.tsx').then((m) => ({ default: m.SmartSearchPage }))
);
const MLIntelligencePage = lazyWithRetry(() =>
  import('./pages/MLIntelligencePage.tsx').then((m) => ({ default: m.MLIntelligencePage }))
);
const MultidisciplinaryPage = lazyWithRetry(() =>
  import('./pages/MultidisciplinaryPage.tsx').then((m) => ({ default: m.MultidisciplinaryPage }))
);
const WorkspacePage = lazyWithRetry(() =>
  import('./pages/WorkspacePage.tsx').then((m) => ({ default: m.WorkspacePage }))
);
const PaperStudioPage = lazyWithRetry(() =>
  import('./pages/PaperStudioPage.tsx').then((m) => ({ default: m.PaperStudioPage }))
);
const AgentDashboardPage = lazyWithRetry(() =>
  import('./pages/AgentDashboardPage.tsx').then((m) => ({ default: m.AgentDashboardPage }))
);
const NotFoundPage = lazyWithRetry(() =>
  import('./pages/NotFoundPage.tsx').then((m) => ({ default: m.NotFoundPage }))
);
const LegalPage = lazyWithRetry(() =>
  import('./pages/LegalPage.tsx').then((m) => ({ default: m.LegalPage }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function RouteFallback() {
  return (
    <div className="py-6">
      <SkeletonRows rows={6} />
    </div>
  );
}

function AuthenticatedApp() {
  const { firebaseUser, loading, profileError, refreshProfile } = useAuth();
  const { theme } = useTheme();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg text-fg">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandLogo size="lg" showTagline />
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return (
      <>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/privacy" element={<LegalPage docKey="privacy" />} />
            <Route path="/terms" element={<LegalPage docKey="terms" />} />
            <Route path="/data-deletion" element={<LegalPage docKey="data-deletion" />} />
            <Route path="/ai-disclosure" element={<LegalPage docKey="ai-disclosure" />} />
            <Route path="/contact" element={<LegalPage docKey="contact" />} />
            <Route path="*" element={<AuthPage />} />
          </Routes>
        </Suspense>
        <OfflineIndicator />
        <Toaster
          position="bottom-right"
          theme={theme}
          richColors
          closeButton
          toastOptions={{
            className: '!bg-surface-elevated !border !border-border-strong !text-fg',
          }}
        />
      </>
    );
  }

  return (
    <>
      <AppLayout>
        {profileError && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-error/30 bg-error-subtle px-4 py-3 text-xs text-error">
            <span>{profileError}</span>
            <button
              type="button"
              onClick={() => void refreshProfile()}
              className="shrink-0 font-semibold underline cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
        <ErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/upload" element={<UploadPage />} />
              <Route path="/analysis" element={<AnalysisPage />} />
              <Route path="/evidence-explorer" element={<EvidenceExplorerPage />} />
              <Route path="/chat" element={<ChatPage />} />
              <Route path="/understandx" element={<UnderstandXPage />} />
              <Route path="/compare" element={<ComparePage />} />
              <Route path="/gaps" element={<GapsPage />} />
              <Route path="/article-generator" element={<ArticleGeneratorPage />} />
              <Route path="/integrations" element={<IntegrationsPage />} />
              <Route path="/web-search" element={<WebSearchPage />} />
              <Route path="/audio-lab" element={<AudioTranscriptionPage />} />
              <Route path="/doc-analyzer" element={<DocAnalyzerPage />} />
              <Route path="/smart-search" element={<SmartSearchPage />} />
              <Route path="/3d-lab" element={<ThreeDLabPage />} />
              <Route path="/graph" element={<GraphPage />} />
              <Route path="/ml-intelligence" element={<MLIntelligencePage />} />
              <Route path="/multidisciplinary" element={<MultidisciplinaryPage />} />
              <Route path="/workspace" element={<WorkspacePage />} />
              <Route path="/paper-studio" element={<PaperStudioPage />} />
              <Route path="/agents" element={<AgentDashboardPage />} />
              <Route path="/evolution" element={<EvolutionPage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/learning" element={<LearningPage />} />
              <Route path="/performance" element={<PerformancePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/help" element={<HelpPage />} />
              <Route path="/privacy" element={<LegalPage docKey="privacy" authenticated />} />
              <Route path="/terms" element={<LegalPage docKey="terms" authenticated />} />
              <Route path="/data-deletion" element={<LegalPage docKey="data-deletion" authenticated />} />
              <Route path="/ai-disclosure" element={<LegalPage docKey="ai-disclosure" authenticated />} />
              <Route path="/contact" element={<LegalPage docKey="contact" authenticated />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </AppLayout>
      <OfflineIndicator />
      <Toaster
        position="bottom-right"
        theme={theme}
        richColors
        closeButton
        toastOptions={{
          className: '!bg-surface-elevated !border !border-border-strong !text-fg',
        }}
      />
    </>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <BrowserRouter>
            <AuthenticatedApp />
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
