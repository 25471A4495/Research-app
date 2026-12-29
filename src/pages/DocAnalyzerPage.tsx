import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, type ApiClientError } from '../services/api.ts';
import {
  deleteSavedResearchItem,
  listSavedResearchItems,
  saveResearchItemToFirestore,
  type SavedResearchItemRecord,
} from '../lib/firestore.ts';

const MAX_ANALYZER_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.pptx'];

interface FileAnalysisResult {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  question: string;
  summary: string;
  keyPoints: string[];
  structuredData: Array<{ label: string; value: string }>;
  directAnswer: string;
  modelUsed: string;
  extractionMode?: 'text' | 'multimodal_pdf' | 'multimodal_office';
  pageCount?: number;
}

function parseReadableError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? fallback);
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (typeof parsed?.error === 'string' && parsed.error.length > 0) {
      if (/insufficient permissions|permission-denied/i.test(parsed.error)) {
        return 'Firestore permission denied. Verify you are signed in with a verified Google account and retry.';
      }
      if (/offline|unavailable/i.test(parsed.error)) {
        return 'Firestore is temporarily unreachable. Please check your connection and retry.';
      }
      return parsed.error;
    }
  } catch {
    // Not a JSON-wrapped error
  }
  return raw || fallback;
}

function buildSavedContent(result: FileAnalysisResult): string {
  return [
    `Summary:\n${result.summary}`,
    result.directAnswer ? `\nAnswer:\n${result.directAnswer}` : '',
    Array.isArray(result.keyPoints) && result.keyPoints.length > 0
      ? `\nKey Points:\n${result.keyPoints.map((p) => `- ${p}`).join('\n')}`
      : '',
    Array.isArray(result.structuredData) && result.structuredData.length > 0
      ? `\nStructured Data:\n${result.structuredData.map((d) => `- ${d.label}: ${d.value}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function DocAnalyzerPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isAnalyzingRef = useRef(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [question, setQuestion] = useState(
    'Summarize the key findings, extract structured data/metrics, and highlight actionable insights.'
  );
  const [loading, setLoading] = useState(false);
  const [stageText, setStageText] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [result, setResult] = useState<FileAnalysisResult | null>(null);
  const [savedAnalyses, setSavedAnalyses] = useState<SavedResearchItemRecord[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadSavedAnalyses = useCallback(async () => {
    setLoadingSaved(true);
    setSavedError(null);
    try {
      const items = await listSavedResearchItems('doc_analysis');
      setSavedAnalyses(items);
    } catch (err) {
      setSavedError(
        parseReadableError(err, 'Unable to load saved file analyses from Firestore.')
      );
    } finally {
      setLoadingSaved(false);
    }
  }, []);

  useEffect(() => {
    void loadSavedAnalyses();
  }, [loadSavedAnalyses]);

  const persistToFirestore = useCallback(
    async (data: FileAnalysisResult, showToast = false) => {
      setSaving(true);
      setSaveState('saving');
      setSaveError(null);
      try {
        await saveResearchItemToFirestore({
          kind: 'doc_analysis',
          title: data.filename,
          summary: (data.summary || data.directAnswer).slice(0, 400),
          content: buildSavedContent(data),
          tags: ['doc-analyzer', data.modelUsed],
        });
        setSaveState('saved');
        await Promise.all([
          loadSavedAnalyses(),
          queryClient.invalidateQueries({ queryKey: ['firestore-doc-analyses'] }),
        ]);
        if (showToast) {
          toast.success('Analysis saved to Research Library → Analyzed Files.');
        }
      } catch (err) {
        const msg = parseReadableError(err, 'Unable to save analysis to Firestore.');
        setSaveState('failed');
        setSaveError(msg);
        if (showToast) {
          toast.error(msg);
        }
      } finally {
        setSaving(false);
      }
    },
    [loadSavedAnalyses, queryClient]
  );

  const handleSelectFile = (file: File | null) => {
    setAnalyzeError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    const validExt = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!validExt) {
      const msg = 'Unsupported file type. Please choose a .pdf, .docx, .xlsx, or .pptx file.';
      setAnalyzeError(msg);
      toast.error(msg);
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      const msg = 'The selected file is empty.';
      setAnalyzeError(msg);
      toast.error(msg);
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_ANALYZER_FILE_BYTES) {
      const msg = `File exceeds the 20 MB Document Analyzer limit (${(file.size / (1024 * 1024)).toFixed(1)} MB). Upload larger PDFs in Upload Papers.`;
      setAnalyzeError(msg);
      toast.error(msg);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleAnalyze = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isAnalyzingRef.current) return;
    if (!selectedFile) {
      const msg = 'Please select a PDF, DOCX, XLSX, or PPTX file first.';
      setAnalyzeError(msg);
      toast.error(msg);
      return;
    }

    isAnalyzingRef.current = true;
    setLoading(true);
    setAnalyzeError(null);
    setSaveState('idle');
    setSaveError(null);
    setResult(null);
    setStageText(`Uploading and analyzing "${selectedFile.name}"…`);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('question', question.trim());

      const { data } = await apiClient.post<FileAnalysisResult>('/studio/analyze-file', formData, {
        timeout: 120_000,
      });

      const normalized: FileAnalysisResult = {
        ...data,
        keyPoints: Array.isArray(data.keyPoints) ? data.keyPoints : [],
        structuredData: Array.isArray(data.structuredData) ? data.structuredData : [],
      };
      setResult(normalized);
      setStageText('Saving analysis to Research Library → Analyzed Files…');
      await persistToFirestore(normalized, false);
      toast.success('Document analysis complete.');
    } catch (err: unknown) {
      const apiErr = err as ApiClientError;
      const msg = parseReadableError(apiErr, 'File analysis failed. Please try again.');
      const withRef = apiErr?.requestId ? `${msg} (Ref: ${apiErr.requestId})` : msg;
      setAnalyzeError(withRef);
      toast.error(msg);
    } finally {
      isAnalyzingRef.current = false;
      setLoading(false);
      setStageText(null);
    }
  };

  const handleSave = async () => {
    if (!result || saving) return;
    await persistToFirestore(result, true);
  };

  const handleDeleteSaved = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteSavedResearchItem(id);
      setSavedAnalyses((prev) => prev.filter((item) => item.id !== id));
      await queryClient.invalidateQueries({ queryKey: ['firestore-doc-analyses'] });
      toast.success('Removed saved file analysis.');
    } catch (err) {
      toast.error(parseReadableError(err, 'Failed to delete saved analysis.'));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-fg tracking-tight">
            Document &amp; File Analyzer
          </h1>
          <p className="text-sm text-fg-secondary mt-1">
            Analyze PDF, Word (.docx), Excel (.xlsx), or PowerPoint (.pptx) files grounded directly in their contents. Saved results appear in Research Library → Analyzed Files.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/upload')}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-border bg-surface hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer shrink-0"
        >
          <span>Full PDF Library Pipeline</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      <form onSubmit={handleAnalyze} className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-lg border border-dashed border-border-strong bg-bg p-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-primary-subtle text-primary flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-fg truncate">
                {selectedFile ? selectedFile.name : 'Choose a file to analyze'}
              </div>
              <div className="text-xs text-fg-muted">
                {selectedFile
                  ? `${(selectedFile.size / 1024).toFixed(1)} KB`
                  : 'Accepts .pdf, .docx, .xlsx, .pptx (up to 20 MB)'}
              </div>
            </div>
          </div>

          <input
            ref={inputRef}
            type="file"
            accept=".pdf,.docx,.xlsx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            onChange={(e) => {
              handleSelectFile(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer shrink-0 disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Select File</span>
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-fg-secondary">Question or Extraction Prompt</label>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            rows={2}
            maxLength={1200}
            className="w-full px-3 py-2 rounded-lg border border-border bg-bg text-sm text-fg focus:outline-none focus:ring-2 focus:ring-focus"
          />
        </div>

        {analyzeError && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-subtle px-4 py-3 text-xs text-error">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{analyzeError}</span>
            </div>
            {selectedFile && !loading && (
              <button
                type="button"
                onClick={() => void handleAnalyze()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-error/40 bg-surface text-xs font-medium text-error hover:bg-error-subtle cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={loading || !selectedFile}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-sm font-medium text-on-primary disabled:opacity-50 cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
            <span>{loading ? 'Analyzing File…' : 'Analyze Document'}</span>
          </button>
          {stageText && (
            <span className="text-xs text-fg-muted">{stageText}</span>
          )}
        </div>
      </form>

      {result && (
        <div className="rounded-xl border border-border bg-surface p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border">
            <div>
              <h2 className="text-base font-semibold text-fg">{result.filename}</h2>
              <p className="text-xs text-fg-muted mt-0.5">
                Analyzed with {result.modelUsed}
                {result.pageCount ? ` · ${result.pageCount} pages` : ''}
                {result.extractionMode === 'text' ? ' · text extraction' : ''}
                {' · '}
                {(result.sizeBytes / 1024).toFixed(1)} KB
              </p>
            </div>
            <div className="flex items-center gap-2">
              {saveState === 'saved' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Saved to Library
                </span>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer disabled:opacity-50"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>
                    {saving
                      ? 'Saving…'
                      : saveState === 'failed'
                        ? 'Retry Save'
                        : 'Save Analysis'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/library?tab=analyzed')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border bg-surface hover:bg-surface-hover text-xs font-medium text-fg-secondary cursor-pointer"
              >
                <span>Open Library</span>
              </button>
            </div>
          </div>

          {saveState === 'failed' && saveError && (
            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-surface-muted px-4 py-3 text-xs text-warning">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Analysis succeeded, but saving to Firestore failed: {saveError}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Summary</h3>
              <p className="text-sm text-fg leading-relaxed">{result.summary || 'No summary returned.'}</p>
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Direct Answer
              </h3>
              <p className="text-sm text-fg leading-relaxed">{result.directAnswer || 'No direct answer returned.'}</p>
            </div>
          </div>

          {result.keyPoints.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Key Points</h3>
              <ul className="space-y-1.5 list-disc pl-5 text-sm text-fg">
                {result.keyPoints.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            </div>
          )}

          {result.structuredData.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Extracted Structured Data
              </h3>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-surface-muted text-left text-xs text-fg-muted">
                    <tr>
                      <th className="px-4 py-2 font-medium">Field / Metric</th>
                      <th className="px-4 py-2 font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {result.structuredData.map((row, idx) => (
                      <tr key={idx}>
                        <td className="px-4 py-2 font-medium text-fg whitespace-nowrap">{row.label}</td>
                        <td className="px-4 py-2 text-fg-secondary">{row.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-fg">Saved File Analyses (Firestore)</h2>
            <p className="text-xs text-fg-muted mt-0.5">
              Private ad-hoc document analyses saved from this tool. For persistent PostgreSQL PDF indexing, Overview counts, and RAG chat, upload PDFs in{' '}
              <button
                type="button"
                onClick={() => navigate('/upload')}
                className="text-primary-text hover:underline font-medium cursor-pointer"
              >
                Upload Papers
              </button>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSavedAnalyses()}
            disabled={loadingSaved}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSaved ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {savedError ? (
          <div className="rounded-lg border border-error/30 bg-error-subtle px-4 py-3 text-xs text-error">
            {savedError}
          </div>
        ) : loadingSaved && savedAnalyses.length === 0 ? (
          <p className="text-xs text-fg-muted">Loading saved analyses…</p>
        ) : savedAnalyses.length === 0 ? (
          <p className="text-xs text-fg-muted">No saved file analyses yet.</p>
        ) : (
          <div className="divide-y divide-border border border-border rounded-lg">
            {savedAnalyses.map((item) => (
              <div key={item.id} className="p-4 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-medium text-fg truncate">{item.title}</div>
                  {item.summary && (
                    <p className="text-xs text-fg-secondary line-clamp-2">{item.summary}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteSaved(item.id)}
                  disabled={deletingId === item.id}
                  aria-label={`Delete saved analysis ${item.title}`}
                  className="p-1.5 text-fg-muted hover:text-error cursor-pointer disabled:opacity-40 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
