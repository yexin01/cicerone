import { Skeleton } from '../components/ui/Skeleton.tsx';
import { Page } from './layout/Page.tsx';

/** Shown while a page's code loads. */
export function PageSkeleton() {
  return (
    <Page aria-busy="true">
      <div role="status" className="sr-only">
        Loading page
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-9 w-64 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-56 w-full rounded-xl" />
    </Page>
  );
}
