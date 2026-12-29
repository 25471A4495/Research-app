import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Download,
  FileText,
  HardDrive,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, type ApiClientError } from '../services/api.ts';
import type {
  DocumentItem,
  ResearchCollection,
  StorageUsageSummary,
} from '../types/research.ts';
import { Button, ErrorBanner, PageHeader, Panel, StatusText } from '../components/ui.tsx';
import { formatBytes, formatRelativeTime } from '../utils/format.ts';
import {
  computeFileSha256Hex,
  downloadAuthenticatedPdf,
  putFileToResumableSession,
} from '../utils/downloadPdf.ts';

const DEFAULT_MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB fallback before API responds
const DIRECT_PROXY_MAX_FILE_BYTES = 30 * 1024 * 1024; // Safe cap below Cloud Run's 32 MB HTTP/1.1 body limit when GCS is unset
const RESUMABLE_THRESHOLD_BYTES = 10 * 1024 * 1024; // Use direct GCS resumable sessions above 10 MB

interface UploadSummary {
  uploaded: number;
  duplicates: Array<{ filename: string; existingTitle: string }>;
  rejected: Array<{ filename: string; reason: string }>;
}

export function UploadPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isUploadingRef = useRef(false);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [failedFiles, setFailedFiles] = useState<File[]>([]);
  const [collectionId, setCollectionId] = useState<string>('');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: storageUsage } = useQuery({
    queryKey: ['storage-usage'],
    queryFn: async () =>
      (await apiClient.get<StorageUsageSummary>('/storage/usage')).data,
  });

  const { data: collectionsData } = useQuery({
    queryKey: ['collections'],
    queryFn: async () =>
      (await apiClient.get<{ collections: ResearchCollection[] }>('/collections')).data.collections,
  });

  const { data: docsData, refetch: refetchDocs } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      const active = list.some((d) => !['completed', 'failed'].includes(d.status));
      return active ? 2500 : false;
    },
  });

  const gcsConfigured = Boolean(storageUsage?.gcs.configured);
  const rawMaxFileBytes = storageUsage?.maxUploadFileBytes ?? DEFAULT_MAX_FILE_SIZE;
  const maxFileBytes = gcsConfigured
    ? rawMaxFileBytes
    : Math.min(rawMaxFileBytes, DIRECT_PROXY_MAX_FILE_BYTES);
  const maxFileMb = Math.round(maxFileBytes / (1024 * 1024));

  const addFiles = (incoming: FileList | File[]) => {
    setError(null);
    const next: File[] = [...selectedFiles];
    for (const file of Array.from(incoming)) {
      if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
        toast.error(`Skipped "${file.name}" — only PDF files are allowed.`);
        continue;
      }
      if (file.size === 0) {
        toast.error(`Skipped "${file.name}" — file is empty (0 bytes).`);
        continue;
      }
      if (file.size > maxFileBytes) {
        toast.error(
          gcsConfigured
            ? `Skipped "${file.name}" — exceeds ${maxFileMb} MB limit.`
            : `Skipped "${file.name}" — exceeds ${maxFileMb} MB direct upload limit (configure Google Cloud Storage for files up to ${Math.round(rawMaxFileBytes / (1024 * 1024))} MB).`
        );
        continue;
      }
      if (storageUsage && file.size > storageUsage.remainingBytes) {
        toast.error(`Skipped "${file.name}" — exceeds your remaining storage quota.`);
        continue;
      }
      if (next.some((f) => f.name === file.name && f.size === file.size)) {
        continue;
      }
      if (next.length >= 8) {
        toast.error('You can upload up to 8 PDFs per batch.');
        break;
      }
      next.push(file);
    }
    setSelectedFiles(next);
  };

  const uploadViaResumableGcs = async (
    file: File,
    parsedCollectionId: number | null,
    onFileProgress: (pct: number) => void
  ): Promise<{ status: 'uploaded' | 'duplicate'; existingTitle?: string }> => {
    setUploadStage(`Preparing resumable upload for "${file.name}"…`);
    const fileHash = await computeFileSha256Hex(file);

    try {
      const { data: session } = await apiClient.post<{
        objectKey: string;
        uploadSessionUrl: string;
      }>('/documents/resumable/init', {
        filename: file.name,
        fileSizeBytes: file.size,
        mimeType: 'application/pdf',
        fileHash,
        collectionId: parsedCollectionId,
      });

      setUploadStage(`Streaming "${file.name}" to private cloud storage…`);
      await putFileToResumableSession(session.uploadSessionUrl, file, onFileProgress);

      setUploadStage(`Verifying integrity for "${file.name}"…`);
      await apiClient.post('/documents/resumable/complete', {
        objectKey: session.objectKey,
        filename: file.name,
        collectionId: parsedCollectionId,
      });

      return { status: 'uploaded' };
    } catch (err: unknown) {
      const apiErr = err as ApiClientError;
      if (apiErr?.status === 409 && apiErr.duplicate) {
        return {
          status: 'duplicate',
          existingTitle: apiErr.existingTitle || 'existing paper',
        };
      }
      throw new Error(
        apiErr instanceof Error ? apiErr.message : 'Resumable upload failed.'
      );
    }
  };

  const runUpload = async (filesToUpload: File[]) => {
    if (filesToUpload.length === 0 || isUploadingRef.current) return;
    isUploadingRef.current = true;
    setUploading(true);
    setError(null);
    setProgress(0);
    setUploadSummary(null);
    setFailedFiles([]);

    const summary: UploadSummary = { uploaded: 0, duplicates: [], rejected: [] };
    const nextFailed: File[] = [];
    const parsedCollectionId = collectionId ? Number(collectionId) : null;

    const largeResumableFiles = gcsConfigured
      ? filesToUpload.filter((f) => f.size > RESUMABLE_THRESHOLD_BYTES)
      : [];
    const standardFiles = gcsConfigured
      ? filesToUpload.filter((f) => f.size <= RESUMABLE_THRESHOLD_BYTES)
      : filesToUpload;

    const totalSteps = largeResumableFiles.length + standardFiles.length;
    let completedSteps = 0;

    try {
      // 1. Direct GCS resumable uploads for large PDFs (> 10 MB when GCS is connected)
      for (const file of largeResumableFiles) {
        try {
          const result = await uploadViaResumableGcs(file, parsedCollectionId, (pct) => {
            const overall = Math.round(((completedSteps + pct / 100) / totalSteps) * 100);
            setProgress(overall);
          });
          if (result.status === 'uploaded') {
            summary.uploaded += 1;
          } else {
            summary.duplicates.push({
              filename: file.name,
              existingTitle: result.existingTitle || 'existing paper',
            });
          }
        } catch (err) {
          summary.rejected.push({
            filename: file.name,
            reason: err instanceof Error ? err.message : 'Resumable upload failed.',
          });
          nextFailed.push(file);
        }
        completedSteps += 1;
        setProgress(Math.round((completedSteps / totalSteps) * 100));
      }

      // 2. Standard multipart upload via backend proxy — one file per request to avoid reverse-proxy batch 413 limits in Chrome
      for (const file of standardFiles) {
        setUploadStage(
          gcsConfigured
            ? `Uploading "${file.name}" to private cloud storage…`
            : `Uploading "${file.name}"…`
        );
        try {
          const formData = new FormData();
          formData.append('files', file);
          if (collectionId) formData.append('collectionId', collectionId);

          // Omit manual Content-Type so Chrome generates multipart/form-data boundary natively.
          const { data } = await apiClient.post<{
            uploaded: DocumentItem[];
            duplicates: Array<{ filename: string; existingTitle: string; existingId: number }>;
            rejected: Array<{ filename: string; reason: string }>;
          }>('/documents/upload', formData, {
            timeout: 180_000,
            onUploadProgress: (evt) => {
              if (evt.total && evt.total > 0) {
                const overall = Math.round(
                  ((completedSteps + evt.loaded / evt.total) / totalSteps) * 100
                );
                setProgress(overall);
              }
            },
          });

          summary.uploaded += data.uploaded.length;
          summary.duplicates.push(...data.duplicates);
          summary.rejected.push(...data.rejected);

          if (data.rejected.length > 0) {
            nextFailed.push(file);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Upload failed. Please try again.';
          setError(msg);
          summary.rejected.push({ filename: file.name, reason: msg });
          nextFailed.push(file);
        }
        completedSteps += 1;
        setProgress(Math.round((completedSteps / totalSteps) * 100));
      }

      setUploadSummary(summary);
      setFailedFiles(nextFailed);

      if (summary.uploaded > 0) {
        toast.success(`Uploaded ${summary.uploaded} paper(s). Processing has started.`);
      } else if (summary.duplicates.length > 0 && nextFailed.length === 0) {
        toast.info('All selected PDFs already exist in your library.');
      }

      setSelectedFiles([]);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['storage-usage'] }),
      ]);
    } finally {
      isUploadingRef.current = false;
      setUploading(false);
      setUploadStage(null);
    }
  };

  const handleUpload = () => runUpload(selectedFiles);

  const handleRetryFailed = () => {
    if (failedFiles.length === 0) return;
    runUpload(failedFiles);
  };

  const handleReprocess = async (docId: number) => {
    try {
      await apiClient.post(`/documents/${docId}/reprocess`);
      toast.success('Reprocessing queued.');
      await Promise.all([
        refetchDocs(),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to reprocess paper.');
    }
  };

  const handleDownload = async (doc: DocumentItem) => {
    setDownloadingId(doc.id);
    try {
      await downloadAuthenticatedPdf(doc.id, doc.originalFilename);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to download PDF.');
    } finally {
      setDownloadingId(null);
    }
  };

  const docs = docsData ?? [];
  const collections = collectionsData ?? [];
  const usagePct = Math.min(100, Math.max(0, storageUsage?.usagePercent ?? 0));

  return (
    <div className="space-y-8">
      <PageHeader
        title="Upload Research Papers"
        description={`Upload single or multiple PDF papers (up to ${maxFileMb} MB each). Files undergo validation, SHA-256 duplicate detection, secure storage, text extraction with OCR fallback, vector indexing, and structured AI analysis.`}
        icon={<FileText className="w-5 h-5" />}
        accentColor="#22D3EE"
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Panel className="lg:col-span-8 p-6 space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors cursor-pointer ${
              dragging
                ? 'border-primary bg-primary-subtle'
                : 'border-border-strong hover:border-border-strong bg-surface-muted/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <Upload className="w-8 h-8 text-fg-muted mx-auto mb-3" />
            <p className="text-sm font-medium text-fg">
              Drop academic PDFs here, or click to browse
            </p>
            <p className="text-xs text-fg-muted mt-1">
              Up to 8 files per batch, {maxFileMb} MB per PDF
              {gcsConfigured ? ' · Resumable cloud upload enabled for PDFs > 10 MB' : ''}
              {' · Automatic OCR for scanned PDFs'}
            </p>
          </div>

          {selectedFiles.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-fg-secondary">
                Selected Files ({selectedFiles.length})
              </div>
              <div className="divide-y divide-border border border-border rounded-lg">
                {selectedFiles.map((file, idx) => (
                  <div
                    key={`${file.name}-${idx}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-fg-muted shrink-0" />
                      <span className="truncate font-medium text-fg">
                        {file.name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-fg-muted shrink-0">
                        {formatBytes(file.size)}
                      </span>
                      {gcsConfigured && file.size > RESUMABLE_THRESHOLD_BYTES && (
                        <span className="text-[11px] text-primary-text shrink-0">
                          Resumable
                        </span>
                      )}
                    </div>
                    <button
                      onClick={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove ${file.name}`}
                      className="p-1 text-fg-muted hover:text-error cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="w-full sm:w-64">
              <label className="block text-xs font-medium text-fg-secondary mb-1.5">
                Assign to Collection (optional)
              </label>
              <select
                value={collectionId}
                onChange={(e) => setCollectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface text-fg"
              >
                <option value="">No collection</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <Button
              onClick={handleUpload}
              disabled={selectedFiles.length === 0 || uploading}
              loading={uploading}
            >
              {uploading ? `Uploading ${progress}%` : `Upload & Process (${selectedFiles.length})`}
            </Button>
          </div>

          {uploading && (
            <div className="space-y-1.5">
              <div className="w-full h-1.5 bg-surface-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
              {uploadStage && (
                <p className="text-xs text-fg-muted">{uploadStage}</p>
              )}
            </div>
          )}

          {error && (
            <div className="space-y-2">
              <ErrorBanner message={error} />
            </div>
          )}

          {failedFiles.length > 0 && !uploading && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-lg border border-error-border bg-error-subtle text-xs text-error">
              <span>
                {failedFiles.length} file(s) failed to upload:{' '}
                <strong>{failedFiles.map((f) => f.name).join(', ')}</strong>
              </span>
              <Button variant="outline" size="sm" onClick={handleRetryFailed}>
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Failed
              </Button>
            </div>
          )}

          {uploadSummary && (
            <div className="p-4 rounded-lg border border-border bg-surface-muted space-y-2 text-sm">
              {uploadSummary.uploaded > 0 && (
                <div className="flex items-center gap-2 text-success">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    {uploadSummary.uploaded} paper(s) uploaded and queued for extraction & analysis.
                  </span>
                </div>
              )}
              {uploadSummary.duplicates.map((dup) => (
                <div
                  key={dup.filename}
                  className="flex items-center gap-2 text-warning text-xs"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    Duplicate skipped: <strong>{dup.filename}</strong> matches existing paper "
                    {dup.existingTitle}".
                  </span>
                </div>
              ))}
              {uploadSummary.rejected.map((rej) => (
                <div
                  key={rej.filename}
                  className="flex items-center gap-2 text-error text-xs"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    Rejected <strong>{rej.filename}</strong>: {rej.reason}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <div className="lg:col-span-4 space-y-6">
          {/* Storage Usage & Cloud Status */}
          <Panel className="p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-fg">
                Storage Quota
              </h2>
              <span className="inline-flex items-center gap-1.5 text-xs text-fg-secondary">
                {gcsConfigured ? (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-success" />
                    <span>Private GCS</span>
                  </>
                ) : (
                  <>
                    <HardDrive className="w-3.5 h-3.5 text-warning" />
                    <span>Local Fallback</span>
                  </>
                )}
              </span>
            </div>

            {storageUsage ? (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between text-sm">
                  <span className="font-mono tabular-nums font-medium text-fg">
                    {formatBytes(storageUsage.usedBytes)}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-fg-muted">
                    of {formatBytes(storageUsage.quotaBytes)} ({usagePct.toFixed(1)}%)
                  </span>
                </div>
                <div className="w-full h-1.5 bg-surface-muted rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      usagePct >= 90
                        ? 'bg-red-600 dark:bg-red-500'
                        : usagePct >= 75
                        ? 'bg-amber-600 dark:bg-amber-500'
                        : 'bg-primary'
                    }`}
                    style={{ width: `${usagePct}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
                  <div className="text-fg-secondary">
                    <span className="block text-fg-muted">Cloud (GCS)</span>
                    <span className="font-mono tabular-nums font-medium text-fg">
                      {storageUsage.cloudDocuments} file(s)
                    </span>
                  </div>
                  <div className="text-fg-secondary">
                    <span className="block text-fg-muted">Local disk</span>
                    <span className="font-mono tabular-nums font-medium text-fg">
                      {storageUsage.localDocuments} file(s)
                    </span>
                  </div>
                </div>
                <p className="text-xs text-fg-muted leading-relaxed pt-1 border-t border-border">
                  {gcsConfigured
                    ? `Connected to private bucket "${storageUsage.gcs.bucketName}". Downloads are strictly owner-verified.`
                    : 'Google Cloud Storage is not configured yet. Set GCS_BUCKET_NAME and GCP credentials to enable private cloud storage and resumable uploads.'}
                </p>
              </div>
            ) : (
              <p className="text-xs text-fg-muted">Loading storage quota…</p>
            )}
          </Panel>

          <Panel className="p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-fg">
              Processing Pipeline
            </h2>
            <ol className="space-y-3 text-sm text-fg-secondary">
              <li>
                <strong className="text-fg">01. Validate</strong> — PDF
                magic-byte check, {maxFileMb} MB cap, quota check, and SHA-256 deduplication.
              </li>
              <li>
                <strong className="text-fg">02. Extract & OCR</strong> —
                Page-preserving text extraction with automatic OCR fallback for scanned PDFs.
              </li>
              <li>
                <strong className="text-fg">03. Index & Embed</strong> —
                Overlapping chunks indexed with semantic embeddings for page-grounded RAG.
              </li>
              <li>
                <strong className="text-fg">
                  04. Structured Analysis
                </strong>{' '}
                — Extracts problem, methods, datasets, results, limitations, and key terms into
                PostgreSQL.
              </li>
            </ol>
          </Panel>
        </div>
      </div>

      {/* Processing Queue */}
      <Panel className="overflow-hidden">
        <div className="px-6 py-4 border-b border-border flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-fg">
            Upload & Processing Status
          </h2>
          <span className="text-xs font-mono tabular-nums text-fg-muted">{docs.length} total</span>
        </div>
        {docs.length === 0 ? (
          <p className="text-sm text-fg-muted p-6">No papers uploaded yet.</p>
        ) : (
          <div className="divide-y divide-border">
            {docs.map((doc) => {
              const isProcessing = !['completed', 'failed'].includes(doc.status);
              const isCloud = doc.storageProvider === 'gcs';
              return (
                <div
                  key={doc.id}
                  className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {isProcessing && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-primary shrink-0" />
                      )}
                      <span className="font-medium text-sm text-fg truncate">
                        {doc.title}
                      </span>
                    </div>
                    <div className="text-xs text-fg-muted mt-0.5 flex flex-wrap items-center gap-x-2">
                      <span>{doc.originalFilename}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {formatBytes(doc.fileSizeBytes)}
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        {isCloud ? (
                          <Cloud className="w-3 h-3 text-success" />
                        ) : (
                          <HardDrive className="w-3 h-3 text-fg-muted" />
                        )}
                        {isCloud ? 'GCS' : 'Local'}
                      </span>
                      {doc.pageCount > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono tabular-nums">{doc.pageCount} pages</span>
                        </>
                      )}
                      {doc.extractionMethod !== 'text' && (
                        <>
                          <span>·</span>
                          <span>OCR applied</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{formatRelativeTime(doc.createdAt)}</span>
                    </div>
                    {doc.errorMessage && (
                      <p className="text-xs text-error mt-1">
                        {doc.errorMessage}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <StatusText status={doc.status} />
                    <button
                      onClick={() => handleDownload(doc)}
                      disabled={downloadingId === doc.id}
                      title="Download PDF"
                      aria-label={`Download ${doc.originalFilename}`}
                      className="p-1.5 text-fg-muted hover:text-fg disabled:opacity-40 cursor-pointer"
                    >
                      {downloadingId === doc.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                    </button>
                    {doc.status === 'completed' && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate(`/analysis?doc=${doc.id}`)}
                      >
                        View Analysis
                      </Button>
                    )}
                    {doc.status === 'failed' && (
                      <Button variant="outline" size="sm" onClick={() => handleReprocess(doc.id)}>
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
