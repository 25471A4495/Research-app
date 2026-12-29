import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  BookOpen,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  Download,
  FilePlus2,
  FolderPlus,
  History,
  Library,
  PenTool,
  Plus,
  Quote,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { downloadTextFile, formatDate } from '../utils/format.ts';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Panel,
  Select,
  SkeletonRows,
  Tabs,
  Textarea,
} from '../components/ui.tsx';
import type {
  AcademicReference,
  CitationStyle,
  DocumentLibraryMeta,
  ExportFormat,
  GlobalSearchHit,
  ProjectMilestone,
  ReadingStatus,
  ResearchNote,
  ResearchProject,
  WritingDocType,
  WritingDocument,
  WritingSection,
} from '../server/workspace/types.ts';

type WorkspaceTab = 'projects' | 'library' | 'notes' | 'citations' | 'writing' | 'review' | 'timeline';

interface LibraryItem {
  id: number;
  title: string;
  authors: string[];
  topics: string[];
  publicationYear: number | null;
  primaryDiscipline: string;
  documentType: string;
  pageCount: number;
  originalFilename: string;
  createdAt: string;
  meta: DocumentLibraryMeta;
  isDuplicate: boolean;
}

interface LibraryResponse {
  items: LibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  collections: Array<{ id: number; name: string; description: string; paperCount: number }>;
  readingStats: { total: number; unread: number; reading: number; completed: number; favorites: number; duplicates: number };
}

const CITATION_STYLES: CitationStyle[] = ['apa', 'mla', 'ieee', 'chicago', 'harvard', 'vancouver'];
const DOC_TYPES: Array<{ value: WritingDocType; label: string }> = [
  { value: 'research_proposal', label: 'Research Proposal' },
  { value: 'literature_review', label: 'Literature Review' },
  { value: 'abstract', label: 'Abstract' },
  { value: 'introduction', label: 'Introduction' },
  { value: 'methodology', label: 'Methodology' },
  { value: 'results_discussion', label: 'Results & Discussion' },
  { value: 'conclusion', label: 'Conclusion' },
  { value: 'research_report', label: 'Research Report' },
  { value: 'technical_documentation', label: 'Technical Documentation' },
];

const VALID_WORKSPACE_TABS: ReadonlySet<WorkspaceTab> = new Set<WorkspaceTab>([
  'projects',
  'library',
  'notes',
  'citations',
  'writing',
  'review',
  'timeline',
]);

