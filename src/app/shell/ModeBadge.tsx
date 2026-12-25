import { Info, ServerOff } from 'lucide-react';
import { Button } from '../../components/ui/Button.tsx';
import { IconButton } from '../../components/ui/IconButton.tsx';
import { Popover } from '../../components/ui/Popover.tsx';
import { useCapabilities, type AppMode } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';

const ABOUT: Record<AppMode, { title: string; body: string }> = {
  demo: {
    title: 'You are in demo mode',
    body: 'Places, routes, weather and the assistant’s answers are made up for demonstration. Nothing is looked up live, so check nothing against it.',
  },
  open: {
    title: 'Open data',
    body: 'Places and routes come from open data services, which may be incomplete or out of date.',
  },
  google: {
    title: 'Google Maps',
    body: 'Places, maps and routes come from Google Maps Platform.',
  },
};

/** Says what kind of data the app is showing. Quiet unless it matters. */
export function ModeBadge() {
  const { status, mode, canPlan, attributions } = useCapabilities();
  const online = useOnlineStatus();
  if (status === 'loading') return null;
  // Being offline has its own banner.
  if (status === 'offline' && !online) return null;

  const about =
    status === 'offline'
      ? {
          title: 'The planning service cannot be reached',
          body: 'Saved trips still open and can be edited. Planning and search need the service.',
        }
      : ABOUT[mode];

  return (
    <Popover
      label={about.title}
      align="end"
      className="w-72"
      trigger={
        status === 'offline' ? (
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<ServerOff aria-hidden="true" className="size-4" />}
          >
            Server unreachable
          </Button>
        ) : mode === 'demo' ? (
          <Button variant="outline" size="sm">
            Demo mode
          </Button>
        ) : (
          <IconButton label="Data sources">
            <Info aria-hidden="true" />
          </IconButton>
        )
      }
    >
      <div className="flex flex-col gap-2 p-1 text-sm">
        <p className="font-semibold">{about.title}</p>
        <p className="text-muted-foreground">{about.body}</p>
        {status === 'ready' && !canPlan ? (
          <p className="text-muted-foreground">
            This server has no language model, so it cannot plan trips or chat.
          </p>
        ) : null}
        {status === 'ready' && mode !== 'demo' && attributions.length > 0 ? (
          <p className="text-xs text-muted-foreground">{attributions.join(' · ')}</p>
        ) : null}
      </div>
    </Popover>
  );
}
