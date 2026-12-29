import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Compass, Home, Library } from 'lucide-react';
import { Button, Panel } from '../components/ui.tsx';

export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <div className="min-h-[65vh] flex items-center justify-center px-4 py-12">
      <Panel className="max-w-lg w-full p-8 text-center space-y-5">
        <div className="w-12 h-12 rounded-xl bg-primary-subtle border border-primary/30 text-primary flex items-center justify-center mx-auto">
          <Compass className="w-6 h-6" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <p className="font-mono text-xs font-semibold tracking-widest text-primary-text uppercase">
            404 · Page Not Found
          </p>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
            This research view doesn&apos;t exist
          </h1>
          <p className="text-sm text-fg-secondary leading-relaxed">
            The link may be outdated or the route was moved. Return to your overview dashboard or jump back into your research library.
          </p>
        </div>
        <div className="flex items-center justify-center gap-2.5 flex-wrap pt-2">
          <Button variant="secondary" size="sm" onClick={() => navigate(-1)}>
            <ArrowLeft className="w-4 h-4" />
            Go Back
          </Button>
          <Button size="sm" onClick={() => navigate('/')}>
            <Home className="w-4 h-4" />
            Overview
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigate('/library')}>
            <Library className="w-4 h-4" />
            Open Library
          </Button>
        </div>
      </Panel>
    </div>
  );
}
