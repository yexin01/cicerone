import { Dialog } from '../../components/ui/index.ts';
import { ShareBody } from './dialog/ShareBody.tsx';

export function ShareDialog({
  tripId,
  open,
  onOpenChange,
}: {
  tripId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Share this trip"
      description="Whoever has the link can read the plan, without an account. They cannot change yours."
      size="xl"
    >
      <ShareBody tripId={tripId} />
    </Dialog>
  );
}
