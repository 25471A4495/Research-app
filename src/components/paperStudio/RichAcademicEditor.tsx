import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import {
  Bold,
  CheckCircle2,
  Clock,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Pilcrow,
  Quote,
  Redo2,
  Save,
  Table2,
  Underline,
  Undo2,
  Loader2,
  BookMarked,
} from 'lucide-react';
import { cn, formatRelativeTime } from '../../utils/format.ts';
import type { ResearchPaperSection, SectionStatus } from './types.ts';
import { SECTION_PLACEHOLDERS } from './types.ts';

export interface RichAcademicEditorHandle {
  insertHtmlAtCursor: (html: string) => void;
  appendHtml: (html: string) => void;
  replaceSelectionOrAll: (html: string, hadSelection: boolean) => void;
  getSelectedText: () => string;
  getCurrentHtml: () => string;
  focus: () => void;
}

interface RichAcademicEditorProps {
  section: ResearchPaperSection;
  saveState: 'saved' | 'dirty' | 'saving' | 'error';
  lastSavedAt: string | null;
  saveKind: 'manual' | 'autosave';
  onContentChange: (sectionKey: string, html: string) => void;
  onManualSave: (sectionKey: string, html: string) => void;
  onStatusChange: (sectionKey: string, status: SectionStatus) => void;
  onOpenReferences: () => void;
  onSelectionChange?: (text: string) => void;
}

function countWordsFromHtml(html: string): number {
  const plain = html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter((t) => /[a-zA-Z0-9]/.test(t)).length;
}

