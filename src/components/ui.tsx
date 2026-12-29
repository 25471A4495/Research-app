import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn, humanStatusLabel } from '../utils/format.ts';

/* -------------------------------------------------------------------------- */
/* Brand Mark & Horizontal Lockup — Geometric Neural "N" for NAROKA MIND      */
/* -------------------------------------------------------------------------- */

export function BrandMark({
  className = 'w-7 h-7',
  variant = 'icon',
}: {
  className?: string;
  variant?: 'icon' | 'mark';
}) {
  const uid = useId().replace(/:/g, '');
  const idBg = `nm-bg-${uid}`;
  const idGlow = `nm-glow-${uid}`;
  const idBorder = `nm-border-${uid}`;
  const idLeft = `nm-left-${uid}`;
  const idRight = `nm-right-${uid}`;
  const idDiag = `nm-diag-${uid}`;
  const idSyn = `nm-syn-${uid}`;

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <defs>
        {variant === 'icon' && (
          <>
            <linearGradient id={idBg} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#2D180E" />
              <stop offset="55%" stopColor="#1A120E" />
              <stop offset="100%" stopColor="#141414" />
            </linearGradient>
            <radialGradient id={idGlow} cx="0.72" cy="0.24" r="0.65">
              <stop offset="0%" stopColor="#FFAA33" stopOpacity="0.30" />
              <stop offset="45%" stopColor="#FF7518" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#171717" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={idBorder} x1="2" y1="2" x2="62" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFAA33" stopOpacity="0.8" />
              <stop offset="50%" stopColor="#FF7518" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#493022" stopOpacity="0.75" />
            </linearGradient>
          </>
        )}
        <linearGradient id={idLeft} x1="16" y1="14" x2="22" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFAA33" />
          <stop offset="100%" stopColor="#D9530A" />
        </linearGradient>
        <linearGradient id={idRight} x1="44" y1="14" x2="44" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFC266" />
          <stop offset="52%" stopColor="#FF7518" />
          <stop offset="100%" stopColor="#B44108" />
        </linearGradient>
        <linearGradient id={idDiag} x1="18" y1="15" x2="46" y2="49" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFE0B2" />
          <stop offset="48%" stopColor="#FF7518" />
          <stop offset="100%" stopColor="#FFAA33" />
        </linearGradient>
        <linearGradient id={idSyn} x1="44" y1="16" x2="20" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFAA33" stopOpacity="0.9" />
          <stop offset="50%" stopColor="#FFF3E0" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#FF7518" stopOpacity="0.8" />
        </linearGradient>
      </defs>

      {variant === 'icon' && (
        <>
          <rect x="1.5" y="1.5" width="61" height="61" rx="15" fill={`url(#${idBg})`} />
          <rect x="1.5" y="1.5" width="61" height="61" rx="15" fill={`url(#${idGlow})`} />
          <rect x="1.5" y="1.5" width="61" height="61" rx="15" stroke={`url(#${idBorder})`} strokeWidth="1.5" />
        </>
      )}

      <line x1="44.25" y1="16" x2="19.75" y2="48" stroke={`url(#${idSyn})`} strokeWidth="1.4" strokeLinecap="round" />

      <path
        d="M16 48.5V15.5C16 14.95 16.45 14.5 17 14.5H22.5C23.05 14.5 23.5 14.95 23.5 15.5V48.5C23.5 49.05 23.05 49.5 22.5 49.5H17C16.45 49.5 16 49.05 16 48.5Z"
        fill={`url(#${idLeft})`}
      />
      <path
        d="M40.5 48.5V15.5C40.5 14.95 40.95 14.5 41.5 14.5H47C47.55 14.5 48 14.95 48 15.5V48.5C48 49.05 47.55 49.5 47 49.5H41.5C40.95 49.5 40.5 49.05 40.5 48.5Z"
        fill={`url(#${idRight})`}
      />
      <path d="M17.2 14.5H23.2L46.8 49.5H40.8L17.2 14.5Z" fill={`url(#${idDiag})`} />

      <circle cx="44.25" cy="16" r="5.5" fill="#FFAA33" fillOpacity="0.24" />
      <circle cx="19.75" cy="15.8" r="2.1" fill="#FFF3E0" />
      <circle cx="19.75" cy="48.2" r="1.9" fill="#FFCC80" />
      <circle cx="44.25" cy="16" r="2.5" fill="#FFAA33" />
      <circle cx="44.25" cy="48.2" r="2.1" fill="#FFE0B2" />

      <circle cx="32" cy="32" r="4.6" fill="#171717" fillOpacity="0.92" stroke="#FFAA33" strokeWidth="1.4" />
      <circle cx="32" cy="32" r="2" fill="#FFFFFF" />
    </svg>
  );
}

