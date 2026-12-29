import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Download } from 'lucide-react';
import { toast } from 'sonner';
import type { DocumentItem, PaperAnalysis } from '../types/research.ts';
import {
  documentToCitationMetadata,
  formatApaCollection,
  formatApaParts,
  formatBibtexCollection,
  sanitizeCitationFilename,
  type CitationEntryType,
  type CitationMetadata,
} from '../utils/citations.ts';
import { downloadTextFile } from '../utils/format.ts';
import { Button, Input, Modal, Select, Tabs } from './ui.tsx';

interface CitationExportModalProps {
  open: boolean;
  onClose: () => void;
  documents: DocumentItem[];
  /** Optional rich analysis when exporting a single paper from AnalysisPage. */
  analysis?: PaperAnalysis | null;
}

type CitationFormat = 'apa' | 'bibtex';

const ENTRY_TYPE_OPTIONS: Array<{ value: CitationEntryType; label: string }> = [
  { value: 'article', label: 'Journal Article (@article)' },
  { value: 'inproceedings', label: 'Conference Paper (@inproceedings)' },
  { value: 'book', label: 'Book (@book)' },
  { value: 'techreport', label: 'Technical Report (@techreport)' },
  { value: 'misc', label: 'Preprint / Misc (@misc)' },
];

