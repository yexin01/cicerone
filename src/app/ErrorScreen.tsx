import { Copy, House, RotateCcw, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button.tsx';
import { errorDetails, isChunkLoadError } from './errorDetails.ts';

export interface ErrorScreenProps {
  error: unknown;
  /** The whole app failed (not just one page). */
  fullPage?: boolean;
}

/**
 * The friendly end of the line for a crash. It depends on nothing that could itself have crashed
 * (no router, no toasts, no providers).
 */
export function ErrorScreen({ error, fullPage = false }: ErrorScreenProps) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  const chunk = isChunkLoadError(error);
  const details = errorDetails(error);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };
  const Wrapper = fullPage ? 'main' : 'div';
  return (
    <Wrapper
      className={
        fullPage
          ? 'mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-5 py-10'
          : 'mx-auto flex w-full max-w-xl flex-col gap-5 px-5 py-12'
      }
    >
      <span
        aria-hidden="true"
        className="flex size-12 items-center justify-center rounded-full bg-danger-subtle text-danger"
      >
        <TriangleAlert className="size-6" />
      </span>
      <div role="alert" className="flex flex-col gap-2">
        <h1 tabIndex={-1}>{chunk ? 'Cicerone needs a reload' : 'Something went wrong'}</h1>
        <p className="text-muted-foreground">
          {chunk
            ? 'Part of the app could not be downloaded. A new version may be out, or the connection dropped.'
            : 'This screen stopped working. Trips saved on this device are not affected.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => window.location.reload()} leadingIcon={<RotateCcw aria-hidden="true" />}>
          Reload
        </Button>
        <Button
          variant="outline"
          onClick={() => window.location.assign('/')}
          leadingIcon={<House aria-hidden="true" />}
        >
          Go home
        </Button>
        <Button variant="ghost" onClick={() => void copy()} leadingIcon={<Copy aria-hidden="true" />}>
          {copied === 'yes' ? 'Copied' : 'Copy error details'}
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {copied === 'yes' ? 'Error details copied' : ''}
      </p>
      <details open={copied === 'failed'} className="text-xs text-muted-foreground">
        <summary className="w-max rounded-sm py-1 font-semibold pointer-coarse:py-3.5">Error details</summary>
        <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-muted p-3 font-mono whitespace-pre-wrap break-words select-all">
          {details}
        </pre>
      </details>
    </Wrapper>
  );
}
