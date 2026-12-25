// Walking-skeleton version: the import workstream (U5b) replaces this file and keeps the props.
import { useState } from 'react';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import { ImportInbox } from './ImportInbox.tsx';

/** `?url=`, `?text=` and `?title=` arrive from the system share sheet. */
function sharedContent(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get('url') || params.get('text') || params.get('title') || '').slice(0, 200_000);
}

export function ImportPage() {
  const [shared] = useState(() => sharedContent(window.location.search));
  return (
    <Page width="narrow">
      <PageHeader title="Import places" description="Turn a link, a list or a note into places for a trip." />
      <ImportInbox initialText={shared} />
    </Page>
  );
}
