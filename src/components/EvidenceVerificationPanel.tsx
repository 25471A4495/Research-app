import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitCompare,
  HelpCircle,
  Info,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Table2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { formatDate } from '../utils/format.ts';
import { Button, EmptyState, ErrorBanner, Panel, Select, SkeletonRows } from './ui.tsx';

export type VerificationStatus =
  | 'directly_supported'
  | 'partially_supported'
  | 'not_supported'
  | 'conflicting_evidence'
  | 'insufficient_evidence';

export type EpistemicType =
  | 'demonstrated_finding'
  | 'hypothesis'
  | 'author_opinion'
  | 'methodological_statement'
  | 'limitation_report'
  | 'future_recommendation';

export interface EvidenceQualityCriterion {
  id: string;
  label: string;
  rating: 'met' | 'partial' | 'missing' | 'not_applicable';
  detail: string;
}

export interface EvidenceQualityAssessment {
  strengthTier: 'strong' | 'moderate' | 'limited' | 'preliminary' | 'insufficient';
  summary: string;
  statisticalSignificanceDetected: boolean;
  statisticalSignificanceNote: string;
  criteria: EvidenceQualityCriterion[];
  crossStudyConsistency: string;
}

export interface VerificationEvidenceRef {
  pageNumber: number;
  paperSection: string;
  quote: string;
  surroundingContext: string;
  chunkIndex: number | null;
  retrievalScore: number;
  semanticScore: number;
  lexicalScore: number;
  quoteVerified: boolean;
  quoteMatchType: 'exact' | 'lexical' | 'unverified';
  quoteOverlap: number;
  hasTableCue: boolean;
  hasStatisticalCue: boolean;
  ocrUncertain: boolean;
  documentId?: number;
  documentTitle?: string;
  authors?: string[];
  publicationYear?: number | null;
  stance?: 'supporting' | 'contradicting' | 'qualifying' | 'context';
  rerankMethod?: string;
}

export interface VerificationContradiction {
  id: string;
  comparisonType:
    | 'abstract_vs_results'
    | 'results_vs_conclusion'
    | 'cross_section'
    | 'table_vs_narrative'
    | 'summary_vs_source'
    | 'cross_paper';
  classification: 'true_contradiction' | 'context_difference';
  severity: 'high' | 'medium' | 'low';
  description: string;
  statementA: string;
  sectionA: string;
  pageA: number | null;
  statementB: string;
  sectionB: string;
  pageB: number | null;
  contextExplanation: string;
  documentIdA?: number;
  documentTitleA?: string;
  documentIdB?: number;
  documentTitleB?: string;
  disagreementAxis?: string;
}

export interface VerificationRun {
  id: number;
  documentId: number;
  analysisVersion: number;
  detectedDomain: string;
  domainCriteria: string[];
  extractionMethod: string;
  ocrCaution: boolean;
  modelUsed: string;
  totalClaims: number;
  directlySupportedCount: number;
  partiallySupportedCount: number;
  notSupportedCount: number;
  conflictingEvidenceCount?: number;
  insufficientEvidenceCount: number;
  contradictionCount: number;
  contextDifferenceCount: number;
  avgRetrievalScoreBps: number;
  latencyMs: number;
  contradictions: VerificationContradiction[];
  summary: string;
  retrievalStats: {
    totalChunksSearched: number;
    embeddingsAvailable: boolean;
    lexicalFallbackUsed: boolean;
    avgRetrievalMs: number;
    verifiedQuotesCount: number;
    unverifiedQuotesRejected: number;
    ocrPagesPresent: boolean;
    pageReferenceValidityRate: number;
    ragEngine?: string;
    vectorBackend?: string;
    conflictingEvidenceCount?: number;
  } | null;
  createdAt: string;
}

export interface VerificationClaim {
  id: number;
  claimId: string;
  claimStatement: string;
  researchDomain: string;
  claimCategory: string;
  epistemicType?: EpistemicType;
  sourceSection: string;
  status: VerificationStatus;
  reasoning: string;
  evidenceLimitations: string;
  primaryPageNumber: number | null;
  primarySection: string | null;
  evidenceRefs: VerificationEvidenceRef[];
  numericMismatches: string[];
  quoteVerifiedCount: number;
  downgradedReason: string | null;
  hasConflict: boolean;
  confidenceBps: number;
  qualityAssessment?: EvidenceQualityAssessment;
}

interface VerificationReportResponse {
  run: VerificationRun | null;
  claims: VerificationClaim[];
  isStale: boolean;
  hasAnalysis: boolean;
  cached?: boolean;
}

