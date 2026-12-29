import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Download, Eye, FolderPlus, Library, Loader2, Plus, Quote, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { DocumentItem, ResearchCollection, SavedInsight } from '../types/research.ts';
import {
  deleteSavedResearchItem,
  listSavedResearchItems,
  type SavedResearchItemRecord,
} from '../lib/firestore.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Modal,
  PageHeader,
  Panel,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { CitationExportModal } from '../components/CitationExportModal.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import { ExplainInLanguageButton } from '../components/understandx/ExplainInLanguageButton.tsx';
import { formatBytes, formatDate } from '../utils/format.ts';
import { downloadAuthenticatedPdf } from '../utils/downloadPdf.ts';

export function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const rawTab = searchParams.get('tab');
  const tab: 'documents' | 'insights' | 'analyzed' =
    rawTab === 'insights' ? 'insights' : rawTab === 'analyzed' ? 'analyzed' : 'documents';

  const {
    data: docsData,
    isLoading: docsLoading,
    isFetching: docsFetching,
    error: docsError,
    refetch: refetchDocs,
  } = useQuery({
    queryKey: ['documents'],
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((d) => !['completed', 'failed'].includes(d.status)) ? 4000 : false;
    },
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const {
    data: collectionsData,
    error: collectionsError,
    refetch: refetchCollections,
  } = useQuery({
    queryKey: ['collections'],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () =>
      (await apiClient.get<{ collections: ResearchCollection[] }>('/collections')).data.collections,
  });

  const {
    data: insightsData,
    error: insightsError,
    isFetching: insightsFetching,
    refetch: refetchInsights,
  } = useQuery({
    queryKey: ['insights'],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () =>
      (await apiClient.get<{ insights: SavedInsight[] }>('/insights')).data.insights,
  });

  const {
    data: smartLibData,
    error: smartLibError,
    refetch: refetchSmartLib,
  } = useQuery({
    queryKey: ['workspace-library-tags'],
    queryFn: async () =>
      (
        await apiClient.get<{
          items: Array<{ id: number; meta?: { tags?: string[] } }>;
        }>('/workspace/library', { params: { pageSize: 100, includeArchived: true } })
      ).data.items,
  });

  const {
    data: firestoreAnalysesData,
    isLoading: firestoreAnalysesLoading,
    isFetching: firestoreAnalysesFetching,
    error: firestoreAnalysesError,
    refetch: refetchFirestoreAnalyses,
  } = useQuery({
    queryKey: ['firestore-doc-analyses'],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => listSavedResearchItems('doc_analysis'),
  });

  const docs = docsData ?? [];
  const collections = collectionsData ?? [];
  const insights = insightsData ?? [];
  const firestoreAnalyses: SavedResearchItemRecord[] = firestoreAnalysesData ?? [];
  const docTagsMap = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const item of smartLibData ?? []) {
      map.set(item.id, Array.isArray(item.meta?.tags) ? item.meta.tags : []);
    }
    return map;
  }, [smartLibData]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [collectionFilter, setCollectionFilter] = useState('all');
  const [topicFilter, setTopicFilter] = useState('all');
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);
  const [deleteDoc, setDeleteDoc] = useState<DocumentItem | null>(null);
  const [deleteInsightId, setDeleteInsightId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [citeDocs, setCiteDocs] = useState<DocumentItem[] | null>(null);

  // Create collection modal
  const [colModalOpen, setColModalOpen] = useState(false);
  const [colName, setColName] = useState('');
  const [colDesc, setColDesc] = useState('');
  const [creatingCol, setCreatingCol] = useState(false);
  const [deletingColId, setDeletingColId] = useState<number | null>(null);
  const [assigningDocId, setAssigningDocId] = useState<number | null>(null);
  const [tagDrafts, setTagDrafts] = useState<Record<number, string>>({});
  const [savingTagDocId, setSavingTagDocId] = useState<number | null>(null);
  const [insightCategoryFilter, setInsightCategoryFilter] = useState<'all' | 'literature_reference' | 'notes'>('all');

  // Create insight modal
  const [insModalOpen, setInsModalOpen] = useState(false);
  const [insTitle, setInsTitle] = useState('');
  const [insContent, setInsContent] = useState('');
  const [insCategory, setInsCategory] = useState<'insight' | 'note'>('insight');
  const [creatingIns, setCreatingIns] = useState(false);
  const [deletingInsight, setDeletingInsight] = useState(false);
  const [deleteFirestoreItem, setDeleteFirestoreItem] = useState<SavedResearchItemRecord | null>(null);
  const [deletingFirestore, setDeletingFirestore] = useState(false);

  const allTopics = useMemo(() => {
    const set = new Set<string>();
    docs.forEach((d) => {
      if (Array.isArray(d.topics)) d.topics.forEach((t) => set.add(t));
    });
    return Array.from(set).sort();
  }, [docs]);

  const filteredDocs = docs.filter((d) => {
    const authors = Array.isArray(d.authors) ? d.authors : [];
    const topics = Array.isArray(d.topics) ? d.topics : [];
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      d.title.toLowerCase().includes(q) ||
      authors.some((a) => a.toLowerCase().includes(q)) ||
      topics.some((t) => t.toLowerCase().includes(q));
    const matchStatus =
      statusFilter === 'all' ||
      (statusFilter === 'queued'
        ? !['completed', 'failed'].includes(d.status)
        : d.status === statusFilter);
    const matchCollection =
      collectionFilter === 'all' ||
      (collectionFilter === 'unassigned'
        ? !d.collectionId
        : String(d.collectionId) === collectionFilter);
    const matchTopic = topicFilter === 'all' || topics.includes(topicFilter);
    return matchSearch && matchStatus && matchCollection && matchTopic;
  });

  const allFilteredSelected =
    filteredDocs.length > 0 && filteredDocs.every((d) => selectedIds.has(d.id));
  const selectedDocs = docs.filter((d) => selectedIds.has(d.id));

  const toggleSelectDoc = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredDocs.forEach((d) => next.delete(d.id));
      } else {
        filteredDocs.forEach((d) => next.add(d.id));
      }
      return next;
    });
  };

  const handleOpenBulkExport = () => {
    const targets = selectedDocs.length > 0 ? selectedDocs : filteredDocs;
    if (targets.length === 0) {
      toast.error('No papers available to export.');
      return;
    }
    setCiteDocs(targets);
  };

  const handleAssignCollection = async (docId: number, colId: string) => {
    if (assigningDocId === docId) return;
    setAssigningDocId(docId);
    try {
      await apiClient.patch(`/documents/${docId}`, {
        collectionId: colId ? Number(colId) : null,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['collections'] }),
      ]);
      toast.success('Updated paper collection.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update collection.');
    } finally {
      setAssigningDocId(null);
    }
  };

  const handleSaveDocTags = async (docId: number, nextTags: string[]) => {
    setSavingTagDocId(docId);
    try {
      const cleaned = [...new Set(nextTags.map((t) => t.trim()).filter(Boolean))].slice(0, 12);
      await apiClient.put(`/workspace/library/${docId}/meta`, { tags: cleaned });
      await Promise.all([
        refetchSmartLib(),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      toast.success('Updated paper tags.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update paper tags.');
    } finally {
      setSavingTagDocId(null);
    }
  };

  const handleCreateCollection = async () => {
    if (!colName.trim() || creatingCol) return;
    setCreatingCol(true);
    try {
      await apiClient.post('/collections', { name: colName.trim(), description: colDesc.trim() });
      setColName('');
      setColDesc('');
      setColModalOpen(false);
      await Promise.all([
        refetchCollections(),
        queryClient.invalidateQueries({ queryKey: ['collections'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      toast.success('Collection created.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create collection.');
    } finally {
      setCreatingCol(false);
    }
  };

  const handleDeleteCollection = async (id: number) => {
    if (deletingColId === id) return;
    setDeletingColId(id);
    try {
      await apiClient.delete(`/collections/${id}`);
      await Promise.all([
        refetchCollections(),
        queryClient.invalidateQueries({ queryKey: ['collections'] }),
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      toast.success('Collection removed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete collection.');
    } finally {
      setDeletingColId(null);
    }
  };

  const handleDeleteDocument = async () => {
    if (!deleteDoc) return;
    setDeleting(true);
    try {
      await apiClient.delete(`/documents/${deleteDoc.id}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['storage-usage'] }),
      ]);
      toast.success('Document and all associated data deleted.');
      setSelectedIds((prev) => {
        if (!prev.has(deleteDoc.id)) return prev;
        const next = new Set(prev);
        next.delete(deleteDoc.id);
        return next;
      });
      setDeleteDoc(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete document.');
    } finally {
      setDeleting(false);
    }
  };

  const handleDownloadDocument = async (doc: DocumentItem) => {
    setDownloadingId(doc.id);
    try {
      await downloadAuthenticatedPdf(doc.id, doc.originalFilename);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to download PDF.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCreateInsight = async () => {
    if (!insTitle.trim() || !insContent.trim() || creatingIns) return;
    setCreatingIns(true);
    try {
      await apiClient.post('/insights', {
        title: insTitle.trim(),
        content: insContent.trim(),
        category: insCategory,
      });
      setInsTitle('');
      setInsContent('');
      setInsModalOpen(false);
      await refetchInsights();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Research insight saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save insight.');
    } finally {
      setCreatingIns(false);
    }
  };

  const handleDeleteInsight = async () => {
    if (!deleteInsightId || deletingInsight) return;
    setDeletingInsight(true);
    try {
      await apiClient.delete(`/insights/${deleteInsightId}`);
      await refetchInsights();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Insight deleted.');
      setDeleteInsightId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete insight.');
    } finally {
      setDeletingInsight(false);
    }
  };

  const handleDeleteFirestoreAnalysis = async () => {
    if (!deleteFirestoreItem || deletingFirestore) return;
    setDeletingFirestore(true);
    try {
      await deleteSavedResearchItem(deleteFirestoreItem.id);
      await refetchFirestoreAnalyses();
      toast.success('Saved file analysis removed from Firestore.');
      setDeleteFirestoreItem(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete saved analysis.');
    } finally {
      setDeletingFirestore(false);
    }
  };

  const handleRefreshAll = () => {
    void Promise.all([
      refetchDocs(),
      refetchCollections(),
      refetchInsights(),
      refetchSmartLib(),
      refetchFirestoreAnalyses(),
    ]);
  };

  const isAnyRefreshing = docsFetching || insightsFetching || firestoreAnalysesFetching;

  if (docsLoading && !docsData) return <SkeletonRows rows={6} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Library"
        description="Search uploaded documents, filter by topic, status, or collection, manage saved insights, and inspect extracted pages."
        icon={<Library className="w-5 h-5" />}
        accentColor="#FBBF24"
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRefreshAll}
              disabled={isAnyRefreshing}
            >
              <RefreshCw className={`w-4 h-4 ${isAnyRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <ExplainInLanguageButton
              prompt="Help me understand a concept or key finding from my research library step by step."
              label="UnderstandX"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={handleOpenBulkExport}
              disabled={filteredDocs.length === 0 && selectedDocs.length === 0}
            >
              <Quote className="w-4 h-4" />
              {selectedDocs.length > 0
                ? `Export Citations (${selectedDocs.length})`
                : 'Export Citations'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setColModalOpen(true)}>
              <FolderPlus className="w-4 h-4" />
              New Collection
            </Button>
            <Button size="sm" onClick={() => navigate('/upload')}>
              <Upload className="w-4 h-4" />
              Upload PDFs
            </Button>
          </>
        }
      />

      {/* Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg">
        <button
          onClick={() => setSearchParams({})}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
            tab === 'documents'
              ? 'bg-surface text-fg shadow-xs'
              : 'text-fg-secondary'
          }`}
        >
          Papers ({docs.length})
        </button>
        <button
          onClick={() => setSearchParams({ tab: 'insights' })}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
            tab === 'insights'
              ? 'bg-surface text-fg shadow-xs'
              : 'text-fg-secondary'
          }`}
        >
          Saved Insights ({insights.length})
        </button>
        <button
          onClick={() => setSearchParams({ tab: 'analyzed' })}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
            tab === 'analyzed'
              ? 'bg-surface text-fg shadow-xs'
              : 'text-fg-secondary'
          }`}
        >
          Analyzed Files ({firestoreAnalyses.length})
        </button>
      </div>

      {tab === 'documents' ? (
        <div className="space-y-5">
          {docsError && (
            <ErrorBanner
              message={`Unable to load your uploaded papers: ${
                docsError instanceof Error ? docsError.message : 'Request failed.'
              }`}
              onRetry={() => void refetchDocs()}
              retrying={docsFetching}
            />
          )}
          {collectionsError && (
            <ErrorBanner
              message={`Unable to load collections: ${
                collectionsError instanceof Error ? collectionsError.message : 'Request failed.'
              }`}
              onRetry={() => void refetchCollections()}
            />
          )}
          {smartLibError && (
            <ErrorBanner
              message={`Unable to load paper tags: ${
                smartLibError instanceof Error ? smartLibError.message : 'Request failed.'
              }`}
              onRetry={() => void refetchSmartLib()}
            />
          )}
          {/* Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, author, topic…"
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-border-strong bg-surface"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface"
            >
              <option value="all">All statuses</option>
              <option value="completed">Analyzed (Completed)</option>
              <option value="queued">Queued / Processing</option>
              <option value="failed">Failed</option>
            </select>

            <select
              value={collectionFilter}
              onChange={(e) => setCollectionFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface"
            >
              <option value="all">All collections</option>
              <option value="unassigned">Unassigned</option>
              {collections.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface"
            >
              <option value="all">All topics</option>
              {allTopics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* Collection strip */}
          {collections.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="text-fg-muted font-medium">Collections:</span>
              {collections.map((c) => (
                <span
                  key={c.id}
                  className="inline-flex items-center gap-1.5 text-fg-secondary"
                >
                  <button
                    onClick={() => setCollectionFilter(String(c.id))}
                    className="hover:text-primary-text hover:underline cursor-pointer"
                  >
                    {c.name}
                  </button>
                  <button
                    onClick={() => handleDeleteCollection(c.id)}
                    disabled={deletingColId === c.id}
                    aria-label={`Delete collection ${c.name}`}
                    className="text-fg-muted hover:text-error cursor-pointer disabled:opacity-40"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {docsError && docs.length === 0 ? null : filteredDocs.length === 0 ? (
            <EmptyState
              icon={<Library className="w-5 h-5" />}
              title={docs.length === 0 ? 'Your library is empty' : 'No matching documents'}
              description={
                docs.length === 0
                  ? 'Upload PDF research papers to start building your persistent academic knowledge base.'
                  : 'Try clearing or adjusting your search and filter criteria.'
              }
              action={
                docs.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    <Button onClick={() => navigate('/upload')}>Upload Papers</Button>
                    <Button variant="outline" onClick={() => navigate('/integrations')}>
                      Discover Papers
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSearch('');
                      setStatusFilter('all');
                      setCollectionFilter('all');
                      setTopicFilter('all');
                    }}
                  >
                    Reset Filters
                  </Button>
                )
              }
            />
          ) : (
            <Panel className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-surface-muted text-xs text-fg-muted border-b border-border">
                    <tr>
                      <th className="py-3 pl-5 pr-2 w-9">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          onChange={toggleSelectAllFiltered}
                          aria-label="Select all visible papers for citation export"
                          className="rounded border-border-strong accent-[var(--rm-primary)] cursor-pointer"
                        />
                      </th>
                      <th className="py-3 px-4 font-medium">Title & Authors</th>
                      <th className="py-3 px-4 font-medium">Collection</th>
                      <th className="py-3 px-4 font-medium">Year</th>
                      <th className="py-3 px-4 font-medium">Size</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-5 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredDocs.map((doc) => (
                      <tr key={doc.id} className="hover:bg-surface-hover">
                        <td className="py-3.5 pl-5 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(doc.id)}
                            onChange={() => toggleSelectDoc(doc.id)}
                            aria-label={`Select ${doc.title}`}
                            className="rounded border-border-strong accent-[var(--rm-primary)] cursor-pointer"
                          />
                        </td>
                        <td className="py-3.5 px-4 max-w-md">
                          <div className="font-medium text-fg truncate">
                            {doc.title}
                          </div>
                          <div className="text-xs text-fg-muted truncate mt-0.5">
                            {Array.isArray(doc.authors) && doc.authors.length > 0
                              ? doc.authors.slice(0, 3).join(', ')
                              : doc.originalFilename}
                            {' · '}
                            {formatDate(doc.createdAt)}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {(docTagsMap.get(doc.id) ?? []).map((t) => (
                              <span
                                key={t}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border bg-surface-muted text-[10px] text-fg-secondary"
                              >
                                {t}
                                <button
                                  type="button"
                                  disabled={savingTagDocId === doc.id}
                                  onClick={() =>
                                    void handleSaveDocTags(
                                      doc.id,
                                      (docTagsMap.get(doc.id) ?? []).filter((x) => x !== t)
                                    )
                                  }
                                  aria-label={`Remove tag ${t}`}
                                  className="hover:text-error cursor-pointer"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                            <input
                              type="text"
                              value={tagDrafts[doc.id] ?? ''}
                              onChange={(e) =>
                                setTagDrafts((prev) => ({ ...prev, [doc.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const raw = (tagDrafts[doc.id] ?? '').trim();
                                  if (!raw) return;
                                  const existing = docTagsMap.get(doc.id) ?? [];
                                  setTagDrafts((prev) => ({ ...prev, [doc.id]: '' }));
                                  void handleSaveDocTags(doc.id, [...existing, raw]);
                                }
                              }}
                              placeholder="+ tag"
                              aria-label={`Add tag to ${doc.title}`}
                              disabled={savingTagDocId === doc.id}
                              className="w-16 focus:w-28 transition-all px-1.5 py-0.5 rounded border border-dashed border-border-strong bg-transparent text-[10px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-primary"
                            />
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <select
                            value={doc.collectionId ? String(doc.collectionId) : ''}
                            disabled={assigningDocId === doc.id}
                            onChange={(e) => handleAssignCollection(doc.id, e.target.value)}
                            className="text-xs px-2 py-1 rounded-md border border-border-strong bg-surface max-w-[140px] disabled:opacity-50"
                          >
                            <option value="">Unassigned</option>
                            {collections.map((c) => (
                              <option key={c.id} value={String(c.id)}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-fg-secondary">
                          {doc.publicationYear ?? '—'}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-fg-secondary">
                          <div>{formatBytes(doc.fileSizeBytes)}</div>
                          <div className="text-[11px] font-sans text-fg-muted">
                            {doc.storageProvider === 'gcs' ? 'GCS' : 'Local'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="space-y-0.5">
                            <StatusText status={doc.status} />
                            {doc.status === 'completed' && doc.hasAnalysis === false && (
                              <div className="text-[10px] text-warning">Analysis missing</div>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              onClick={() => navigate(`/analysis?doc=${doc.id}`)}
                              disabled={doc.status !== 'completed'}
                              className="text-xs font-medium text-primary-text hover:underline disabled:opacity-40 cursor-pointer"
                            >
                              Analysis
                            </button>
                            <button
                              onClick={() => setCiteDocs([doc])}
                              title="Export BibTeX / APA citation"
                              aria-label={`Cite ${doc.title}`}
                              className="p-1 text-fg-muted hover:text-primary-text cursor-pointer"
                            >
                              <Quote className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDownloadDocument(doc)}
                              disabled={downloadingId === doc.id}
                              title="Download PDF"
                              aria-label={`Download ${doc.originalFilename}`}
                              className="p-1 text-fg-muted hover:text-fg disabled:opacity-40 cursor-pointer"
                            >
                              {downloadingId === doc.id ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <Download className="w-4 h-4" />
                              )}
                            </button>
                            <button
                              onClick={() => setViewerDocId(doc.id)}
                              title="Inspect extracted pages"
                              className="p-1 text-fg-muted hover:text-fg cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => setDeleteDoc(doc)}
                              title="Delete document"
                              className="p-1 text-fg-muted hover:text-error cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </div>
      ) : tab === 'insights' ? (
        <div className="space-y-5">
          {insightsError && (
            <ErrorBanner
              message={`Unable to load saved insights: ${
                insightsError instanceof Error ? insightsError.message : 'Request failed.'
              }`}
              onRetry={() => void refetchInsights()}
              retrying={insightsFetching}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg text-xs">
              {[
                { id: 'all' as const, label: `All (${insights.length})` },
                {
                  id: 'literature_reference' as const,
                  label: `Saved Papers (${insights.filter((i) => i.category === 'literature_reference').length})`,
                },
                {
                  id: 'notes' as const,
                  label: `Insights & Notes (${insights.filter((i) => i.category !== 'literature_reference').length})`,
                },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setInsightCategoryFilter(f.id)}
                  className={`px-3 py-1 rounded-md cursor-pointer ${
                    insightCategoryFilter === f.id ? 'bg-surface text-fg shadow-xs' : 'text-fg-secondary'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <Button size="sm" onClick={() => setInsModalOpen(true)}>
              <Plus className="w-4 h-4" />
              Add Insight Note
            </Button>
          </div>
          {(() => {
            const visibleInsights =
              insightCategoryFilter === 'all'
                ? insights
                : insightCategoryFilter === 'literature_reference'
                  ? insights.filter((i) => i.category === 'literature_reference')
                  : insights.filter((i) => i.category !== 'literature_reference');
            if (visibleInsights.length === 0) {
              return (
                <EmptyState
                  icon={<Library className="w-5 h-5" />}
                  title="No saved entries in this view"
                  description="Save papers from Literature Discovery, insights from Research Analysis, or add your own manual research note."
                  action={<Button onClick={() => setInsModalOpen(true)}>Add First Insight</Button>}
                />
              );
            }
            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {visibleInsights.map((ins) => {
                  const colMatch = ins.content.match(/^Collection:\s*(.+)$/m);
                  const tagsMatch = ins.content.match(/^Tags:\s*(.+)$/m);
                  const parsedTags = tagsMatch
                    ? tagsMatch[1].split(',').map((t) => t.trim()).filter(Boolean)
                    : [];
                  return (
                    <Panel key={ins.id} className="p-5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs text-fg-muted capitalize">
                          {ins.category.replace('_', ' ')} · {formatDate(ins.createdAt)}
                        </div>
                        <button
                          onClick={() => setDeleteInsightId(ins.id)}
                          aria-label="Delete insight"
                          className="text-fg-muted hover:text-error cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <h3 className="font-display text-sm font-semibold text-fg">
                        {ins.title}
                      </h3>
                      {(colMatch || parsedTags.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {colMatch && (
                            <span className="px-1.5 py-0.5 rounded border border-border-strong bg-surface-muted text-fg font-medium">
                              {colMatch[1].trim()}
                            </span>
                          )}
                          {parsedTags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded border border-border bg-primary-subtle text-primary-text"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                      <p className="text-sm text-fg-secondary leading-relaxed whitespace-pre-wrap">
                        {ins.content}
                      </p>
                      {ins.sourceRef && (
                        <div className="text-xs text-fg-muted pt-1">Source: {ins.sourceRef}</div>
                      )}
                    </Panel>
                  );
                })}
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="space-y-5">
          <div className="rounded-lg border border-border bg-surface-muted px-4 py-3 text-xs text-fg-secondary">
            These are private ad-hoc file analyses saved from the{' '}
            <button
              type="button"
              onClick={() => navigate('/doc-analyzer')}
              className="text-primary-text hover:underline font-medium cursor-pointer"
            >
              Document Analyzer
            </button>{' '}
            and stored in Firestore (separate from your indexed PostgreSQL Research Library papers).
          </div>
          {firestoreAnalysesError && (
            <ErrorBanner
              message={`Unable to load Firestore file analyses: ${
                firestoreAnalysesError instanceof Error
                  ? firestoreAnalysesError.message
                  : 'Request failed.'
              }`}
              onRetry={() => void refetchFirestoreAnalyses()}
              retrying={firestoreAnalysesFetching}
            />
          )}
          {firestoreAnalysesLoading && firestoreAnalyses.length === 0 ? (
            <SkeletonRows rows={4} />
          ) : firestoreAnalyses.length === 0 && !firestoreAnalysesError ? (
            <EmptyState
              icon={<Library className="w-5 h-5" />}
              title="No saved file analyses"
              description="Analyze a PDF, DOCX, XLSX, or PPTX file in Document Analyzer and click Save Analysis to keep it here."
              action={
                <Button onClick={() => navigate('/doc-analyzer')}>Open Document Analyzer</Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {firestoreAnalyses.map((item) => (
                <Panel key={item.id} className="p-5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs text-fg-muted">
                      Firestore ·{' '}
                      {item.createdAt?.seconds
                        ? formatDate(new Date(item.createdAt.seconds * 1000).toISOString())
                        : 'Saved'}
                    </div>
                    <button
                      type="button"
                      onClick={() => setDeleteFirestoreItem(item)}
                      aria-label={`Delete saved analysis ${item.title}`}
                      className="text-fg-muted hover:text-error cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <h3 className="font-display text-sm font-semibold text-fg">{item.title}</h3>
                  {Array.isArray(item.tags) && item.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {item.tags.map((t) => (
                        <span
                          key={t}
                          className="px-1.5 py-0.5 rounded border border-border bg-primary-subtle text-primary-text"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-sm text-fg-secondary leading-relaxed whitespace-pre-wrap line-clamp-6">
                    {item.summary || item.content}
                  </p>
                </Panel>
              ))}
            </div>
          )}
        </div>
      )}

      {/* New Collection Modal */}
      <Modal
        open={colModalOpen}
        onClose={() => setColModalOpen(false)}
        title="Create Research Collection"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setColModalOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleCreateCollection} loading={creatingCol} disabled={!colName.trim() || creatingCol}>
              Create
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Collection Name
            </label>
            <input
              type="text"
              value={colName}
              onChange={(e) => setColName(e.target.value)}
              placeholder="e.g. Retrieval-Augmented Generation"
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Description (optional)
            </label>
            <textarea
              rows={3}
              value={colDesc}
              onChange={(e) => setColDesc(e.target.value)}
              placeholder="Scope or reading goal for this collection"
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            />
          </div>
        </div>
      </Modal>

      {/* New Insight Modal */}
      <Modal
        open={insModalOpen}
        onClose={() => setInsModalOpen(false)}
        title="Add Research Insight"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setInsModalOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleCreateInsight}
              loading={creatingIns}
              disabled={!insTitle.trim() || !insContent.trim() || creatingIns}
            >
              Save Insight
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Title
            </label>
            <input
              type="text"
              value={insTitle}
              onChange={(e) => setInsTitle(e.target.value)}
              placeholder="Concise summary headline"
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Category
            </label>
            <select
              value={insCategory}
              onChange={(e) => setInsCategory(e.target.value as 'insight' | 'note')}
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="insight">Insight</option>
              <option value="note">Study Note</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Content
            </label>
            <textarea
              rows={4}
              value={insContent}
              onChange={(e) => setInsContent(e.target.value)}
              placeholder="Write your finding, observation, or citation note…"
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            />
          </div>
        </div>
      </Modal>

      <PageViewerDrawer documentId={viewerDocId} onClose={() => setViewerDocId(null)} />

      <CitationExportModal
        open={Boolean(citeDocs)}
        onClose={() => setCiteDocs(null)}
        documents={citeDocs ?? []}
      />

      <ConfirmDialog
        open={Boolean(deleteDoc)}
        onClose={() => setDeleteDoc(null)}
        onConfirm={handleDeleteDocument}
        title="Delete Paper and All Associated Data"
        message={`Deleting "${deleteDoc?.title}" permanently removes the stored PDF, extracted pages, embeddings, analysis, and learning progress for this paper.`}
        confirmLabel="Delete Paper"
        danger
        loading={deleting}
      />

      <ConfirmDialog
        open={Boolean(deleteInsightId)}
        onClose={() => setDeleteInsightId(null)}
        onConfirm={handleDeleteInsight}
        title="Delete Insight"
        message="Remove this saved insight permanently?"
        confirmLabel="Delete"
        danger
        loading={deletingInsight}
      />

      <ConfirmDialog
        open={Boolean(deleteFirestoreItem)}
        onClose={() => setDeleteFirestoreItem(null)}
        onConfirm={handleDeleteFirestoreAnalysis}
        title="Delete Saved File Analysis"
        message={`Remove "${deleteFirestoreItem?.title}" from your Firestore saved analyses?`}
        confirmLabel="Delete"
        danger
        loading={deletingFirestore}
      />
    </div>
  );
}
