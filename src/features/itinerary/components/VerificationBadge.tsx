import { BadgeCheck, CircleHelp, MapPin } from 'lucide-react';
import { Badge } from '../../../components/ui/index.ts';
import type { Activity } from '../../../../shared/schemas.ts';
import { claimsAPlace } from '../model/lookups.ts';

/** `checked` is when the trip's places were last looked up, in words. */
export function VerificationBadge({ activity, checked }: { activity: Activity; checked: string | null }) {
  // The demo's places are made up: matching a stop to one verifies nothing.
  if (activity.place?.provider === 'mock' && activity.verification !== 'unverified') {
    return <Badge icon={<MapPin aria-hidden="true" />}>Sample place</Badge>;
  }
  if (activity.verification === 'verified') {
    return (
      <Badge tone="success" icon={<BadgeCheck aria-hidden="true" />}>
        <span>
          Verified
          {checked ? <span className="font-medium">, checked {checked}</span> : null}
        </span>
      </Badge>
    );
  }
  // Located but not certain of the name: common, and not a problem to solve.
  if (activity.verification === 'ambiguous') {
    return <Badge icon={<MapPin aria-hidden="true" />}>Located, check the name</Badge>;
  }
  if (!claimsAPlace(activity.type)) return null;
  return (
    <Badge tone="warning" variant="outline" icon={<CircleHelp aria-hidden="true" />}>
      Not verified
    </Badge>
  );
}