const DOMAIN_OPTIONS = [
  { id: 'auto', label: 'Auto-detect domain' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'computer_science', label: 'Computer Science' },
  { id: 'medicine', label: 'Medicine' },
  { id: 'pharmacy', label: 'Pharmacy' },
  { id: 'biotechnology', label: 'Biotechnology' },
  { id: 'biology', label: 'Biology' },
  { id: 'chemistry', label: 'Chemistry' },
  { id: 'physics', label: 'Physics' },
  { id: 'agriculture', label: 'Agriculture' },
  { id: 'psychology', label: 'Psychology' },
  { id: 'economics', label: 'Economics' },
  { id: 'interdisciplinary', label: 'Interdisciplinary' },
];

export const STATUS_META: Record<
  VerificationStatus,
  { label: string; tone: string; border: string; bg: string; Icon: typeof CheckCircle2 }
> = {
  directly_supported: {
    label: 'Directly Supported',
    tone: 'text-success',
    border: 'border-success/30',
    bg: 'bg-success-subtle',
    Icon: CheckCircle2,
  },
  partially_supported: {
    label: 'Partially Supported',
    tone: 'text-warning',
    border: 'border-warning/30',
    bg: 'bg-warning-subtle',
    Icon: AlertTriangle,
  },
  not_supported: {
    label: 'Not Supported',
    tone: 'text-error',
    border: 'border-error/30',
    bg: 'bg-error-subtle',
    Icon: XCircle,
  },
  conflicting_evidence: {
    label: 'Conflicting Evidence',
    tone: 'text-primary-text',
    border: 'border-primary/40',
    bg: 'bg-primary-subtle',
    Icon: ShieldAlert,
  },
  insufficient_evidence: {
    label: 'Insufficient Evidence',
    tone: 'text-info',
    border: 'border-info/30',
    bg: 'bg-info-subtle',
    Icon: HelpCircle,
  },
};

export const EPISTEMIC_LABELS: Record<EpistemicType, string> = {
  demonstrated_finding: 'Demonstrated Finding',
  hypothesis: 'Hypothesis',
  author_opinion: 'Author Opinion',
  methodological_statement: 'Methodological Claim',
  limitation_report: 'Reported Limitation',
  future_recommendation: 'Future Recommendation',
};

const STRENGTH_TIER_META: Record<
  EvidenceQualityAssessment['strengthTier'],
  { label: string; tone: string }
> = {
  strong: { label: 'Strong Evidence', tone: 'text-success' },
  moderate: { label: 'Moderate Evidence', tone: 'text-warning' },
  preliminary: { label: 'Preliminary / Interpretive', tone: 'text-info' },
  limited: { label: 'Limited Evidence', tone: 'text-primary-text' },
  insufficient: { label: 'Insufficient Evidence', tone: 'text-fg-muted' },
};

const COMPARISON_LABELS: Record<VerificationContradiction['comparisonType'], string> = {
  abstract_vs_results: 'Abstract vs Results',
  results_vs_conclusion: 'Results vs Conclusion',
  cross_section: 'Cross-Section',
  table_vs_narrative: 'Table vs Narrative',
  summary_vs_source: 'AI Summary vs Source',
  cross_paper: 'Cross-Paper',
};

function domainLabel(id: string): string {
  return DOMAIN_OPTIONS.find((d) => d.id === id)?.label ?? id.replace(/_/g, ' ');
}