export const RichAcademicEditor = forwardRef<RichAcademicEditorHandle, RichAcademicEditorProps>(
  function RichAcademicEditor(
    {
      section,
      saveState,
      lastSavedAt,
      saveKind,
      onContentChange,
      onManualSave,
      onStatusChange,
      onOpenReferences,
      onSelectionChange,
    },
    ref
  ) {
    const editorRef = useRef<HTMLDivElement>(null);
    const loadedSectionKeyRef = useRef<string>('');
    const savedSelectionRef = useRef<Range | null>(null);
    const [undoStack, setUndoStack] = useState<string[]>([]);
    const [redoStack, setRedoStack] = useState<string[]>([]);
    const [localWordCount, setLocalWordCount] = useState(section.wordCount);
    const [tableModalOpen, setTableModalOpen] = useState(false);
    const [tableRows, setTableRows] = useState(3);
    const [tableCols, setTableCols] = useState(3);
    const [tableHasHeader, setTableHasHeader] = useState(true);

    // Sync HTML only when switching section or external reload
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      if (loadedSectionKeyRef.current !== section.sectionKey || el.innerHTML !== section.contentHtml) {
        // Avoid resetting caret while user is actively typing in same section
        if (loadedSectionKeyRef.current !== section.sectionKey || document.activeElement !== el) {
          el.innerHTML = section.contentHtml || '';
          loadedSectionKeyRef.current = section.sectionKey;
          setLocalWordCount(countWordsFromHtml(section.contentHtml || ''));
          setUndoStack([]);
          setRedoStack([]);
        }
      }
    }, [section.sectionKey, section.contentHtml]);

    const captureSelection = () => {
      const sel = window.getSelection();
      const el = editorRef.current;
      if (sel && sel.rangeCount > 0 && el && el.contains(sel.anchorNode)) {
        savedSelectionRef.current = sel.getRangeAt(0).cloneRange();
        if (onSelectionChange) {
          onSelectionChange(sel.toString().trim());
        }
      }
    };

    const pushUndo = (prevHtml: string) => {
      setUndoStack((prev) => [...prev.slice(-29), prevHtml]);
      setRedoStack([]);
    };

    const emitChange = (nextHtml: string) => {
      setLocalWordCount(countWordsFromHtml(nextHtml));
      onContentChange(section.sectionKey, nextHtml);
    };

    const execCmd = (cmd: string, value?: string) => {
      const el = editorRef.current;
      if (!el) return;
      const before = el.innerHTML;
      el.focus();
      if (savedSelectionRef.current) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(savedSelectionRef.current);
        }
      }
      document.execCommand(cmd, false, value);
      const after = el.innerHTML;
      if (after !== before) {
        pushUndo(before);
        emitChange(after);
      }
    };

    const restoreFocusRange = () => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const sel = window.getSelection();
      if (savedSelectionRef.current && sel && el.contains(savedSelectionRef.current.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRef.current);
      }
    };

    const insertHtmlAtCursor = (html: string) => {
      const el = editorRef.current;
      if (!el) return;
      const before = el.innerHTML;
      restoreFocusRange();
      const inserted = document.execCommand('insertHTML', false, html);
      if (!inserted) {
        el.innerHTML = `${before}${before ? ' ' : ''}${html}`;
      }
      const after = el.innerHTML;
      pushUndo(before);
      emitChange(after);
      captureSelection();
    };

    const appendHtml = (html: string) => {
      const el = editorRef.current;
      if (!el) return;
      const before = el.innerHTML;
      const sep = before.trim() ? '\n' : '';
      const after = `${before}${sep}${html}`;
      el.innerHTML = after;
      pushUndo(before);
      emitChange(after);
    };

    const replaceSelectionOrAll = (html: string, hadSelection: boolean) => {
      const el = editorRef.current;
      if (!el) return;
      const before = el.innerHTML;
      if (hadSelection && savedSelectionRef.current && el.contains(savedSelectionRef.current.startContainer)) {
        el.focus();
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(savedSelectionRef.current);
          document.execCommand('insertHTML', false, html);
          pushUndo(before);
          emitChange(el.innerHTML);
          return;
        }
      }
      el.innerHTML = html;
      pushUndo(before);
      emitChange(html);
    };

    useImperativeHandle(ref, () => ({
      insertHtmlAtCursor,
      appendHtml,
      replaceSelectionOrAll,
      getSelectedText: () => {
        const sel = window.getSelection();
        const el = editorRef.current;
        if (sel && el && el.contains(sel.anchorNode)) {
          return sel.toString().trim();
        }
        return savedSelectionRef.current?.toString().trim() || '';
      },
      getCurrentHtml: () => editorRef.current?.innerHTML ?? section.contentHtml,
      focus: () => editorRef.current?.focus(),
    }));

    const handleUndo = () => {
      const el = editorRef.current;
      if (!el) return;
      if (undoStack.length > 0) {
        const prev = undoStack[undoStack.length - 1];
        setRedoStack((r) => [...r.slice(-29), el.innerHTML]);
        setUndoStack((u) => u.slice(0, -1));
        el.innerHTML = prev;
        emitChange(prev);
      } else {
        document.execCommand('undo');
        emitChange(el.innerHTML);
      }
    };

    const handleRedo = () => {
      const el = editorRef.current;
      if (!el) return;
      if (redoStack.length > 0) {
        const next = redoStack[redoStack.length - 1];
        setUndoStack((u) => [...u.slice(-29), el.innerHTML]);
        setRedoStack((r) => r.slice(0, -1));
        el.innerHTML = next;
        emitChange(next);
      } else {
        document.execCommand('redo');
        emitChange(el.innerHTML);
      }
    };

    const handleInsertTable = () => {
      const r = Math.min(12, Math.max(1, tableRows));
      const c = Math.min(8, Math.max(1, tableCols));
      const head = tableHasHeader
        ? `<thead><tr>${Array.from({ length: c }, (_, i) => `<th>Header ${i + 1}</th>`).join('')}</tr></thead>`
        : '';
      const bodyRows = Array.from(
        { length: tableHasHeader ? Math.max(1, r - 1) : r },
        (_, ri) => `<tr>${Array.from({ length: c }, (_, ci) => `<td>Cell ${ri + 1}.${ci + 1}</td>`).join('')}</tr>`
      ).join('');
      const tableHtml = `<table>${head}<tbody>${bodyRows}</tbody></table><p><br /></p>`;
      insertHtmlAtCursor(tableHtml);
      setTableModalOpen(false);
    };

    const statusBadgeClass =
      section.status === 'completed'
        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
        : section.status === 'draft'
          ? 'border-[#FF7518]/35 bg-[#FF7518]/12 text-[#FF7518]'
          : 'border-border bg-surface-elevated text-fg-muted';

    return (
      <div className="flex h-full min-h-0 flex-col bg-bg">
        {/* Section header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="truncate text-sm font-semibold text-fg">{section.heading}</h2>
            <select
              value={section.status}
              onChange={(e) => onStatusChange(section.sectionKey, e.target.value as SectionStatus)}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize outline-none cursor-pointer',
                statusBadgeClass
              )}
              aria-label="Section status"
            >
              <option value="empty">Empty</option>
              <option value="draft">Draft</option>
              <option value="completed">Completed</option>
            </select>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-fg-muted">
            <span className="tabular-nums">{localWordCount.toLocaleString()} words</span>
            <span className="hidden sm:inline-flex items-center gap-1">
              {saveState === 'saving' ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin text-[#FF7518]" /> Saving…
                </>
              ) : saveState === 'dirty' ? (
                <>
                  <Clock className="h-3 w-3 text-amber-500" /> Unsaved edits
                </>
              ) : saveState === 'error' ? (
                <span className="text-error">Save failed</span>
              ) : (
                <>
                  <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                  {lastSavedAt
                    ? `Saved ${formatRelativeTime(lastSavedAt)} (${saveKind})`
                    : 'All changes saved'}
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => onManualSave(section.sectionKey, editorRef.current?.innerHTML ?? section.contentHtml)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1 text-[11px] font-medium text-fg hover:border-[#FF7518]/50 hover:text-[#FF7518] cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
          </div>
        </div>

        {/* Formatting toolbar */}
        <div className="flex flex-wrap items-center gap-1 border-b border-border bg-surface/60 px-3 py-1.5">
          <ToolbarButton title="Heading 2" onClick={() => execCmd('formatBlock', '<h2>')}>
            <Heading2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Heading 3" onClick={() => execCmd('formatBlock', '<h3>')}>
            <Heading3 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Paragraph" onClick={() => execCmd('formatBlock', '<p>')}>
            <Pilcrow className="h-3.5 w-3.5" />
          </ToolbarButton>
          <span className="mx-1 h-4 w-px bg-border" />
          <ToolbarButton title="Bold" onClick={() => execCmd('bold')}>
            <Bold className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Italic" onClick={() => execCmd('italic')}>
            <Italic className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Underline" onClick={() => execCmd('underline')}>
            <Underline className="h-3.5 w-3.5" />
          </ToolbarButton>
          <span className="mx-1 h-4 w-px bg-border" />
          <ToolbarButton title="Bullet list" onClick={() => execCmd('insertUnorderedList')}>
            <List className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Numbered list" onClick={() => execCmd('insertOrderedList')}>
            <ListOrdered className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Blockquote" onClick={() => execCmd('formatBlock', '<blockquote>')}>
            <Quote className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Insert table" onClick={() => setTableModalOpen((v) => !v)}>
            <Table2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <span className="mx-1 h-4 w-px bg-border" />
          <ToolbarButton title="Undo" onClick={handleUndo}>
            <Undo2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton title="Redo" onClick={handleRedo}>
            <Redo2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <span className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            onClick={onOpenReferences}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#FF7518] hover:bg-[#FF7518]/10 cursor-pointer"
          >
            <BookMarked className="h-3.5 w-3.5" />
            Insert Citation
          </button>
        </div>

        {/* Inline table size selector */}
        {tableModalOpen && (
          <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface-elevated px-4 py-2 text-xs">
            <span className="font-medium text-fg">Insert Table:</span>
            <label className="flex items-center gap-1.5 text-fg-muted">
              Rows
              <input
                type="number"
                min={1}
                max={12}
                value={tableRows}
                onChange={(e) => setTableRows(Number(e.target.value))}
                className="w-14 rounded border border-border bg-bg px-2 py-0.5 text-fg"
              />
            </label>
            <label className="flex items-center gap-1.5 text-fg-muted">
              Columns
              <input
                type="number"
                min={1}
                max={8}
                value={tableCols}
                onChange={(e) => setTableCols(Number(e.target.value))}
                className="w-14 rounded border border-border bg-bg px-2 py-0.5 text-fg"
              />
            </label>
            <label className="flex items-center gap-1.5 text-fg-muted cursor-pointer">
              <input
                type="checkbox"
                checked={tableHasHeader}
                onChange={(e) => setTableHasHeader(e.target.checked)}
              />
              Header row
            </label>
            <button
              type="button"
              onClick={handleInsertTable}
              className="rounded-md bg-[#FF7518] px-2.5 py-1 font-medium text-white hover:bg-[#e56410] cursor-pointer"
            >
              Insert
            </button>
            <button
              type="button"
              onClick={() => setTableModalOpen(false)}
              className="text-fg-muted hover:text-fg cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Editable document canvas */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-[780px] rounded-xl border border-border bg-surface p-6 shadow-sm sm:p-8">
            <div
              ref={editorRef}
              contentEditable
              suppressContentEditableWarning
              data-placeholder={
                SECTION_PLACEHOLDERS[section.sectionKey] || `Write your ${section.heading} content…`
              }
              onInput={(e) => {
                const html = (e.currentTarget as HTMLDivElement).innerHTML;
                emitChange(html);
                captureSelection();
              }}
              onFocus={captureSelection}
              onMouseUp={captureSelection}
              onKeyUp={captureSelection}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  onManualSave(section.sectionKey, editorRef.current?.innerHTML ?? section.contentHtml);
                }
              }}
              className={cn(
                'min-h-[380px] outline-none text-[14.5px] leading-relaxed text-fg',
                'empty:before:content-[attr(data-placeholder)] empty:before:text-fg-muted/60 empty:before:pointer-events-none',
                '[&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mb-3 [&_h1]:text-fg',
                '[&_h2]:text-lg [&_h2]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-fg',
                '[&_h3]:text-base [&_h3]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-fg',
                '[&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:mb-3 [&_li]:mb-1',
                '[&_blockquote]:border-l-2 [&_blockquote]:border-[#FF7518] [&_blockquote]:pl-4 [&_blockquote]:italic [&_blockquote]:text-fg-muted [&_blockquote]:my-3',
                '[&_table]:w-full [&_table]:border-collapse [&_table]:my-4 [&_table]:text-xs',
                '[&_th]:border [&_th]:border-border-strong [&_th]:bg-surface-elevated [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold',
                '[&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5'
              )}
            />
          </div>
        </div>
      </div>
    );
  }
);

function ToolbarButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        // Keep focus & selection inside contentEditable
        e.preventDefault();
        onClick();
      }}
      className="flex h-7 w-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
    >
      {children}
    </button>
  );
}
