import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;
  return formatDate(iso);
}

export function humanStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: 'Queued',
    extracting: 'Extracting text',
    ocr_fallback: 'Running OCR',
    embedding: 'Indexing passages',
    analyzing: 'Analyzing paper',
    completed: 'Completed',
    failed: 'Failed',
    ai_generated: 'AI Generated',
    reviewed: 'Reviewed',
    approved: 'Human Approved',
    verified: 'Human Verified',
    author_reported: 'Author-reported limitation',
    evidence_supported: 'Evidence-supported observation',
    ai_hypothesis: 'AI-generated hypothesis',
    researching: 'Researching notes',
    validating_evidence: 'Validating evidence',
    writing: 'Writing draft',
    critiquing: 'Critic reviewing',
    revising: 'Revising draft',
    needs_human_review: 'Needs Human Review',
    insufficient_evidence: 'Insufficient Evidence',
    cancelled: 'Cancelled',
    started: 'Started',
    rejected: 'Rejected',
    uncertain: 'Uncertain',
    unsupported: 'Unsupported',
    unsupported_claim: 'Unsupported Claim',
    invalid_evidence_ref: 'Invalid Evidence Ref',
    misinterpreted_evidence: 'Misinterpreted Evidence',
    contradiction: 'Contradiction',
    missing_information: 'Missing Information',
    off_topic: 'Off Topic',
    word_count: 'Word Count',
    fabricated_fact: 'Fabricated Fact',
  };
  return map[status] ?? status.replace(/_/g, ' ');
}

export function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
