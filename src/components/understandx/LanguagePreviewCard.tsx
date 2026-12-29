import React from 'react';
import { AlertCircle, Eye } from 'lucide-react';
import type {
  CodeSwitchingMode,
  ExplanationDepth,
  LanguageOption,
  ScriptMode,
  TeachingStyle,
  TechTermMode,
} from '../../types/understandx.ts';

interface LanguagePreviewCardProps {
  languageMeta: LanguageOption | undefined;
  scriptMode: ScriptMode;
  codeSwitchingMode: CodeSwitchingMode;
  techTermMode: TechTermMode;
  explanationDepth?: ExplanationDepth;
  teachingStyle?: TeachingStyle;
  isTemporaryOverride?: boolean;
}

export const LanguagePreviewCard: React.FC<LanguagePreviewCardProps> = ({
  languageMeta,
  scriptMode,
  codeSwitchingMode,
  techTermMode,
  explanationDepth,
  teachingStyle,
  isTemporaryOverride,
}) => {
  const name = languageMeta?.name ?? 'English';
  const code = languageMeta?.code ?? 'en';
  const supportsRomanization = Boolean(languageMeta?.supportsRomanization);
  const romanizationUnavailable =
    code !== 'en' && code !== 'auto' && scriptMode === 'transliteration' && !supportsRomanization;

  const scriptLabel =
    code === 'en'
      ? 'English Script'
      : scriptMode === 'transliteration'
        ? supportsRomanization
          ? `Romanized Script (${languageMeta?.romanizationLabel ?? `Romanized ${name}`})`
          : 'Native Script (fallback)'
        : scriptMode === 'mixed'
          ? 'Mixed / Code-Switched'
          : `Native Script (${languageMeta?.nativeName ?? name})`;

  const termLabel =
    techTermMode === 'keep_english'
      ? 'English Technical Terms'
      : techTermMode === 'bilingual'
        ? 'Bilingual Technical Terms'
        : 'Localized Terms';

  const modeSummary =
    code === 'en'
      ? `English · ${termLabel}`
      : `${name} + ${scriptLabel} + ${termLabel}`;

  const previewText = (() => {
    if (!languageMeta || code === 'auto') {
      return 'Automatically detects native scripts and romanized queries (e.g., Telugish, Hinglish, Tanglish, Kanglish, Spanish) and adapts the response without altering your saved defaults.';
    }
    if (scriptMode === 'transliteration' && languageMeta.romanizedSample) {
      return languageMeta.romanizedSample;
    }
    if (
      (scriptMode === 'mixed' || codeSwitchingMode === 'on') &&
      languageMeta.codeSwitchSample
    ) {
      return languageMeta.codeSwitchSample;
    }
    return (
      languageMeta.nativeSample ??
      `Explains academic concepts clearly in natural ${languageMeta.name} while preserving scientific accuracy.`
    );
  })();

  return (
    <div className="rounded-md border border-border bg-surface-muted/70 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-fg-secondary">
          <Eye className="w-3.5 h-3.5 text-primary shrink-0" />
          <span>Output Mode:</span>
          <span className="font-semibold text-fg">{modeSummary}</span>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono text-fg-muted uppercase tracking-wide">
          <span>CS:{codeSwitchingMode}</span>
          {explanationDepth && <span>· {explanationDepth}</span>}
          {teachingStyle && <span>· {teachingStyle}</span>}
          {isTemporaryOverride && (
            <span className="text-warning font-semibold">· Temporary</span>
          )}
        </div>
      </div>

      <p className="text-xs leading-relaxed text-fg-secondary font-serif italic border-t border-border pt-2">
        “{previewText}”
      </p>

      {romanizationUnavailable && (
        <div className="flex items-start gap-1.5 text-[11px] text-warning pt-1">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            Natural Romanized output is limited for {name}. Explanations will automatically use Native Script ({languageMeta?.nativeName}) for accuracy.
          </span>
        </div>
      )}

      {languageMeta?.qualityStatus === 'beta' && (
        <p className="text-[10px] text-fg-muted">
          Quality status: Beta — phrasing may occasionally vary on specialized research topics.
        </p>
      )}
    </div>
  );
};
