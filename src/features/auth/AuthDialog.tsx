/** The sign-in dialog. Its content is fetched when first opened. */

import { Callout, Dialog } from '../../components/ui/index.ts';
import { useChunk } from './useChunk.ts';

const loadDialog = () => import('./SignInDialog.tsx');

export function AuthDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const chunk = useChunk(loadDialog, open);
  if (!open) return null;
  if (chunk.failed) {
    return (
      <Dialog open onOpenChange={onOpenChange} title="Sign in" size="sm">
        <Callout tone="warning" title="Sign-in could not be loaded">
          Check your connection, close this and try again. Your trips stay in this browser.
        </Callout>
      </Dialog>
    );
  }
  return chunk.value ? <chunk.value.SignInDialog open onOpenChange={onOpenChange} /> : null;
}
