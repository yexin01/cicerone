// Walking-skeleton version: the accounts workstream (U7b) replaces this file and keeps the props.
import { Button, Dialog } from '../../components/ui/index.ts';

export function AuthDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Accounts are not available yet"
      size="sm"
      footer={<Button onClick={() => onOpenChange(false)}>Close</Button>}
    >
      <p className="text-sm">Your trips are saved in this browser. Export a trip to keep a copy elsewhere.</p>
    </Dialog>
  );
}