export function BrandLogo({
  size = 'md',
  showTagline = false,
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
  className?: string;
}) {
  const iconSize =
    size === 'lg' ? 'w-10 h-10' : size === 'sm' ? 'w-7 h-7' : 'w-8 h-8';
  const textSize =
    size === 'lg' ? 'text-xl' : size === 'sm' ? 'text-[13px]' : 'text-[15px]';

  return (
    <span className={cn('inline-flex items-center gap-2.5 min-w-0', className)}>
      <BrandMark className={iconSize} />
      <span className="flex flex-col leading-none min-w-0">
        <span
          className={cn(
            'font-display tracking-[0.11em] whitespace-nowrap truncate select-none',
            textSize
          )}
        >
          <span className="font-bold text-fg">NAROKA</span>{' '}
          <span className="font-semibold bg-gradient-to-r from-[#FF7518] to-[#FFAA33] bg-clip-text text-transparent">
            MIND
          </span>
        </span>
        {showTagline && (
          <span className="text-[10px] tracking-[0.09em] uppercase text-fg-muted mt-1 whitespace-nowrap">
            Beyond Papers. Into Intelligence.
          </span>
        )}
      </span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Buttons                                                                     */
/* -------------------------------------------------------------------------- */

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  loading?: boolean;
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  className,
  disabled,
  loading,
  type = 'button',
  ...rest
}: ButtonProps) {
  const variants = {
    primary:
      'nm-btn-primary text-white border border-secondary/30 font-semibold',
    secondary:
      'bg-surface hover:bg-surface-hover text-primary-text border border-primary/55 hover:border-primary',
    outline:
      'bg-surface hover:bg-surface-hover text-fg border border-border-strong hover:border-primary/45',
    ghost:
      'bg-transparent hover:bg-surface-hover text-fg-secondary hover:text-fg border border-transparent',
    danger:
      'bg-error hover:opacity-90 text-white border border-transparent',
  };

  const sizes = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
    lg: 'px-5 py-2.5 text-sm',
    icon: 'p-2 text-sm',
  };

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 font-medium rounded-lg transition-[background-color,border-color,color,opacity,filter,transform] duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg active:scale-[0.99] disabled:opacity-50 disabled:pointer-events-none cursor-pointer',
        variants[variant],
        sizes[size],
        className
      )}
      {...rest}
    >
      {loading && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Form Controls                                                               */
/* -------------------------------------------------------------------------- */

const fieldBase =
  'w-full rounded-lg border border-border-strong bg-surface-muted text-fg placeholder:text-fg-muted transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:border-primary disabled:opacity-50 disabled:cursor-not-allowed';

export function Input({
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldBase, 'px-3 py-2 text-sm', className)} {...rest} />;
}

export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(fieldBase, 'px-3 py-2 text-sm', className)} {...rest} />;
}

export function Select({
  className,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(fieldBase, 'px-3 py-2 text-sm cursor-pointer', className)} {...rest}>
      {children}
    </select>
  );
}

/* -------------------------------------------------------------------------- */
/* Surface / Card / Panel                                                      */
/* -------------------------------------------------------------------------- */

export function Panel({
  children,
  className,
  interactive = false,
}: {
  children: ReactNode;
  className?: string;
  interactive?: boolean;
}) {
  return (
    <div
      className={cn(
        'bg-surface border border-border rounded-xl nm-card',
        interactive &&
          'transition-[border-color,background-color] duration-150 hover:border-primary/45 hover:bg-surface-elevated',
        className
      )}
    >
      {children}
    </div>
  );
}

export const Card = Panel;