function categoryLabel(cat: string): string {
  return cat.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

export function EvidenceVerificationPanel({
  documentId,
  onOpenPage,
}: {
  documentId: number;
  onOpenPage: (pageNumber: number, excerpt?: string) => void;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'all' | VerificationStatus>('all');
  const [search, setSearch] = useState('');
  const [domainChoice, setDomainChoice] = useState('auto');
  const [running, setRunning] = useState(false);
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [expandedContextKey, setExpandedContextKey] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['evidence-verification', documentId],
    queryFn: async () =>
      (await apiClient.get<VerificationReportResponse>(`/verification/${documentId}`)).data,
  });

  const handleRun = async (force = false) => {
    setRunning(true);
    try {
      const payload: { force?: boolean; domainOverride?: string } = { force };
      if (domainChoice !== 'auto') payload.domainOverride = domainChoice;

      const { data: result } = await apiClient.post<VerificationReportResponse>(
        `/verification/${documentId}/run`,
        payload
      );
      queryClient.setQueryData(['evidence-verification', documentId], result);
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(
        result.cached
          ? 'Loaded up-to-date verification report.'
          : `Verified ${result.claims.length} scientific claim${result.claims.length === 1 ? '' : 's'}.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Evidence verification failed.');
    } finally {
      setRunning(false);
    }
  };

  const claims = data?.claims ?? [];
  const run = data?.run ?? null;

  const filteredClaims = useMemo(() => {
    const q = search.trim().toLowerCase();
    return claims.filter((c) => {
      const matchStatus = statusFilter === 'all' || c.status === statusFilter;
      const matchSearch =
        !q ||
        c.claimStatement.toLowerCase().includes(q) ||
        c.claimId.toLowerCase().includes(q) ||
        c.sourceSection.toLowerCase().includes(q) ||
        c.reasoning.toLowerCase().includes(q);
      return matchStatus && matchSearch;
    });
  }, [claims, statusFilter, search]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (error) {
    return (
      <ErrorBanner
        message={error instanceof Error ? error.message : 'Could not load evidence verification.'}
        onRetry={() => refetch()}
      />
    );
  }

  if (!run) {
    return (
      <Panel className="p-6 space-y-5">
        <EmptyState
          icon={<ShieldCheck className="w-5 h-5" />}
          title="No evidence verification run yet"
          description="Extract key scientific claims from this paper's analysis, retrieve grounded passages across all extracted pages, verify quotes and metrics verbatim, and detect potential contradictions using domain-specific criteria."
          action={
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Select
                value={domainChoice}
                onChange={(e) => setDomainChoice(e.target.value)}
                className="w-52 py-2 text-xs"
                aria-label="Research domain verification rubric"
              >
                {DOMAIN_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </Select>
              <Button loading={running} onClick={() => handleRun(true)}>
                <ShieldCheck className="w-4 h-4" />
                Run Evidence Verification
              </Button>
            </div>
          }
        />
      </Panel>
    );
  }

  const trueContradictions = run.contradictions.filter(
    (c) => c.classification === 'true_contradiction'
  );
  const contextDifferences = run.contradictions.filter(
    (c) => c.classification === 'context_difference'
  );

  return (
    <div className="space-y-5">
      {/* Control & Summary Header */}
      <Panel className="p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-base font-semibold text-fg">
                Evidence Verification Report
              </h3>
              <span className="text-xs font-mono text-fg-muted">
                v{run.analysisVersion}
              </span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-surface-muted border border-border text-fg-secondary">
                {domainLabel(run.detectedDomain)}
              </span>
              {data?.isStale && (
                <span className="inline-flex items-center gap-1 text-xs text-warning font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Analysis updated — re-verify recommended
                </span>
              )}
            </div>
            <p className="text-xs text-fg-secondary leading-relaxed">
              {run.summary}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted pt-0.5">
              <span>Verified {formatDate(run.createdAt)}</span>
              <span>·</span>
              <span className="font-mono tabular-nums">{(run.latencyMs / 1000).toFixed(1)}s</span>
              {run.retrievalStats && (
                <>
                  <span>·</span>
                  <span>
                    {run.retrievalStats.totalChunksSearched} chunks searched (
                    {run.retrievalStats.lexicalFallbackUsed ? 'lexical fallback' : 'hybrid semantic + keyword'})
                  </span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">
                    {run.retrievalStats.verifiedQuotesCount} quotes matched
                  </span>
                  {run.retrievalStats.unverifiedQuotesRejected > 0 && (
                    <>
                      <span>·</span>
                      <span className="text-warning">
                        {run.retrievalStats.unverifiedQuotesRejected} unverified quote(s) rejected
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Select
              value={domainChoice}
              onChange={(e) => setDomainChoice(e.target.value)}
              className="w-44 py-1.5 text-xs"
              aria-label="Override domain rubric"
            >
              {DOMAIN_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </Select>
            <Button variant="outline" size="sm" loading={running} onClick={() => handleRun(true)}>
              <RefreshCw className="w-3.5 h-3.5" />
              Re-verify
            </Button>
          </div>
        </div>

        {/* OCR Warning Banner */}
        {run.ocrCaution && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg border border-warning/30 bg-warning-subtle text-xs text-warning">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>OCR Extraction Notice:</strong> This PDF used{' '}
              <span className="font-mono">{run.extractionMethod}</span> text extraction. Double-check
              digits, decimal points, statistical symbols, and table cells directly against the
              original PDF before citing.
            </div>
          </div>
        )}

        {/* Metrics Strip (5 statuses + Contradictions) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {(
            [
              {
                key: 'directly_supported',
                label: 'Directly Supported',
                count: run.directlySupportedCount,
                tone: 'text-success',
              },
              {
                key: 'partially_supported',
                label: 'Partially Supported',
                count: run.partiallySupportedCount,
                tone: 'text-warning',
              },
              {
                key: 'not_supported',
                label: 'Not Supported',
                count: run.notSupportedCount,
                tone: 'text-error',
              },
              {
                key: 'conflicting_evidence',
                label: 'Conflicting Evidence',
                count:
                  run.conflictingEvidenceCount ??
                  run.retrievalStats?.conflictingEvidenceCount ??
                  claims.filter((c) => c.status === 'conflicting_evidence').length,
                tone: 'text-primary-text',
              },
              {
                key: 'insufficient_evidence',
                label: 'Insufficient Evidence',
                count: run.insufficientEvidenceCount,
                tone: 'text-info',
              },
            ] as const
          ).map((stat) => (
            <button
              key={stat.key}
              type="button"
              onClick={() =>
                setStatusFilter((prev) => (prev === stat.key ? 'all' : stat.key))
              }
              className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                statusFilter === stat.key
                  ? 'border-primary bg-primary-subtle'
                  : 'border-border bg-surface-muted/50 hover:border-border-strong'
              }`}
            >
              <div className={`font-mono text-xl font-semibold tabular-nums ${stat.tone}`}>
                {stat.count}
              </div>
              <div className="text-[11px] text-fg-secondary mt-0.5">{stat.label}</div>
            </button>
          ))}
          <div className="p-3 rounded-lg border border-border bg-surface-muted/50">
            <div className="font-mono text-xl font-semibold tabular-nums text-fg">
              {run.contradictionCount}
            </div>
            <div className="text-[11px] text-fg-secondary mt-0.5">
              Contradictions ({run.contextDifferenceCount} context)
            </div>
          </div>
        </div>

        {/* Collapsible Domain Criteria */}
        <div className="border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setCriteriaOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-secondary hover:text-fg cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" />
            {domainLabel(run.detectedDomain)} verification criteria ({run.domainCriteria.length})
            {criteriaOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
          {criteriaOpen && (
            <ul className="mt-2 space-y-1.5 text-xs text-fg-secondary pl-5 list-disc">
              {run.domainCriteria.map((criterion, idx) => (
                <li key={idx}>{criterion}</li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter claims, sections, reasoning…"
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface"
          />
        </div>
        <Select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | VerificationStatus)}
          className="w-52 py-1.5 text-xs"
          aria-label="Filter claims by verification status"
        >
          <option value="all">All 5 statuses ({claims.length})</option>
          <option value="directly_supported">Directly Supported</option>
          <option value="partially_supported">Partially Supported</option>
          <option value="not_supported">Not Supported</option>
          <option value="conflicting_evidence">Conflicting Evidence</option>
          <option value="insufficient_evidence">Insufficient Evidence</option>
        </Select>
      </div>

      {/* Claims List */}
      <div className="space-y-4">
        {filteredClaims.length === 0 ? (
          <Panel className="p-8 text-center text-sm text-fg-muted">
            No claims match the current filters.
          </Panel>
        ) : (
          filteredClaims.map((claim) => {
            const meta = STATUS_META[claim.status] ?? STATUS_META.insufficient_evidence;
            const StatusIcon = meta.Icon;
            const quality = claim.qualityAssessment;
            const qKey = `qual-${claim.claimId}`;
            const qOpen = expandedContextKey === qKey;

            return (
              <Panel key={claim.claimId} className="p-5 space-y-3.5">
                {/* Claim Header */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-fg-muted">
                      {claim.claimId}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border font-medium ${meta.tone} ${meta.border} ${meta.bg}`}
                    >
                      <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                      {meta.label}
                    </span>
                    {claim.epistemicType && (
                      <span className="px-2 py-0.5 rounded-md bg-surface-muted border border-border text-fg">
                        {EPISTEMIC_LABELS[claim.epistemicType] ?? claim.epistemicType}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-md bg-surface-muted border border-border text-fg-secondary">
                      {categoryLabel(claim.claimCategory)}
                    </span>
                    <span className="text-fg-muted">From: {claim.sourceSection}</span>
                    {claim.hasConflict && (
                      <span className="inline-flex items-center gap-1 text-error font-medium">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Related conflict
                      </span>
                    )}
                  </div>

                  {claim.primaryPageNumber != null && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onOpenPage(
                          claim.primaryPageNumber!,
                          claim.evidenceRefs[0]?.quote
                        )
                      }
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Page {claim.primaryPageNumber}
                    </Button>
                  )}
                </div>

                {/* Claim Statement */}
                <p className="text-sm font-medium text-fg leading-relaxed">
                  {claim.claimStatement}
                </p>

                {/* Downgrade / Numeric Alerts */}
                {claim.downgradedReason && (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg border border-warning/30 bg-warning-subtle text-xs text-warning">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{claim.downgradedReason}</span>
                  </div>
                )}

                {claim.numericMismatches.length > 0 && !claim.downgradedReason && (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg border border-warning/30 bg-warning-subtle text-xs text-warning">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      Numeric value(s) not matched verbatim in retrieved passages:{' '}
                      <span className="font-mono">{claim.numericMismatches.join(', ')}</span>
                    </span>
                  </div>
                )}

                {/* Reasoning & Limitations */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-surface-muted/50 border border-border">
                    <div className="font-medium text-fg mb-1">Reasoning</div>
                    <p className="text-fg-secondary leading-relaxed">{claim.reasoning}</p>
                  </div>
                  <div className="p-3 rounded-lg bg-surface-muted/50 border border-border">
                    <div className="font-medium text-fg mb-1">Evidence Limitations</div>
                    <p className="text-fg-secondary leading-relaxed">
                      {claim.evidenceLimitations || 'None noted for the retrieved passages.'}
                    </p>
                  </div>
                </div>

                {/* Qualitative Scientific Quality Rubric (Strength vs Statistical Significance) */}
                {quality && (
                  <div className="rounded-lg border border-border bg-surface-muted/30 px-3.5 py-2.5 space-y-2">
                    <button
                      type="button"
                      onClick={() => setExpandedContextKey(qOpen ? null : qKey)}
                      className="w-full flex flex-wrap items-center justify-between gap-2 text-xs cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <span className={`font-semibold ${STRENGTH_TIER_META[quality.strengthTier]?.tone ?? 'text-fg'}`}>
                          {STRENGTH_TIER_META[quality.strengthTier]?.label ?? quality.strengthTier}
                        </span>
                        <span className="text-fg-muted">{quality.summary}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-fg-secondary">
                        Quality Rubric
                        {qOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                    {qOpen && (
                      <div className="pt-2 border-t border-border space-y-2.5 text-xs">
                        <div className="p-2.5 rounded-md bg-surface border border-border text-[11px] text-fg-secondary">
                          <strong className="text-fg">Strength vs. Statistical Significance: </strong>
                          {quality.statisticalSignificanceNote}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {quality.criteria.map((cr) => (
                            <div
                              key={cr.id}
                              className="p-2 rounded border border-border bg-surface flex items-start justify-between gap-2"
                            >
                              <div className="space-y-0.5">
                                <div className="font-medium text-fg text-[11px]">{cr.label}</div>
                                <div className="text-[11px] text-fg-secondary leading-snug">{cr.detail}</div>
                              </div>
                              <span
                                className={`shrink-0 text-[10px] font-mono uppercase ${
                                  cr.rating === 'met'
                                    ? 'text-success'
                                    : cr.rating === 'partial'
                                      ? 'text-warning'
                                      : cr.rating === 'missing'
                                        ? 'text-error'
                                        : 'text-fg-muted'
                                }`}
                              >
                                {cr.rating === 'not_applicable' ? 'n/a' : cr.rating}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Supporting Passages */}
                {claim.evidenceRefs.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    <div className="text-xs font-medium text-fg-muted">
                      Source Passages ({claim.evidenceRefs.length})
                    </div>
                    {claim.evidenceRefs.map((ref, idx) => {
                      const ctxKey = `${claim.claimId}-${idx}`;
                      const ctxOpen = expandedContextKey === ctxKey;
                      return (
                        <div
                          key={ctxKey}
                          className="p-3.5 rounded-lg border border-border bg-surface-muted/40 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-2 text-fg-secondary">
                              <span className="font-mono font-semibold text-fg">
                                Page {ref.pageNumber}
                              </span>
                              <span>·</span>
                              <span>{ref.paperSection}</span>
                              {ref.stance && (
                                <>
                                  <span>·</span>
                                  <span
                                    className={`capitalize font-medium ${
                                      ref.stance === 'contradicting'
                                        ? 'text-error'
                                        : ref.stance === 'qualifying'
                                          ? 'text-warning'
                                          : ref.stance === 'supporting'
                                            ? 'text-success'
                                            : 'text-fg-muted'
                                    }`}
                                  >
                                    {ref.stance}
                                  </span>
                                </>
                              )}
                              <span>·</span>
                              <span
                                className={
                                  ref.quoteVerified
                                    ? 'text-success font-medium'
                                    : 'text-fg-muted'
                                }
                              >
                                {ref.quoteVerified
                                  ? ref.quoteMatchType === 'exact'
                                    ? 'Exact quote verified'
                                    : `Lexical match (${Math.round(ref.quoteOverlap * 100)}%)`
                                  : 'Retrieved context (unverified quote)'}
                              </span>
                              {ref.hasTableCue && (
                                <span className="inline-flex items-center gap-1 text-info">
                                  <Table2 className="w-3 h-3" />
                                  Table/Fig
                                </span>
                              )}
                              {ref.hasStatisticalCue && (
                                <span className="text-info">Stats</span>
                              )}
                            </div>

                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedContextKey(ctxOpen ? null : ctxKey)
                                }
                                className="text-fg-muted hover:text-fg cursor-pointer"
                              >
                                {ctxOpen ? 'Hide context' : 'Surrounding context'}
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenPage(ref.pageNumber, ref.quote)}
                                className="text-primary-text hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                Open p.{ref.pageNumber}
                                <ExternalLink className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          <blockquote className="text-xs text-fg leading-relaxed border-l-2 border-primary/50 pl-3 whitespace-pre-wrap">
                            “{ref.quote}”
                          </blockquote>

                          {ctxOpen && (
                            <pre className="mt-2 p-2.5 rounded-md bg-surface border border-border text-[11px] text-fg-secondary whitespace-pre-wrap font-sans leading-relaxed">
                              {ref.surroundingContext}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>
            );
          })
        )}
      </div>

      {/* Contradictions & Context Differences */}
      <Panel className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <GitCompare className="w-4 h-4 text-primary-text" />
          <h3 className="font-display text-base font-semibold text-fg">
            Consistency & Contradiction Check
          </h3>
        </div>

        {run.contradictions.length === 0 ? (
          <p className="text-xs text-fg-secondary flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            No cross-section contradictions or material context tensions were flagged across the sampled sections.
          </p>
        ) : (
          <div className="space-y-3">
            {[...trueContradictions, ...contextDifferences].map((item) => {
              const isTrue = item.classification === 'true_contradiction';
              return (
                <div
                  key={item.id}
                  className={`p-4 rounded-lg border space-y-2.5 ${
                    isTrue
                      ? 'border-error/30 bg-error-subtle/60'
                      : 'border-border bg-surface-muted/40'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        isTrue ? 'text-error' : 'text-info'
                      }`}
                    >
                      {isTrue ? (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      ) : (
                        <Info className="w-3.5 h-3.5" />
                      )}
                      {isTrue ? 'Potential Contradiction' : 'Context Difference'}
                    </span>
                    <span className="text-fg-muted">
                      {COMPARISON_LABELS[item.comparisonType]}
                    </span>
                    <span className="font-mono text-[11px] uppercase text-fg-muted">
                      {item.severity}
                    </span>
                  </div>

                  <p className="text-sm font-medium text-fg">{item.description}</p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-md bg-surface border border-border space-y-1">
                      <div className="flex items-center justify-between text-fg-muted">
                        <span>{item.sectionA}</span>
                        {item.pageA != null && (
                          <button
                            type="button"
                            onClick={() => onOpenPage(item.pageA!, item.statementA)}
                            className="text-primary-text hover:underline cursor-pointer"
                          >
                            Page {item.pageA}
                          </button>
                        )}
                      </div>
                      <p className="text-fg-secondary leading-relaxed">{item.statementA}</p>
                    </div>
                    <div className="p-2.5 rounded-md bg-surface border border-border space-y-1">
                      <div className="flex items-center justify-between text-fg-muted">
                        <span>{item.sectionB}</span>
                        {item.pageB != null && (
                          <button
                            type="button"
                            onClick={() => onOpenPage(item.pageB!, item.statementB)}
                            className="text-primary-text hover:underline cursor-pointer"
                          >
                            Page {item.pageB}
                          </button>
                        )}
                      </div>
                      <p className="text-fg-secondary leading-relaxed">{item.statementB}</p>
                    </div>
                  </div>

                  <p className="text-xs text-fg-secondary leading-relaxed">
                    <span className="font-medium text-fg">Interpretation: </span>
                    {item.contextExplanation}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
