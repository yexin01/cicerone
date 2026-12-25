import { Globe } from 'lucide-react';
import { useId, useState } from 'react';
import type { GroundedAnswer } from '../../../shared/api.ts';
import { cn } from '../../components/ui/cn.ts';
import { GroundedText } from '../../components/ui/GroundedText.tsx';
import { SandboxedHtml } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { SourceList } from './SourceList.tsx';

const LONG_CHARS = 700;
const LONG_LINES = 12;

function retrieved(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * A live web answer, apart from the agent's own words: the text as it came back, its sources, when
 * it was fetched and Google's Search Suggestions as sent.
 */
export function GroundedBlock({ answer }: { answer: GroundedAnswer }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const demo = useCapabilities().mode === 'demo';
  const { text, grounding, generatedAt } = answer;
  const long = text.length > LONG_CHARS || text.split('\n').length > LONG_LINES;

  return (
    <section
      aria-label={demo ? 'Demo web answer' : 'Live web answer'}
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-info/35 bg-info-subtle p-3.5"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="eyebrow flex items-center gap-1.5 text-info">
          <Globe aria-hidden="true" className="size-3.5" />
          {demo ? 'Demo answer, not from the web' : 'Live from the web'}
        </p>
        {demo ? null : (
          <p className="text-caption text-muted-foreground">
            Retrieved <time dateTime={generatedAt}>{retrieved(generatedAt)}</time>
          </p>
        )}
      </header>
      <div
        id={id}
        // Reading or tabbing into a folded answer opens it: nothing is focused out of sight.
        onFocus={() => setOpen(true)}
        className={cn(
          'min-w-0',
          long && !open && 'max-h-56 overflow-hidden mask-[linear-gradient(to_bottom,#000_70%,transparent)]',
        )}
      >
        <GroundedText text={text} />
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="touch-target w-fit rounded-md text-caption font-semibold text-primary underline"
        >
          {open ? 'Show less' : 'Show the whole answer'}
        </button>
      ) : null}
      <SourceList sources={grounding.sources} />
      {grounding.searchEntryPointHtml ? (
        <SandboxedHtml html={grounding.searchEntryPointHtml} title="Google Search Suggestions" />
      ) : null}
      <p className="text-xs text-muted-foreground">
        {demo
          ? 'This answer is not saved: it is gone after a reload.'
          : 'Live results are not saved: they are gone after a reload.'}
      </p>
    </section>
  );
}
