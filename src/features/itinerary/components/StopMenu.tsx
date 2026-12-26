import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Copy,
  Ellipsis,
  Map as MapIcon,
  MessageCircle,
  Repeat,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { IconButton, Menu, MenuItem, MenuSeparator } from '../../../components/ui/index.ts';
import type { Activity } from '../../../../shared/schemas.ts';
import { useTimeline } from '../context.ts';
import { isAnchored, isProtected } from '../model/edits.ts';
import { claimsAPlace } from '../model/lookups.ts';

export function StopMenu({ activity, index, count }: { activity: Activity; index: number; count: number }) {
  const { actions, open, showOnMap } = useTimeline();
  const anchored = isAnchored(activity);
  const pinned = isProtected(activity);
  const venue = claimsAPlace(activity.type) || activity.type === 'custom';
  return (
    <Menu
      label={`More for ${activity.title}`}
      align="end"
      trigger={
        <IconButton
          label={`More actions for ${activity.title}`}
          tooltip={false}
          size="sm"
          data-focus={`menu:${activity.id}`}
        >
          <Ellipsis aria-hidden="true" />
        </IconButton>
      }
    >
      {activity.coordinates || activity.place ? (
        <MenuItem icon={<MapIcon aria-hidden="true" />} onSelect={() => showOnMap(activity.id)}>
          Show on map
        </MenuItem>
      ) : null}
      <MenuItem icon={<MessageCircle aria-hidden="true" />} onSelect={() => actions.ask(activity.id)}>
        Ask Cicerone
      </MenuItem>
      <MenuSeparator />
      {activity.type === 'blocked' ? null : (
        <>
          <MenuItem
            icon={<ArrowUp aria-hidden="true" />}
            disabled={anchored || index === 0}
            onSelect={() => actions.step(activity.id, -1, 'menu')}
          >
            Move up
          </MenuItem>
          <MenuItem
            icon={<ArrowDown aria-hidden="true" />}
            disabled={anchored || index === count - 1}
            onSelect={() => actions.step(activity.id, 1, 'menu')}
          >
            Move down
          </MenuItem>
        </>
      )}
      <MenuItem
        icon={<ArrowRightLeft aria-hidden="true" />}
        disabled={activity.isLocked}
        onSelect={() => open({ kind: 'move', activityId: activity.id })}
      >
        {activity.isLocked ? 'Move to… (unlock first)' : 'Move to…'}
      </MenuItem>
      <MenuItem icon={<Copy aria-hidden="true" />} onSelect={() => actions.duplicate(activity.id)}>
        Duplicate
      </MenuItem>
      {venue ? (
        <>
          <MenuItem
            icon={<Search aria-hidden="true" />}
            // Naming an unmatched stop is safe; swapping the venue of a locked one is not.
            disabled={anchored && activity.place !== undefined}
            onSelect={() => open({ kind: 'match', activityId: activity.id })}
          >
            {activity.place ? 'Change the place' : 'Find this place'}
          </MenuItem>
          <MenuItem
            icon={<Repeat aria-hidden="true" />}
            disabled={pinned}
            onSelect={() => open({ kind: 'alternatives', activityId: activity.id })}
          >
            {pinned ? 'Find alternatives (not for locked or must-do)' : 'Find alternatives'}
          </MenuItem>
        </>
      ) : null}
      {activity.type === 'blocked' ? null : (
        <MenuItem icon={<Star aria-hidden="true" />} onSelect={() => actions.toggleMustDo(activity.id)}>
          {activity.isMandatory ? 'No longer a must-do' : 'Mark as must-do'}
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem danger icon={<Trash2 aria-hidden="true" />} onSelect={() => actions.remove(activity.id)}>
        Remove from plan
      </MenuItem>
    </Menu>
  );
}
