import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Globe, Search } from 'lucide-react';
import type { LanguageOption } from '../../types/understandx.ts';

interface SearchableLanguagePickerProps {
  languages: LanguageOption[];
  value: string;
  onChange: (code: string) => void;
  includeAuto?: boolean;
  compact?: boolean;
  label?: string;
}

export const SearchableLanguagePicker: React.FC<SearchableLanguagePickerProps> = ({
  languages,
  value,
  onChange,
  includeAuto = true,
  compact = false,
  label,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (open) {
      setTimeout(() => searchRef.current?.focus(), 20);
    } else {
      setQuery('');
    }
  }, [open]);

  const available = useMemo(
    () => (includeAuto ? languages : languages.filter((l) => l.code !== 'auto')),
    [languages, includeAuto]
  );

  const selected = useMemo(
    () =>
      available.find((l) => l.code === value) ??
      languages.find((l) => l.code === value) ?? {
        code: value,
        name: value.toUpperCase(),
        nativeName: value,
      },
    [available, languages, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return available;
    return available.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.nativeName.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        (l.romanizationLabel ?? '').toLowerCase().includes(q)
    );
  }, [available, query]);

  const grouped = useMemo(() => {
    return {
      system: filtered.filter((l) => l.group === 'system'),
      indian: filtered.filter((l) => l.group === 'indian'),
      international: filtered.filter((l) => l.group === 'international'),
    };
  }, [filtered]);

  const renderRow = (lang: LanguageOption) => {
    const isActive = lang.code === value;
    return (
      <button
        key={lang.code}
        type="button"
        onClick={() => {
          onChange(lang.code);
          setOpen(false);
        }}
        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
          isActive
            ? 'bg-surface-muted text-fg font-medium'
            : 'text-fg-secondary hover:bg-surface-hover'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate">{lang.name}</span>
            <span className="text-[11px] text-fg-muted truncate">
              {lang.nativeName}
            </span>
          </div>
          {lang.romanizationLabel && (
            <p className="text-[10px] text-fg-muted mt-0.5 truncate">
              Romanized: {lang.romanizationLabel}
              {lang.qualityStatus === 'beta' ? ' · Beta' : ''}
            </p>
          )}
        </div>
        {isActive && <Check className="w-3.5 h-3.5 text-primary shrink-0" />}
      </button>
    );
  };

  return (
    <div ref={containerRef} className="relative">
      {label && (
        <label className="block text-[11px] font-medium text-fg-secondary mb-1">
          {label}
        </label>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`w-full flex items-center justify-between gap-2 border border-border-strong rounded-md bg-surface text-fg hover:border-border-strong transition-colors ${
          compact ? 'px-2.5 py-1 text-xs' : 'px-3 py-2 text-xs'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <Globe className="w-3.5 h-3.5 text-fg-muted shrink-0" />
          <span className="font-medium truncate">{selected.name}</span>
          {'nativeName' in selected && selected.nativeName !== selected.name && !compact && (
            <span className="text-fg-muted truncate">
              · {selected.nativeName}
            </span>
          )}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-fg-muted shrink-0" />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-md border border-border-strong bg-surface shadow-lg overflow-hidden"
        >
          <div className="p-2 border-b border-border flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-fg-muted shrink-0" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Hindi, Telugish, Odia, Romaji..."
              className="w-full bg-transparent text-xs text-fg placeholder:text-fg-muted focus:outline-none"
            />
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-border">
            {grouped.system.length > 0 && <div>{grouped.system.map(renderRow)}</div>}

            {grouped.indian.length > 0 && (
              <div>
                <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-fg-muted bg-surface-muted">
                  Indian Languages
                </p>
                {grouped.indian.map(renderRow)}
              </div>
            )}

            {grouped.international.length > 0 && (
              <div>
                <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-fg-muted bg-surface-muted">
                  International Languages
                </p>
                {grouped.international.map(renderRow)}
              </div>
            )}

            {filtered.length === 0 && (
              <p className="px-3 py-4 text-xs text-fg-muted text-center">
                No matching language found in the registry.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
