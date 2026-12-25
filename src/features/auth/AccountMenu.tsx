// Walking-skeleton version: the accounts workstream (U7b) replaces this file and keeps the props.
import { CircleUserRound } from 'lucide-react';
import { Link } from 'wouter';
import { IconButton, Popover } from '../../components/ui/index.ts';

export function AccountMenu() {
  return (
    <Popover
      label="Account"
      align="end"
      className="w-72"
      trigger={
        <IconButton label="Account">
          <CircleUserRound aria-hidden="true" />
        </IconButton>
      }
    >
      {(close) => (
        <div className="flex flex-col gap-2 p-1 text-sm">
          <p className="font-semibold">Trips are saved in this browser</p>
          <p className="text-muted-foreground">
            There is no account and nothing is synced. Clearing the browser's data removes your trips.
          </p>
          <Link href="/profile" onClick={close} className="font-medium text-primary underline">
            Your travel profile
          </Link>
        </div>
      )}
    </Popover>
  );
}
