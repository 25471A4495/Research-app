import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RotateCcw } from 'lucide-react';
import { Button } from './ui.tsx';

interface Props {
  children: ReactNode;
}

function isChunkLoadError(message: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(
    message
  );
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      const chunkError = isChunkLoadError(this.state.message);
      return (
        <div className="min-h-[45vh] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl border border-error-border bg-surface p-6 text-center space-y-4">
            <div className="w-10 h-10 mx-auto rounded-lg bg-error-subtle text-error flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-fg">
                {chunkError ? 'This page needs a quick reload' : 'This view ran into an issue'}
              </h2>
              <p className="text-xs text-fg-secondary leading-relaxed">
                {chunkError
                  ? 'The app may have just updated or restarted while loading this view.'
                  : this.state.message}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              {chunkError && (
                <Button
                  size="sm"
                  onClick={() => window.location.reload()}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reload Page
                </Button>
              )}
              <Button
                size="sm"
                variant={chunkError ? 'secondary' : 'primary'}
                onClick={() => this.setState({ hasError: false, message: '' })}
              >
                {!chunkError && <RotateCcw className="w-3.5 h-3.5" />}
                Try Again
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
