import { useEffect, useLayoutEffect } from 'react';
import { registerConfirmHost, settleConfirm, useConfirmRequest } from './confirm.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

/** Renders the questions asked with `confirm()`. Mounted once, next to `<Toaster />`. */
export function ConfirmHost() {
  const request = useConfirmRequest();
  useLayoutEffect(() => registerConfirmHost(), []);
  // leaving the page unanswered means "no"
  const id = request?.id;
  useEffect(() => {
    if (id === undefined) return;
    const cancel = () => settleConfirm(id, false);
    window.addEventListener('popstate', cancel);
    return () => window.removeEventListener('popstate', cancel);
  }, [id]);

  if (!request) return null;
  return (
    <ConfirmDialog
      key={request.id}
      open
      onOpenChange={(open) => {
        if (!open) settleConfirm(request.id, false);
      }}
      title={request.title}
      body={request.body}
      confirmLabel={request.confirmLabel ?? 'Confirm'}
      cancelLabel={request.cancelLabel ?? 'Cancel'}
      danger={request.danger ?? false}
      onConfirm={() => settleConfirm(request.id, true)}
    />
  );
}
