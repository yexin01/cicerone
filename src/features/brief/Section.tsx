/** A titled part of the briefing, which the chips at the top can jump to. */

import type { ReactNode } from 'react';
import { Skeleton } from '../../components/ui/index.ts';

export function Section({
  id,
  title,
  aside,
  children,
}: {
  id: string;
  title: string;
  /** Sits on the heading line. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-2 flex-col gap-2.5">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-border pb-1">
        <h3 id={`${id}-title`} tabIndex={-1} className="rounded-sm text-subheading">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Lines({ count = 3, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className={i === count - 1 ? 'h-4 w-2/3' : 'h-4 w-full'} />
      ))}
    </div>
  );
}