export function WorkspacePage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') as WorkspaceTab | null;
  const activeTab: WorkspaceTab = rawTab && VALID_WORKSPACE_TABS.has(rawTab) ? rawTab : 'projects';
  const setActiveTab = (tab: WorkspaceTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'projects') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: false });
  };

  // Viewer
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);
  const [viewerPage, setViewerPage] = useState(1);
  const [viewerQuote, setViewerQuote] = useState<string | undefined>(undefined);

  // Projects state
  const [newProjTitle, setNewProjTitle] = useState('');
  const [newProjDesc, setNewProjDesc] = useState('');
  const [newProjDomains, setNewProjDomains] = useState('');
  const [selectedProjId, setSelectedProjId] = useState<string | null>(null);
  const [collabEmail, setCollabEmail] = useState('');
  const [collabRole, setCollabRole] = useState<'viewer' | 'editor'>('viewer');
  const [commentText, setCommentText] = useState('');

  // Smart Library state
  const [libQ, setLibQ] = useState('');
  const [libStatus, setLibStatus] = useState<ReadingStatus | 'all'>('all');
  const [libCollection, setLibCollection] = useState<number | null>(null);
  const [libFavOnly, setLibFavOnly] = useState(false);
  const [libShowArchived, setLibShowArchived] = useState(false);
  const [libSort, setLibSort] = useState<'date' | 'title' | 'relevance'>('date');
  const [newColName, setNewColName] = useState('');

  // Notes state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteDocId, setNoteDocId] = useState<string>('');
  const [notePage, setNotePage] = useState<string>('');
  const [noteHighlight, setNoteHighlight] = useState('');
  const [noteSearch, setNoteSearch] = useState('');

  // Citations state
  const [citStyle, setCitStyle] = useState<CitationStyle>('apa');
  const [refTitle, setRefTitle] = useState('');
  const [refAuthors, setRefAuthors] = useState('');
  const [refYear, setRefYear] = useState('');
  const [refJournal, setRefJournal] = useState('');
  const [refDoi, setRefDoi] = useState('');
  const [importFormat, setImportFormat] = useState<'bibtex' | 'ris'>('bibtex');
  const [importText, setImportText] = useState('');

  // Writing Studio state + verified autosave
  const [newDraftTitle, setNewDraftTitle] = useState('');
  const [newDraftType, setNewDraftType] = useState<WritingDocType>('research_proposal');
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSections, setDraftSections] = useState<WritingSection[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [draftVersion, setDraftVersion] = useState<number>(1);
  const [aiMode, setAiMode] = useState<'draft' | 'improve' | 'grammar' | 'academic_tone'>('improve');
  const [aiWorkingIdx, setAiWorkingIdx] = useState<number | null>(null);
  const [exportStyle, setExportStyle] = useState<CitationStyle>('apa');
  const autosaveTimer = useRef<number | null>(null);
  const skipNextAutosave = useRef<boolean>(false);

  // Literature Review Builder state
  const [revDocIds, setRevDocIds] = useState<number[]>([]);
  const [revTitle, setRevTitle] = useState(() => searchParams.get('title')?.trim() || '');
  const [buildingRev, setBuildingRev] = useState(false);

  // Timeline & Global Search
  const [msTitle, setMsTitle] = useState('');
  const [msDue, setMsDue] = useState('');
  const [msKind, setMsKind] = useState<'milestone' | 'task'>('milestone');
  const [globalQ, setGlobalQ] = useState('');

  // Queries
  const { data: projectsRes, isLoading: projectsLoading } = useQuery({
    queryKey: ['ws-projects'],
    queryFn: async () => (await apiClient.get<{ projects: ResearchProject[] }>('/workspace/projects')).data,
  });

  const { data: libraryRes, isLoading: libraryLoading } = useQuery({
    queryKey: ['ws-library', libQ, libStatus, libCollection, libFavOnly, libShowArchived, libSort],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (libQ.trim()) qs.set('q', libQ.trim());
      if (libStatus !== 'all') qs.set('readingStatus', libStatus);
      if (libCollection) qs.set('collectionId', String(libCollection));
      if (libFavOnly) qs.set('favoritesOnly', 'true');
      if (libShowArchived) qs.set('includeArchived', 'true');
      qs.set('sort', libSort);
      return (await apiClient.get<LibraryResponse>(`/workspace/library?${qs.toString()}`)).data;
    },
  });

  const { data: notesRes } = useQuery({
    queryKey: ['ws-notes', noteSearch],
    queryFn: async () =>
      (await apiClient.get<{ notes: ResearchNote[] }>(`/workspace/notes${noteSearch.trim() ? `?q=${encodeURIComponent(noteSearch.trim())}` : ''}`)).data,
  });

  const { data: refsRes } = useQuery({
    queryKey: ['ws-refs', citStyle],
    queryFn: async () =>
      (await apiClient.get<{ references: AcademicReference[]; formattedBibliography: string; bibtex: string; ris: string }>(
        `/workspace/references?style=${citStyle}`
      )).data,
  });

  const { data: writingRes } = useQuery({
    queryKey: ['ws-writing'],
    queryFn: async () => (await apiClient.get<{ documents: WritingDocument[] }>('/workspace/writing')).data,
  });

  const { data: milestonesRes } = useQuery({
    queryKey: ['ws-milestones'],
    queryFn: async () => (await apiClient.get<{ milestones: ProjectMilestone[] }>('/workspace/milestones')).data,
  });

  const { data: searchRes } = useQuery({
    queryKey: ['ws-search', globalQ],
    enabled: globalQ.trim().length >= 2,
    queryFn: async () =>
      (await apiClient.get<{ hits: GlobalSearchHit[]; total: number }>(`/workspace/search?q=${encodeURIComponent(globalQ.trim())}`)).data,
  });

  const projects = projectsRes?.projects ?? [];
  const selectedProj = projects.find((p) => p.id === selectedProjId) ?? projects[0] ?? null;
  const libraryItems = libraryRes?.items ?? [];
  const collections = libraryRes?.collections ?? [];
  const notes = notesRes?.notes ?? [];
  const references = refsRes?.references ?? [];
  const drafts = writingRes?.documents ?? [];
  const activeDraft = drafts.find((d) => d.id === activeDraftId) ?? null;
  const milestones = milestonesRes?.milestones ?? [];

  useEffect(() => {
    if (projects.length > 0 && !selectedProjId) setSelectedProjId(projects[0].id);
  }, [projects, selectedProjId]);

  useEffect(() => {
    if (!activeDraft) return;
    skipNextAutosave.current = true;
    setDraftTitle(activeDraft.title);
    setDraftSections(activeDraft.sections);
    setLastSavedAt(activeDraft.lastSavedAt);
    setDraftVersion(activeDraft.version);
    setSaveState('saved');
  }, [activeDraft?.id]);

  // Verified debounced autosave (persists to PostgreSQL before showing "Saved")
  const persistDraft = async (kind: 'autosave' | 'manual', note?: string) => {
    if (!activeDraftId || !draftTitle.trim() || draftSections.length === 0) return;
    setSaveState('saving');
    try {
      const { data } = await apiClient.put<{ document: WritingDocument; persisted: boolean; savedAt: string; version: number }>(
        `/workspace/writing/${activeDraftId}`,
        { title: draftTitle, sections: draftSections, saveKind: kind, versionNote: note }
      );
      if (!data.persisted) throw new Error('Database did not confirm persistence.');
      setLastSavedAt(data.savedAt);
      setDraftVersion(data.version);
      setSaveState('saved');
      await qc.invalidateQueries({ queryKey: ['ws-writing'] });
      if (kind === 'manual') toast.success(`Saved version v${data.version} to database.`);
    } catch {
      setSaveState('error');
      toast.error('Autosave failed — your edits are kept locally; click Save to retry.');
    }
  };

  useEffect(() => {
    if (!activeDraftId) return;
    if (skipNextAutosave.current) {
      skipNextAutosave.current = false;
      return;
    }
    setSaveState('dirty');
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = window.setTimeout(() => {
      void persistDraft('autosave');
    }, 2500);
    return () => {
      if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current);
    };
  }, [draftTitle, draftSections]);

  // Handlers
  const handleCreateProject = async () => {
    if (newProjTitle.trim().length < 2) return;
    try {
      const { data } = await apiClient.post<{ project: ResearchProject }>('/workspace/projects', {
        title: newProjTitle.trim(),
        description: newProjDesc.trim(),
        domains: newProjDomains.split(',').map((s) => s.trim()).filter(Boolean),
      });
      setNewProjTitle('');
      setNewProjDesc('');
      setNewProjDomains('');
      setSelectedProjId(data.project.id);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['ws-projects'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      toast.success('Research project created.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create project.');
    }
  };

  const handleToggleProjectStatus = async (p: ResearchProject) => {
    const next = p.status === 'archived' ? 'active' : 'archived';
    await apiClient.put(`/workspace/projects/${p.id}`, { status: next, actionNote: next === 'archived' ? 'Archived project' : 'Restored project' });
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['ws-projects'] }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
    ]);
    toast.success(`Project ${next}.`);
  };

  const handleInviteCollab = async () => {
    if (!selectedProj || !collabEmail.trim()) return;
    try {
      await apiClient.post(`/workspace/projects/${selectedProj.id}/collaborators`, { email: collabEmail.trim(), role: collabRole });
      setCollabEmail('');
      await qc.invalidateQueries({ queryKey: ['ws-projects'] });
      toast.success('Collaborator updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Invite failed.');
    }
  };

  const handleRevokeCollab = async (email: string) => {
    if (!selectedProj) return;
    await apiClient.post(`/workspace/projects/${selectedProj.id}/collaborators`, { email, role: 'viewer', revoke: true });
    await qc.invalidateQueries({ queryKey: ['ws-projects'] });
    toast.success(`Revoked access for ${email}.`);
  };

  const handleAddComment = async () => {
    if (!selectedProj || !commentText.trim()) return;
    await apiClient.post(`/workspace/projects/${selectedProj.id}/comments`, { content: commentText.trim() });
    setCommentText('');
    await qc.invalidateQueries({ queryKey: ['ws-projects'] });
  };

  const handleMetaUpdate = async (docId: number, patch: Partial<DocumentLibraryMeta>) => {
    await apiClient.put(`/workspace/library/${docId}/meta`, patch);
    await qc.invalidateQueries({ queryKey: ['ws-library'] });
  };

  const handleCreateCollection = async () => {
    if (newColName.trim().length < 2) return;
    await apiClient.post('/workspace/collections', { name: newColName.trim() });
    setNewColName('');
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['ws-library'] }),
      qc.invalidateQueries({ queryKey: ['collections'] }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
    ]);
    toast.success('Collection created.');
  };

  const handleSaveNote = async () => {
    if (!noteTitle.trim() || !noteContent.trim()) return;
    await apiClient.post('/workspace/notes', {
      title: noteTitle.trim(),
      content: noteContent.trim(),
      projectId: selectedProj?.id ?? null,
      documentId: noteDocId ? Number(noteDocId) : null,
      pageNumber: notePage ? Number(notePage) : null,
      highlightText: noteHighlight.trim() || null,
      noteType: notePage || noteHighlight.trim() ? 'annotation' : 'note',
    });
    setNoteTitle('');
    setNoteContent('');
    setNotePage('');
    setNoteHighlight('');
    await qc.invalidateQueries({ queryKey: ['ws-notes'] });
    toast.success('Note saved.');
  };

  const handleSaveRef = async () => {
    if (!refTitle.trim()) return;
    await apiClient.post('/workspace/references', {
      title: refTitle.trim(),
      authors: refAuthors.split(';').map((s) => s.trim()).filter(Boolean),
      year: refYear ? Number(refYear) : null,
      journal: refJournal.trim(),
      doi: refDoi.trim(),
      metadataVerified: false,
    });
    setRefTitle('');
    setRefAuthors('');
    setRefYear('');
    setRefJournal('');
    setRefDoi('');
    await qc.invalidateQueries({ queryKey: ['ws-refs'] });
    toast.success('Reference saved.');
  };

  const handleImportRefs = async () => {
    if (importText.trim().length < 5) return;
    const { data } = await apiClient.post<{ importedCount: number }>('/workspace/references/import', {
      format: importFormat,
      content: importText,
    });
    setImportText('');
    await qc.invalidateQueries({ queryKey: ['ws-refs'] });
    toast.success(`Imported ${data.importedCount} reference(s). Verify metadata before publishing.`);
  };

  const handleCreateDraft = async () => {
    if (newDraftTitle.trim().length < 2) return;
    const { data } = await apiClient.post<{ document: WritingDocument }>('/workspace/writing', {
      title: newDraftTitle.trim(),
      docType: newDraftType,
      projectId: selectedProj?.id ?? null,
    });
    setNewDraftTitle('');
    await qc.invalidateQueries({ queryKey: ['ws-writing'] });
    setActiveDraftId(data.document.id);
    toast.success('Draft created.');
  };

  const handleAiAssist = async (idx: number) => {
    const sec = draftSections[idx];
    if (!sec) return;
    setAiWorkingIdx(idx);
    try {
      const { data } = await apiClient.post<{ text: string }>('/workspace/writing/assist', {
        mode: aiMode,
        sectionHeading: sec.heading,
        currentText: sec.content,
        sourceDocumentIds: activeDraft?.sourceDocumentIds ?? libraryItems.slice(0, 3).map((d) => d.id),
      });
      setDraftSections((prev) => prev.map((s, i) => (i === idx ? { ...s, content: data.text } : s)));
      toast.success(`Applied ${aiMode.replace(/_/g, ' ')} suggestion.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI assist failed.');
    } finally {
      setAiWorkingIdx(null);
    }
  };

  const handleExport = async (format: ExportFormat) => {
    if (!activeDraftId) return;
    try {
      const res = await apiClient.get(`/workspace/writing/${activeDraftId}/export?format=${format}&style=${exportStyle}`, {
        responseType: 'blob',
      });
      const blob = res.data as Blob;
      const ext = format === 'markdown' ? 'md' : format === 'bibtex' ? 'bib' : format;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${draftTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'naroka-draft'}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Validated ${format.toUpperCase()} exported.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleBuildReview = async () => {
    if (revDocIds.length < 2) {
      toast.error('Select at least 2 papers.');
      return;
    }
    setBuildingRev(true);
    try {
      const { data } = await apiClient.post<{ document: WritingDocument }>('/workspace/literature-review/generate', {
        documentIds: revDocIds,
        title: revTitle.trim() || undefined,
        projectId: selectedProj?.id ?? null,
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['ws-writing'] }), qc.invalidateQueries({ queryKey: ['ws-refs'] })]);
      setActiveDraftId(data.document.id);
      setActiveTab('writing');
      toast.success('Literature review draft generated in Writing Studio.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to build review.');
    } finally {
      setBuildingRev(false);
    }
  };

  const handleAddMilestone = async () => {
    if (!selectedProj || msTitle.trim().length < 2) return;
    await apiClient.post('/workspace/milestones', {
      projectId: selectedProj.id,
      title: msTitle.trim(),
      dueDate: msDue || null,
      kind: msKind,
      status: 'pending',
    });
    setMsTitle('');
    setMsDue('');
    await Promise.all([qc.invalidateQueries({ queryKey: ['ws-milestones'] }), qc.invalidateQueries({ queryKey: ['ws-projects'] })]);
    toast.success('Added to project timeline.');
  };

  const toggleMilestone = async (m: ProjectMilestone) => {
    const next = m.status === 'completed' ? 'pending' : 'completed';
    await apiClient.post('/workspace/milestones', { ...m, status: next });
    await Promise.all([qc.invalidateQueries({ queryKey: ['ws-milestones'] }), qc.invalidateQueries({ queryKey: ['ws-projects'] })]);
  };

  const wordTotal = useMemo(() => drafts.reduce((s, d) => s + d.wordCount, 0), [drafts]);

  const tabItems: Array<{ value: WorkspaceTab; label: string }> = [
    { value: 'projects', label: 'Projects & Collab' },
    { value: 'library', label: 'Smart Library' },
    { value: 'notes', label: 'Notes & Annotations' },
    { value: 'citations', label: 'Citations' },
    { value: 'writing', label: 'Writing Studio' },
    { value: 'review', label: 'Literature Review' },
    { value: 'timeline', label: 'Timeline & Search' },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Workspace & Writing Studio"
        description="Unified projects, smart library, multi-collections, page annotations, verified citations (6 styles), autosaved scientific writing, literature review builder, and validated exports."
      />

      <Tabs items={tabItems} value={activeTab} onChange={setActiveTab} />

      {projectsLoading || libraryLoading ? (
        <SkeletonRows rows={6} />
      ) : activeTab === 'projects' ? (
        /* ======================== 1. PROJECTS & COLLABORATION ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="space-y-4">
            <Panel className="p-4 space-y-3">
              <div className="text-sm font-semibold text-fg flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-primary-text" />
                New Research Project
              </div>
              <Input value={newProjTitle} onChange={(e) => setNewProjTitle(e.target.value)} placeholder="Project title" />
              <Textarea rows={2} value={newProjDesc} onChange={(e) => setNewProjDesc(e.target.value)} placeholder="Objectives / scope" />
              <Input value={newProjDomains} onChange={(e) => setNewProjDomains(e.target.value)} placeholder="Domains (comma-separated)" />
              <Button onClick={() => void handleCreateProject()} disabled={newProjTitle.trim().length < 2} className="w-full">
                <Plus className="w-4 h-4" /> Create Project
              </Button>
            </Panel>

            <Panel className="p-3 space-y-1.5">
              {projects.length === 0 ? (
                <p className="text-xs text-fg-muted p-3 text-center">No projects yet.</p>
              ) : (
                projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedProjId(p.id)}
                    className={`w-full text-left p-3 rounded-lg border text-xs cursor-pointer ${
                      selectedProj?.id === p.id ? 'bg-primary-subtle border-primary/50 text-fg' : 'bg-surface-muted border-border text-fg-secondary'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{p.title}</span>
                      <span className="text-[10px] uppercase text-primary-text">{p.myRole}</span>
                    </div>
                    <div className="text-[11px] text-fg-muted mt-1">{p.status} · {p.progressPercent ?? 0}% done · {p.documentIds.length} papers</div>
                  </button>
                ))
              )}
            </Panel>
          </div>

          <div className="lg:col-span-2 space-y-4">
            {!selectedProj ? (
              <Panel className="p-8">
                <EmptyState icon={<Briefcase className="w-6 h-6" />} title="Select or create a research project" description="Organize papers, milestones, notes, drafts, and collaborators under one project." />
              </Panel>
            ) : (
              <>
                <Panel className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-fg">{selectedProj.title}</h2>
                      <p className="text-xs text-fg-secondary mt-1">{selectedProj.description || 'No description provided.'}</p>
                    </div>
                    {selectedProj.myRole !== 'viewer' && (
                      <Button size="sm" variant="secondary" onClick={() => void handleToggleProjectStatus(selectedProj)}>
                        <Archive className="w-3.5 h-3.5" />
                        {selectedProj.status === 'archived' ? 'Restore' : 'Archive'}
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedProj.domains.map((d) => (
                      <span key={d} className="px-2 py-0.5 rounded bg-primary-subtle border border-primary/35 text-[11px] text-primary-text">{d}</span>
                    ))}
                  </div>
                  <div className="w-full h-2 rounded-full bg-surface-muted overflow-hidden">
                    <div className="h-full bg-primary transition-all" style={{ width: `${selectedProj.progressPercent ?? 0}%` }} />
                  </div>
                </Panel>

                <Panel className="p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-fg flex items-center gap-2"><Users className="w-4 h-4 text-primary-text" /> Collaborators & Permissions</h3>
                  {selectedProj.myRole === 'owner' && (
                    <div className="flex flex-wrap gap-2">
                      <Input className="flex-1 min-w-[200px]" value={collabEmail} onChange={(e) => setCollabEmail(e.target.value)} placeholder="collaborator@university.edu" />
                      <Select className="w-32" value={collabRole} onChange={(e) => setCollabRole(e.target.value as 'viewer' | 'editor')}>
                        <option value="viewer">Viewer</option>
                        <option value="editor">Editor</option>
                      </Select>
                      <Button size="sm" onClick={() => void handleInviteCollab()}>Invite</Button>
                    </div>
                  )}
                  <div className="space-y-1.5 text-xs">
                    {selectedProj.collaborators.length === 0 ? (
                      <span className="text-fg-muted">Private project (no collaborators invited).</span>
                    ) : (
                      selectedProj.collaborators.map((c) => (
                        <div key={c.email} className="flex items-center justify-between p-2 rounded bg-surface-muted border border-border">
                          <span>{c.email} — <strong className="uppercase text-[10px]">{c.role}</strong> ({c.status})</span>
                          {selectedProj.myRole === 'owner' && c.status === 'active' && (
                            <Button size="sm" variant="ghost" onClick={() => void handleRevokeCollab(c.email)}>Revoke</Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </Panel>

                <Panel className="p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-fg">Project Discussion & Activity</h3>
                  <div className="flex gap-2">
                    <Input value={commentText} onChange={(e) => setCommentText(e.target.value)} placeholder="Add a project comment…" />
                    <Button size="sm" onClick={() => void handleAddComment()} disabled={!commentText.trim()}>Post</Button>
                  </div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto text-xs">
                    {selectedProj.comments.map((c) => (
                      <div key={c.id} className="p-2.5 rounded bg-surface-muted border border-border">
                        <div className="text-[10px] text-fg-muted">{c.authorEmail} · {formatDate(c.createdAt)}</div>
                        <div className="text-fg mt-0.5">{c.content}</div>
                      </div>
                    ))}
                  </div>
                </Panel>
              </>
            )}
          </div>
        </div>
      ) : activeTab === 'library' ? (
        /* ======================== 2. SMART LIBRARY & COLLECTIONS ======================== */
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 text-xs">
            <Panel className="p-3"><div className="text-fg-muted">Total</div><div className="text-xl font-semibold text-fg">{libraryRes?.readingStats.total ?? 0}</div></Panel>
            <Panel className="p-3"><div className="text-fg-muted">Unread</div><div className="text-xl font-semibold text-fg">{libraryRes?.readingStats.unread ?? 0}</div></Panel>
            <Panel className="p-3"><div className="text-fg-muted">Reading</div><div className="text-xl font-semibold text-primary-text">{libraryRes?.readingStats.reading ?? 0}</div></Panel>
            <Panel className="p-3"><div className="text-fg-muted">Completed</div><div className="text-xl font-semibold text-success">{libraryRes?.readingStats.completed ?? 0}</div></Panel>
            <Panel className="p-3"><div className="text-fg-muted">Favorites</div><div className="text-xl font-semibold text-warning">{libraryRes?.readingStats.favorites ?? 0}</div></Panel>
            <Panel className="p-3"><div className="text-fg-muted">Duplicates</div><div className="text-xl font-semibold text-error">{libraryRes?.readingStats.duplicates ?? 0}</div></Panel>
          </div>

          <Panel className="p-4 flex flex-wrap items-center gap-2.5">
            <Input className="flex-1 min-w-[200px]" value={libQ} onChange={(e) => setLibQ(e.target.value)} placeholder="Search title, author, DOI, keyword, domain…" />
            <Select className="w-36" value={libStatus} onChange={(e) => setLibStatus(e.target.value as ReadingStatus | 'all')}>
              <option value="all">All Statuses</option>
              <option value="unread">Unread</option>
              <option value="reading">Reading</option>
              <option value="completed">Completed</option>
            </Select>
            <Select className="w-36" value={libSort} onChange={(e) => setLibSort(e.target.value as 'date' | 'title' | 'relevance')}>
              <option value="date">Newest</option>
              <option value="title">Title A–Z</option>
              <option value="relevance">Relevance</option>
            </Select>
            <Button size="sm" variant={libFavOnly ? 'primary' : 'secondary'} onClick={() => setLibFavOnly((v) => !v)}>
              <Star className="w-3.5 h-3.5" /> Favorites
            </Button>
            <Button size="sm" variant={libShowArchived ? 'primary' : 'secondary'} onClick={() => setLibShowArchived((v) => !v)}>
              Archived
            </Button>
          </Panel>

          <Panel className="p-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLibCollection(null)}
              className={`px-3 py-1 rounded border text-xs cursor-pointer ${libCollection === null ? 'bg-primary-subtle border-primary/50 text-primary-text' : 'border-border text-fg-secondary'}`}
            >
              All Collections
            </button>
            {collections.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setLibCollection(c.id)}
                className={`px-3 py-1 rounded border text-xs cursor-pointer ${libCollection === c.id ? 'bg-primary-subtle border-primary/50 text-primary-text' : 'border-border text-fg-secondary'}`}
              >
                {c.name} ({c.paperCount})
              </button>
            ))}
            <div className="flex items-center gap-1.5 ml-auto">
              <Input className="w-44 h-8 text-xs" value={newColName} onChange={(e) => setNewColName(e.target.value)} placeholder="New collection…" />
              <Button size="sm" onClick={() => void handleCreateCollection()} disabled={newColName.trim().length < 2}>
                <FolderPlus className="w-3.5 h-3.5" /> Add
              </Button>
            </div>
          </Panel>

          <div className="space-y-2.5">
            {libraryItems.length === 0 ? (
              <Panel className="p-8"><EmptyState icon={<Library className="w-6 h-6" />} title="No matching papers" description="Try adjusting search or filters." /></Panel>
            ) : (
              libraryItems.map((item) => (
                <Panel key={item.id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleMetaUpdate(item.id, { isFavorite: !item.meta.isFavorite })}
                        className={`cursor-pointer ${item.meta.isFavorite ? 'text-warning' : 'text-fg-muted hover:text-fg'}`}
                        aria-label="Toggle favorite"
                      >
                        <Star className="w-4 h-4" fill={item.meta.isFavorite ? 'currentColor' : 'none'} />
                      </button>
                      <span className="text-sm font-semibold text-fg truncate">{item.title}</span>
                      {item.isDuplicate && <span className="text-[10px] font-semibold uppercase text-error">Duplicate</span>}
                    </div>
                    <div className="text-xs text-fg-secondary">
                      {item.authors.slice(0, 3).join(', ') || 'Authors not reported'} · {item.publicationYear ?? 'n.d.'} · {item.primaryDiscipline.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Select
                      className="w-32 h-8 text-xs"
                      value={item.meta.readingStatus}
                      onChange={(e) => void handleMetaUpdate(item.id, { readingStatus: e.target.value as ReadingStatus })}
                    >
                      <option value="unread">Unread</option>
                      <option value="reading">Reading</option>
                      <option value="completed">Completed</option>
                    </Select>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleMetaUpdate(item.id, { isArchived: !item.meta.isArchived })}
                    >
                      {item.meta.isArchived ? 'Unarchive' : 'Archive'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void apiClient.post(`/workspace/references/extract/${item.id}`).then(() => {
                          void qc.invalidateQueries({ queryKey: ['ws-refs'] });
                          toast.success('Extracted reference metadata (verify before citing).');
                        });
                      }}
                    >
                      <Quote className="w-3.5 h-3.5" /> Cite
                    </Button>
                  </div>
                </Panel>
              ))
            )}
          </div>
        </div>
      ) : activeTab === 'notes' ? (
        /* ======================== 3. NOTES & ANNOTATIONS ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Panel className="p-4 space-y-3 h-fit">
            <div className="text-sm font-semibold text-fg flex items-center gap-2"><StickyNote className="w-4 h-4 text-primary-text" /> Add Note / Page Annotation</div>
            <Input value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} placeholder="Title" />
            <div className="grid grid-cols-2 gap-2">
              <Select value={noteDocId} onChange={(e) => setNoteDocId(e.target.value)}>
                <option value="">No paper</option>
                {libraryItems.map((d) => <option key={d.id} value={d.id}>{d.title.slice(0, 30)}</option>)}
              </Select>
              <Input type="number" min={1} value={notePage} onChange={(e) => setNotePage(e.target.value)} placeholder="Page #" />
            </div>
            <Textarea rows={2} value={noteHighlight} onChange={(e) => setNoteHighlight(e.target.value)} placeholder="Highlighted passage (optional)" />
            <Textarea rows={4} value={noteContent} onChange={(e) => setNoteContent(e.target.value)} placeholder="Your research note…" />
            <Button onClick={() => void handleSaveNote()} disabled={!noteTitle.trim() || !noteContent.trim()} className="w-full">Save Note</Button>
          </Panel>

          <div className="lg:col-span-2 space-y-3">
            <Input value={noteSearch} onChange={(e) => setNoteSearch(e.target.value)} placeholder="Search notes & highlights…" />
            {notes.length === 0 ? (
              <Panel className="p-8"><EmptyState icon={<StickyNote className="w-6 h-6" />} title="No notes yet" description="Capture highlights and page-linked annotations here." /></Panel>
            ) : (
              notes.map((n) => (
                <Panel key={n.id} className="p-4 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-sm font-semibold text-fg">{n.title}</span>
                      <span className="ml-2 text-[10px] uppercase text-primary-text">{n.noteType} · v{n.version}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void apiClient.delete(`/workspace/notes/${n.id}`).then(() => qc.invalidateQueries({ queryKey: ['ws-notes'] }))}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                  {n.highlightText && <blockquote className="pl-3 border-l-2 border-primary italic text-fg-secondary">&ldquo;{n.highlightText}&rdquo;</blockquote>}
                  <p className="text-fg-secondary whitespace-pre-wrap">{n.content}</p>
                  <div className="flex items-center gap-3 text-[11px] text-fg-muted">
                    {n.documentId && (
                      <button
                        type="button"
                        onClick={() => {
                          setViewerDocId(n.documentId!);
                          setViewerPage(n.pageNumber || 1);
                          setViewerQuote(n.highlightText ?? undefined);
                        }}
                        className="inline-flex items-center gap-1 text-primary-text hover:underline cursor-pointer"
                      >
                        <BookOpen className="w-3 h-3" /> {n.documentTitle ?? `Paper #${n.documentId}`} {n.pageNumber ? `· p.${n.pageNumber}` : ''}
                      </button>
                    )}
                    <span>{formatDate(n.updatedAt)}</span>
                  </div>
                </Panel>
              ))
            )}
          </div>
        </div>
      ) : activeTab === 'citations' ? (
        /* ======================== 4. CITATION MANAGEMENT ENGINE ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            <Panel className="p-4 space-y-2.5">
              <div className="text-sm font-semibold text-fg">Add Reference Manually</div>
              <Input value={refTitle} onChange={(e) => setRefTitle(e.target.value)} placeholder="Title (required)" />
              <Input value={refAuthors} onChange={(e) => setRefAuthors(e.target.value)} placeholder="Authors (semicolon-separated)" />
              <div className="grid grid-cols-3 gap-2">
                <Input type="number" value={refYear} onChange={(e) => setRefYear(e.target.value)} placeholder="Year" />
                <Input value={refJournal} onChange={(e) => setRefJournal(e.target.value)} placeholder="Journal" />
                <Input value={refDoi} onChange={(e) => setRefDoi(e.target.value)} placeholder="DOI" />
              </div>
              <Button size="sm" onClick={() => void handleSaveRef()} disabled={!refTitle.trim()}>Save Reference</Button>
            </Panel>

            <Panel className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-fg flex items-center gap-2"><Upload className="w-4 h-4 text-primary-text" /> Import BibTeX / RIS</span>
                <Select className="w-28 h-8 text-xs" value={importFormat} onChange={(e) => setImportFormat(e.target.value as 'bibtex' | 'ris')}>
                  <option value="bibtex">BibTeX</option>
                  <option value="ris">RIS</option>
                </Select>
              </div>
              <Textarea rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder="Paste BibTeX (@article{...}) or RIS (TY  - JOUR...) entries" />
              <Button size="sm" variant="secondary" onClick={() => void handleImportRefs()} disabled={importText.trim().length < 5}>Import</Button>
            </Panel>
          </div>

          <Panel className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Select className="w-36 h-8 text-xs" value={citStyle} onChange={(e) => setCitStyle(e.target.value as CitationStyle)}>
                {CITATION_STYLES.map((s) => <option key={s} value={s}>{s.toUpperCase()}</option>)}
              </Select>
              <div className="flex gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => downloadTextFile('naroka-references.bib', refsRes?.bibtex ?? '', 'application/x-bibtex')}>.bib</Button>
                <Button size="sm" variant="secondary" onClick={() => downloadTextFile('naroka-references.ris', refsRes?.ris ?? '', 'application/x-research-info-systems')}>.ris</Button>
              </div>
            </div>
            <pre className="p-3 rounded-lg bg-surface-muted border border-border text-xs text-fg whitespace-pre-wrap max-h-56 overflow-y-auto font-mono">
              {refsRes?.formattedBibliography || 'No references saved yet.'}
            </pre>
            <div className="space-y-1.5 max-h-60 overflow-y-auto text-xs">
              {references.map((r) => (
                <div key={r.id} className="p-2.5 rounded bg-surface-muted border border-border flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-fg truncate">{r.title}</div>
                    <div className="text-[11px] text-fg-muted">
                      {r.incompleteFields.length > 0 && <span className="text-warning mr-2">Incomplete: {r.incompleteFields.join(', ')}</span>}
                      {r.duplicateOfId && <span className="text-error">Possible Duplicate</span>}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void apiClient.delete(`/workspace/references/${r.id}`).then(() => qc.invalidateQueries({ queryKey: ['ws-refs'] }))}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      ) : activeTab === 'writing' ? (
        /* ======================== 5. SCIENTIFIC WRITING STUDIO ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          <div className="space-y-3">
            <Panel className="p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-fg flex items-center gap-1.5"><FilePlus2 className="w-4 h-4 text-primary-text" /> New Draft</div>
              <Input value={newDraftTitle} onChange={(e) => setNewDraftTitle(e.target.value)} placeholder="Draft title" />
              <Select value={newDraftType} onChange={(e) => setNewDraftType(e.target.value as WritingDocType)}>
                {DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
              <Button size="sm" className="w-full" onClick={() => void handleCreateDraft()} disabled={newDraftTitle.trim().length < 2}>Create</Button>
            </Panel>
            <Panel className="p-2.5 space-y-1">
              {drafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setActiveDraftId(d.id)}
                  className={`w-full text-left p-2.5 rounded-lg border text-xs cursor-pointer ${
                    activeDraftId === d.id ? 'bg-primary-subtle border-primary/50 text-fg' : 'border-transparent hover:bg-surface-hover text-fg-secondary'
                  }`}
                >
                  <div className="font-medium truncate">{d.title}</div>
                  <div className="text-[10px] text-fg-muted">v{d.version} · {d.wordCount} words</div>
                </button>
              ))}
            </Panel>
          </div>

          <div className="lg:col-span-3 space-y-4">
            {!activeDraft ? (
              <Panel className="p-8"><EmptyState icon={<PenTool className="w-6 h-6" />} title="Open or create a draft" description="Structured academic writing with verified database autosave, version history, grounded AI assist, and validated PDF/DOCX/MD/TXT/BibTeX/RIS export." /></Panel>
            ) : (
              <>
                <Panel className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Input className="flex-1 min-w-[220px] font-semibold" value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} />
                    <div className="flex items-center gap-2 text-xs">
                      <span className={saveState === 'error' ? 'text-error' : saveState === 'saved' ? 'text-success' : 'text-warning'}>
                        {saveState === 'saving' ? 'Saving…' : saveState === 'dirty' ? 'Unsaved' : saveState === 'error' ? 'Save failed' : `Saved v${draftVersion}${lastSavedAt ? ` · ${new Date(lastSavedAt).toLocaleTimeString()}` : ''}`}
                      </span>
                      <Button size="sm" onClick={() => void persistDraft('manual', 'Manual save')}>
                        <Save className="w-3.5 h-3.5" /> Save
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border">
                    <Select className="w-28 h-8 text-xs" value={exportStyle} onChange={(e) => setExportStyle(e.target.value as CitationStyle)}>
                      {CITATION_STYLES.map((s) => <option key={s} value={s}>{s.toUpperCase()}</option>)}
                    </Select>
                    {(['pdf', 'docx', 'markdown', 'txt', 'bibtex', 'ris'] as ExportFormat[]).map((f) => (
                      <Button key={f} size="sm" variant="secondary" onClick={() => void handleExport(f)}>
                        <Download className="w-3 h-3" /> {f.toUpperCase()}
                      </Button>
                    ))}
                  </div>
                </Panel>

                {draftSections.map((sec, idx) => (
                  <Panel key={sec.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Input
                        className="max-w-sm font-medium"
                        value={sec.heading}
                        onChange={(e) => setDraftSections((prev) => prev.map((s, i) => (i === idx ? { ...s, heading: e.target.value } : s)))}
                      />
                      <div className="flex items-center gap-1.5">
                        <Select className="w-32 h-8 text-xs" value={aiMode} onChange={(e) => setAiMode(e.target.value as typeof aiMode)}>
                          <option value="draft">AI Draft</option>
                          <option value="improve">Improve</option>
                          <option value="grammar">Grammar</option>
                          <option value="academic_tone">Academic Tone</option>
                        </Select>
                        <Button size="sm" variant="secondary" loading={aiWorkingIdx === idx} onClick={() => void handleAiAssist(idx)}>
                          <Sparkles className="w-3.5 h-3.5" /> Assist
                        </Button>
                      </div>
                    </div>
                    <Textarea
                      rows={5}
                      value={sec.content}
                      onChange={(e) => setDraftSections((prev) => prev.map((s, i) => (i === idx ? { ...s, content: e.target.value } : s)))}
                      placeholder={`Write ${sec.heading}…`}
                    />
                  </Panel>
                ))}

                <Panel className="p-4 space-y-2">
                  <div className="text-xs font-semibold text-fg flex items-center gap-1.5"><History className="w-4 h-4 text-primary-text" /> Version History</div>
                  <div className="flex flex-wrap gap-2">
                    {activeDraft.versions.slice(0, 8).map((v) => (
                      <button
                        key={v.version}
                        type="button"
                        onClick={() =>
                          void apiClient.post(`/workspace/writing/${activeDraft.id}/restore/${v.version}`).then((res) => {
                            const d = res.data.document as WritingDocument;
                            setDraftTitle(d.title);
                            setDraftSections(d.sections);
                            setDraftVersion(d.version);
                            void qc.invalidateQueries({ queryKey: ['ws-writing'] });
                            toast.success(`Restored version v${v.version}.`);
                          })
                        }
                        className="px-2.5 py-1 rounded border border-border bg-surface-muted text-[11px] text-fg-secondary hover:text-fg cursor-pointer inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> v{v.version} · {v.wordCount}w ({v.note})
                      </button>
                    ))}
                  </div>
                </Panel>
              </>
            )}
          </div>
        </div>
      ) : activeTab === 'review' ? (
        /* ======================== 6. LITERATURE REVIEW BUILDER ======================== */
        <Panel className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-fg">Literature Review Builder</h2>
              <p className="text-xs text-fg-secondary">Select 2–8 library papers to synthesize themes, methodologies, limitations, and gaps into an editable, traceable Writing Studio draft.</p>
            </div>
            <Button onClick={() => void handleBuildReview()} loading={buildingRev} disabled={revDocIds.length < 2}>
              Generate Review Draft ({revDocIds.length})
            </Button>
          </div>
          <Input className="max-w-md" value={revTitle} onChange={(e) => setRevTitle(e.target.value)} placeholder="Optional literature review title" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {libraryItems.map((item) => {
              const checked = revDocIds.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setRevDocIds((prev) => (checked ? prev.filter((x) => x !== item.id) : prev.length < 8 ? [...prev, item.id] : prev))}
                  className={`text-left p-3 rounded-lg border text-xs cursor-pointer ${checked ? 'bg-primary-subtle border-primary/50 text-fg' : 'bg-surface-muted border-border text-fg-secondary'}`}
                >
                  <div className="font-medium line-clamp-2">{item.title}</div>
                  <div className="text-[11px] text-fg-muted mt-1">{item.publicationYear ?? 'n.d.'} · {item.primaryDiscipline.replace(/_/g, ' ')}</div>
                </button>
              );
            })}
          </div>
        </Panel>
      ) : (
        /* ======================== 7. TIMELINE & GLOBAL SEARCH ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Panel className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2"><CalendarClock className="w-4 h-4 text-primary-text" /> Project Timeline & Progress</h2>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded bg-surface-muted border border-border">Reading Complete: <strong>{libraryRes?.readingStats.completed ?? 0}/{libraryRes?.readingStats.total ?? 0}</strong></div>
              <div className="p-3 rounded bg-surface-muted border border-border">Writing Volume: <strong>{wordTotal} words</strong></div>
            </div>
            {selectedProj && (
              <div className="flex flex-wrap gap-2">
                <Input className="flex-1 min-w-[160px]" value={msTitle} onChange={(e) => setMsTitle(e.target.value)} placeholder="New milestone or task" />
                <Input className="w-36" type="date" value={msDue} onChange={(e) => setMsDue(e.target.value)} />
                <Select className="w-28" value={msKind} onChange={(e) => setMsKind(e.target.value as 'milestone' | 'task')}>
                  <option value="milestone">Milestone</option>
                  <option value="task">Task</option>
                </Select>
                <Button size="sm" onClick={() => void handleAddMilestone()} disabled={msTitle.trim().length < 2}>Add</Button>
              </div>
            )}
            <div className="space-y-2 text-xs">
              {milestones.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void toggleMilestone(m)}
                  className="w-full text-left p-2.5 rounded bg-surface-muted border border-border flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className={`inline-flex items-center gap-2 ${m.status === 'completed' ? 'line-through text-fg-muted' : 'text-fg'}`}>
                    <CheckCircle2 className={`w-4 h-4 ${m.status === 'completed' ? 'text-success' : 'text-fg-muted'}`} />
                    {m.title}
                  </span>
                  <span className="text-[11px] text-fg-muted">{m.dueDate ?? m.kind}</span>
                </button>
              ))}
            </div>
          </Panel>

          <Panel className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2"><Search className="w-4 h-4 text-primary-text" /> Global Research Search</h2>
            <Input value={globalQ} onChange={(e) => setGlobalQ(e.target.value)} placeholder="Search papers, projects, collections, notes, references, drafts…" />
            <div className="space-y-2 max-h-96 overflow-y-auto text-xs">
              {(searchRes?.hits ?? []).map((h) => (
                <div key={`${h.kind}-${h.id}`} className="p-3 rounded bg-surface-muted border border-border space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-fg">{h.title}</span>
                    <span className="text-[10px] uppercase text-primary-text">{h.kind}</span>
                  </div>
                  <p className="text-fg-secondary line-clamp-2">{h.snippet}</p>
                </div>
              ))}
              {globalQ.trim().length >= 2 && (searchRes?.hits ?? []).length === 0 && (
                <p className="text-fg-muted">No matching items across your workspace.</p>
              )}
            </div>
          </Panel>
        </div>
      )}

      <PageViewerDrawer
        documentId={viewerDocId}
        initialPage={viewerPage}
        highlightExcerpt={viewerQuote}
        onClose={() => setViewerDocId(null)}
      />
    </div>
  );
}
