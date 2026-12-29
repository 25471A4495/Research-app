import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Languages } from 'lucide-react';

interface ExplainInLanguageButtonProps {
  prompt: string;
  documentId?: number | null;
  section?: string | null;
  label?: string;
  compact?: boolean;
}

export const ExplainInLanguageButton: React.FC<ExplainInLanguageButtonProps> = ({
  prompt,
  documentId,
  section,
  label = 'Explain in my language',
  compact = false,
}) => {
  const navigate = useNavigate();

  const handleClick = () => {
    const params = new URLSearchParams();
    params.set('q', prompt);
    if (documentId) params.set('doc', String(documentId));
    if (section) params.set('section', section);
    navigate(`/understandx?${params.toString()}`);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface text-fg-secondary hover:bg-surface-hover hover:border-primary transition-colors shrink-0 ${
        compact ? 'px-2.5 py-1 text-[11px] font-medium' : 'px-3 py-1.5 text-xs font-medium'
      }`}
    >
      <Languages className={compact ? 'w-3 h-3 text-primary' : 'w-3.5 h-3.5 text-primary'} />
      <span>{label}</span>
    </button>
  );
};