export function CitationExportModal({
  open,
  onClose,
  documents,
  analysis = null,
}: CitationExportModalProps) {
  const [format, setFormat] = useState<CitationFormat>('apa');
  const [includeAbstract, setIncludeAbstract] = useState(false);
  const [includeKeywords, setIncludeKeywords] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const isSingle = documents.length === 1;

  const baseItems = useMemo<CitationMetadata[]>(() => {
    return documents.map((doc) =>
      documentToCitationMetadata(doc, isSingle ? analysis : null)
    );
  }, [documents, isSingle, analysis]);

  const [override, setOverride] = useState<CitationMetadata | null>(null);
  const [authorsInput, setAuthorsInput] = useState('');

  useEffect(() => {
    if (!open) {
      setCopied(false);
      setDetailsOpen(false);
      return;
    }
    if (isSingle && baseItems[0]) {
      setOverride(baseItems[0]);
      setAuthorsInput(baseItems[0].authors.join('; '));
    } else {
      setOverride(null);
      setAuthorsInput('');
    }
  }, [open, isSingle, baseItems]);

  const activeItems = useMemo<CitationMetadata[]>(() => {
    if (isSingle && override) return [override];
    return baseItems;
  }, [isSingle, override, baseItems]);

  const bibtexOutput = useMemo(
    () =>
      formatBibtexCollection(activeItems, {
        includeAbstract,
        includeKeywords,
      }),
    [activeItems, includeAbstract, includeKeywords]
  );

  const apaPartsList = useMemo(
    () =>
      activeItems
        .map((item) => formatApaParts(item))
        .sort((a, b) => a.sortKey.localeCompare(b.sortKey)),
    [activeItems]
  );

  const apaPlainOutput = useMemo(() => formatApaCollection(activeItems), [activeItems]);

  const activeOutput = format === 'bibtex' ? bibtexOutput : apaPlainOutput;

  const handleCopy = async () => {
    if (!activeOutput) return;
    try {
      await navigator.clipboard.writeText(activeOutput);
      setCopied(true);
      toast.success(
        `${format === 'bibtex' ? 'BibTeX' : 'APA 7th'} citation${
          activeItems.length > 1 ? 's' : ''
        } copied.`
      );
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not copy to clipboard. Please select and copy manually.');
    }
  };

  const handleDownload = () => {
    if (!activeOutput) return;
    const baseName =
      isSingle && activeItems[0]
        ? sanitizeCitationFilename(activeItems[0].title)
        : `naroka-mind-citations-${activeItems.length}-papers`;
    if (format === 'bibtex') {
      downloadTextFile(`${baseName}.bib`, `${bibtexOutput}\n`, 'application/x-bibtex;charset=utf-8');
      toast.success(`Downloaded ${baseName}.bib`);
    } else {
      downloadTextFile(`${baseName}-apa.txt`, `${apaPlainOutput}\n`, 'text/plain;charset=utf-8');
      toast.success(`Downloaded ${baseName}-apa.txt`);
    }
  };

  const updateOverride = (patch: Partial<CitationMetadata>) => {
    setOverride((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        isSingle ? 'Export Paper Citation' : `Export Citations (${activeItems.length} Papers)`
      }
      description={
        isSingle
          ? 'Copy or download a formatted BibTeX or APA 7th edition reference. You can refine missing venue or DOI details below.'
          : 'BibTeX keys are deduplicated automatically and APA 7th references are sorted alphabetically.'
      }
      maxWidth="max-w-2xl"
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleCopy}
            disabled={!activeOutput}
          >
            {copied ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="sm" onClick={handleDownload} disabled={!activeOutput}>
            <Download className="w-4 h-4" />
            Download {format === 'bibtex' ? '.bib' : '.txt'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs<CitationFormat>
            value={format}
            onChange={(next) => {
              setFormat(next);
              setCopied(false);
            }}
            items={[
              { value: 'apa', label: 'APA 7th' },
              { value: 'bibtex', label: 'BibTeX' },
            ]}
          />

          {format === 'bibtex' && (
            <div className="flex items-center gap-4 text-xs text-fg-secondary">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeKeywords}
                  onChange={(e) => setIncludeKeywords(e.target.checked)}
                  className="rounded border-border-strong accent-[var(--rm-primary)]"
                />
                <span>Include keywords</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeAbstract}
                  onChange={(e) => setIncludeAbstract(e.target.checked)}
                  className="rounded border-border-strong accent-[var(--rm-primary)]"
                />
                <span>Include abstract</span>
              </label>
            </div>
          )}
        </div>

        {/* Preview area */}
        {format === 'apa' ? (
          <div className="rounded-lg border border-border bg-surface-muted p-4 max-h-72 overflow-y-auto space-y-3 text-sm text-fg leading-relaxed">
            {apaPartsList.length === 0 ? (
              <p className="text-fg-muted text-xs">No papers selected.</p>
            ) : (
              apaPartsList.map((part, idx) => (
                <p key={idx} className="pl-6 -indent-6 break-words">
                  {part.authors ? (
                    <>
                      <span>{part.authors} </span>
                      <span>{part.year} </span>
                      <span>{part.title}</span>
                    </>
                  ) : (
                    <>
                      <span>{part.title} </span>
                      <span>{part.year}</span>
                    </>
                  )}
                  {part.venue ? (
                    <>
                      {' '}
                      <em className="italic">{part.venue}</em>
                      {part.volume ? (
                        <>
                          , <em className="italic">{part.volume}</em>
                          {part.issue ? `(${part.issue})` : ''}
                        </>
                      ) : null}
                      {part.pages ? `, ${part.pages}` : ''}.
                      {part.publisher && override?.entryType !== 'article' ? (
                        <span> {part.publisher.replace(/\.$/, '')}.</span>
                      ) : null}
                    </>
                  ) : part.publisher ? (
                    <span> {part.publisher.replace(/\.$/, '')}.</span>
                  ) : null}
                  {part.identifier ? (
                    <>
                      {' '}
                      <span className="text-primary-text break-all">{part.identifier}</span>
                    </>
                  ) : null}
                </p>
              ))
            )}
          </div>
        ) : (
          <pre className="rounded-lg border border-border bg-surface-muted p-4 max-h-72 overflow-auto font-mono text-xs text-fg leading-relaxed whitespace-pre">
            {bibtexOutput || '% No papers selected.'}
          </pre>
        )}

        {/* Optional metadata editor for single paper */}
        {isSingle && override && (
          <div className="border border-border rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setDetailsOpen((o) => !o)}
              className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
            >
              <span>Edit citation details (DOI, journal, volume, pages, publisher)</span>
              {detailsOpen ? (
                <ChevronUp className="w-4 h-4 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 shrink-0" />
              )}
            </button>

            {detailsOpen && (
              <div className="p-4 pt-2 border-t border-border bg-surface grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Title
                  </label>
                  <Input
                    value={override.title}
                    onChange={(e) => updateOverride({ title: e.target.value })}
                    className="py-1.5 text-xs"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Authors (separate multiple with semicolons)
                  </label>
                  <Input
                    value={authorsInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAuthorsInput(val);
                      updateOverride({
                        authors: val
                          .split(';')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      });
                    }}
                    placeholder="Vaswani, Ashish; Shazeer, Noam"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    BibTeX Entry Type
                  </label>
                  <Select
                    value={override.entryType}
                    onChange={(e) =>
                      updateOverride({ entryType: e.target.value as CitationEntryType })
                    }
                    className="py-1.5 text-xs"
                  >
                    {ENTRY_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Year
                  </label>
                  <Input
                    type="number"
                    min={1800}
                    max={2100}
                    value={override.year ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      updateOverride({ year: raw ? Number(raw) : null });
                    }}
                    placeholder="2024"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Journal / Conference / Preprint Venue
                  </label>
                  <Input
                    value={override.journal}
                    onChange={(e) => updateOverride({ journal: e.target.value })}
                    placeholder="e.g. Advances in Neural Information Processing Systems"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Volume
                  </label>
                  <Input
                    value={override.volume}
                    onChange={(e) => updateOverride({ volume: e.target.value })}
                    placeholder="e.g. 36"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Issue / Number
                  </label>
                  <Input
                    value={override.issue}
                    onChange={(e) => updateOverride({ issue: e.target.value })}
                    placeholder="e.g. 2"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Pages
                  </label>
                  <Input
                    value={override.pages}
                    onChange={(e) => updateOverride({ pages: e.target.value })}
                    placeholder="e.g. 101-118"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    Publisher
                  </label>
                  <Input
                    value={override.publisher}
                    onChange={(e) => updateOverride({ publisher: e.target.value })}
                    placeholder="e.g. ACM"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    DOI
                  </label>
                  <Input
                    value={override.doi}
                    onChange={(e) => updateOverride({ doi: e.target.value })}
                    placeholder="10.1000/xyz123"
                    className="py-1.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-fg-muted mb-1">
                    URL
                  </label>
                  <Input
                    value={override.url}
                    onChange={(e) => updateOverride({ url: e.target.value })}
                    placeholder="https://arxiv.org/abs/..."
                    className="py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
