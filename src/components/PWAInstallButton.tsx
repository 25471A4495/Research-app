import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Install NAROKA MIND app"
        className={
          compact
            ? 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover border border-border transition-colors cursor-pointer shrink-0'
            : 'inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold nm-btn-primary text-white border border-secondary/30 transition-[filter,transform] duration-150 cursor-pointer shrink-0'
        }
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Install NAROKA MIND on iOS"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover border border-border transition-colors cursor-pointer shrink-0"
        >
          <Share className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Install</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-sm rounded-2xl bg-surface border border-border p-6 space-y-4 shadow-2xl">
              <div className="flex items-start justify-between gap-3">
                <h2 id="ios-install-title" className="font-display text-base font-semibold text-fg">
                  Install on iPhone / iPad
                </h2>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close installation guide"
                  className="p-1 rounded-md text-fg-muted hover:text-fg hover:bg-surface-hover cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="text-sm text-fg-secondary space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Tap the <strong className="text-fg">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-fg">Add to Home Screen</strong>.
                </li>
                <li>
                  Confirm to launch <strong className="text-fg">NAROKA MIND</strong> in full-screen app mode.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full rounded-lg bg-surface-elevated border border-border py-2 text-xs font-semibold text-fg hover:bg-surface-hover transition-colors cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