/* -------------------------------------------------------------------------- */
/* Interactive Tabs / Segmented Controls                                       */
/* -------------------------------------------------------------------------- */

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className,
}: {
  items: Array<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={cn(
        'inline-flex items-center gap-1 p-1 rounded-lg bg-surface-muted border border-border overflow-x-auto max-w-full',
        className
      )}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer',
              active
                ? 'bg-surface text-primary-text border border-primary/40 shadow-xs'
                : 'text-fg-secondary hover:text-fg border border-transparent'
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Accessible Status & Semantic Indicators (icon + text, never hue-only)      */
/* -------------------------------------------------------------------------- */

export function StatusText({ status, showIcon = true }: { status: string; showIcon?: boolean }) {
  const isSuccess = status === 'completed' || status === 'approved' || status === 'verified';
  const isError = status === 'failed';
  const isInfo = status === 'reviewed' || status === 'evidence_supported';
  const isNeutral = status === 'author_reported';

  const tone = isSuccess
    ? 'text-success'
    : isError
      ? 'text-error'
      : isInfo
        ? 'text-info'
        : isNeutral
          ? 'text-fg-secondary'
          : 'text-warning';

  const Icon =
    status === 'approved' || status === 'verified'
      ? ShieldCheck
      : isSuccess
        ? CheckCircle2
        : isError
          ? XCircle
          : isInfo
            ? Info
            : status === 'ai_generated' || status === 'ai_hypothesis'
              ? AlertTriangle
              : Clock;

  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', tone)}>
      {showIcon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      <span>{humanStatusLabel(status)}</span>
    </span>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'primary' | 'info' | 'success' | 'warning' | 'error';
  className?: string;
}) {
  const tones = {
    neutral: 'text-fg-secondary',
    primary: 'text-primary-text',
    info: 'text-info',
    success: 'text-success',
    warning: 'text-warning',
    error: 'text-error',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', tones[tone], className)}>
      {children}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Lightweight Accessible Tooltip                                              */
/* -------------------------------------------------------------------------- */

export function Tooltip({
  label,
  children,
  side = 'right',
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  side?: 'right' | 'top' | 'bottom';
  disabled?: boolean;
}) {
  if (disabled) return <>{children}</>;
  const pos =
    side === 'right'
      ? 'left-full ml-2.5 top-1/2 -translate-y-1/2'
      : side === 'top'
        ? 'bottom-full mb-2 left-1/2 -translate-x-1/2'
        : 'top-full mt-2 left-1/2 -translate-x-1/2';

  return (
    <span className="relative group inline-flex w-full justify-center">
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 px-2.5 py-1 rounded-md bg-surface-elevated border border-border-strong text-fg text-xs font-medium whitespace-nowrap shadow-md opacity-0 scale-95 transition-[opacity,transform] duration-120 group-hover:opacity-100 group-hover:scale-100 group-focus-within:opacity-100 group-focus-within:scale-100',
          pos
        )}
      >
        {label}
      </span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Dropdown Menu                                                               */
/* -------------------------------------------------------------------------- */

export function Dropdown({
  trigger,
  children,
  align = 'right',
  width = 'w-64',
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative inline-flex">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          className={cn(
            'absolute top-full mt-2 z-50 rounded-xl bg-surface-elevated border border-border-strong shadow-lg overflow-hidden rm-enter',
            align === 'right' ? 'right-0' : 'left-0',
            width
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Empty, Error & Skeleton States                                              */
/* -------------------------------------------------------------------------- */

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-14 px-6 border border-dashed border-border-strong rounded-xl bg-surface/60">
      <div className="w-11 h-11 rounded-lg bg-surface-muted border border-border text-fg-secondary flex items-center justify-center mb-4">
        {icon}
      </div>
      <h3 className="font-display text-base font-semibold text-fg mb-1.5">{title}</h3>
      <p className="text-sm text-fg-secondary max-w-md mb-5 leading-relaxed">{description}</p>
      {action}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
  retrying = false,
}: {
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-4 p-4 rounded-xl border border-error-border bg-error-subtle text-error text-sm"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="text-xs font-medium underline underline-offset-2 whitespace-nowrap shrink-0 hover:opacity-80 disabled:opacity-50 cursor-pointer"
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading content">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-12 rounded-lg bg-surface-muted border border-border animate-pulse"
        />
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Dialog / Modal                                                              */
/* -------------------------------------------------------------------------- */

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={cn(
          'w-full bg-surface-elevated border border-border-strong rounded-xl shadow-lg overflow-hidden rm-enter',
          maxWidth
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-border">
          <div>
            <h2 className="font-display text-base font-semibold text-fg">{title}</h2>
            {description && (
              <p className="text-xs text-fg-secondary mt-0.5">{description}</p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-md text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-6 py-5 max-h-[70vh] overflow-y-auto">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 px-6 py-3.5 border-t border-border bg-surface-muted/60">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            size="sm"
            onClick={onConfirm}
            loading={loading}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-secondary leading-relaxed">{message}</p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Safe Markdown & Page Header                                                 */
/* -------------------------------------------------------------------------- */

export function SafeMarkdown({
  content,
  className,
  onCitationClick,
}: {
  content: string;
  className?: string;
  onCitationClick?: (sourceNumber: number) => void;
}) {
  const prepared = onCitationClick
    ? content.replace(/\[SOURCE\s+(\d+)\]/gi, '[SOURCE $1](#nm-source-$1)')
    : content;

  return (
    <div className={cn('rm-prose text-sm text-fg-secondary', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={
          onCitationClick
            ? {
                a: ({ href, children }) => {
                  const match = typeof href === 'string' ? href.match(/^#nm-source-(\d+)$/) : null;
                  if (match) {
                    const sourceNum = Number(match[1]);
                    return (
                      <button
                        type="button"
                        onClick={() => onCitationClick(sourceNum)}
                        title={`Open source #${sourceNum} page excerpt`}
                        className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-primary-subtle border border-primary/30 text-primary-text font-mono text-[11px] font-medium hover:border-primary cursor-pointer align-baseline leading-none"
                      >
                        [{sourceNum}]
                      </button>
                    );
                  }
                  return (
                    <a href={href} target="_blank" rel="noopener noreferrer" className="underline text-primary-text">
                      {children}
                    </a>
                  );
                },
              }
            : undefined
        }
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  icon,
  accentColor,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  icon?: ReactNode;
  accentColor?: string;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-6 border-b border-border">
      <div className="min-w-0 flex items-start gap-3.5">
        {icon && (
          <div
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
            style={
              accentColor
                ? {
                    color: accentColor,
                    backgroundColor: `${accentColor}1E`,
                    borderColor: `${accentColor}4D`,
                  }
                : undefined
            }
          >
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
            {title}
          </h1>
          <p className="text-sm text-fg-secondary mt-1 max-w-2xl leading-relaxed">
            {description}
          </p>
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0 flex-wrap">{actions}</div>}
    </div>
  );
}
