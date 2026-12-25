/** Learning on or off, what is waiting, taking the data away, and deleting it. */

import { Download, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Collapsible, Switch, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { deleteEverything } from './deleteEverything.ts';
import { downloadExport } from './exportData.ts';
import { ProfileSection } from './ProfileSection.tsx';

/** How long "Delete everything" can be taken back. */
export const UNDO_MS = 15_000;

export function PrivacySection() {
  const learning = useProfileStore((s) => s.learningEnabled);
  const pending = useProfileStore((s) => s.pendingSignals);
  const rejected = useProfileStore((s) => s.rejected);
  const { cloud } = useCapabilities();

  return (
    <ProfileSection
      id="privacy"
      title="Privacy and data"
      description="You decide what Cicerone notices, and you can take it all with you or delete it."
    >
      <Switch
        label="Learn from what I do"
        description="Notices likes, removals and saved places, and suggests things to remember. Nothing is remembered without your OK."
        checked={learning}
        onCheckedChange={(on) => useProfileStore.getState().setLearningEnabled(on)}
      />
      {learning ? null : (
        <p className="text-sm text-muted-foreground" role="status">
          Learning is off: nothing new is noticed or sent. What your profile already says is still used when
          you plan; the chat is told nothing about you.
        </p>
      )}

      {pending.length > 0 ? (
        <Collapsible title={`Actions waiting to be learned from (${pending.length})`}>
          <ul className="flex max-h-56 flex-col gap-1 overflow-auto text-sm" tabIndex={0}>
            {pending.map((signal, index) => (
              <li key={`${signal.at}-${index}`} className="break-words">
                <span className="capitalize">{signal.kind}</span>: {signal.activity?.title ?? signal.text}
              </li>
            ))}
          </ul>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => {
              useProfileStore.getState().takeSignals();
              toast.success('Discarded. Those actions will not be learned from.');
            }}
          >
            Discard them
          </Button>
        </Collapsible>
      ) : null}
      {rejected.length > 0 ? (
        <Collapsible title={`Turned down (${rejected.length})`}>
          <p className="mb-2 text-caption text-muted-foreground">
            Kept so that these are not suggested again.
          </p>
          <ul className="flex max-h-56 flex-col gap-1 overflow-auto text-sm" tabIndex={0}>
            {rejected.map((key) => (
              <li key={key} className="break-words">
                {key}
              </li>
            ))}
          </ul>
        </Collapsible>
      ) : null}

      <div className="flex flex-col gap-1.5 text-sm">
        <h3 className="text-subheading">Where it is kept</h3>
        <p className="text-muted-foreground">
          {cloud
            ? 'In this browser. If you sign in, a copy is also kept in your account so that your devices match.'
            : 'In this browser only: accounts are not set up here, so no copy is kept anywhere else.'}{' '}
          When you plan or chat, your profile is sent along with the request and not stored by the server.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-subheading">Download my data</h3>
        <p className="text-sm text-muted-foreground">
          Your profile, memories and everything waiting to be learned from. Trips and conversations are not
          included.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            leadingIcon={<Download aria-hidden="true" />}
            onClick={() => downloadExport('markdown')}
          >
            Readable document
          </Button>
          <Button
            variant="outline"
            leadingIcon={<Download aria-hidden="true" />}
            onClick={() => downloadExport('json')}
          >
            JSON file
          </Button>
        </div>
      </div>

      <DeleteEverything />
    </ProfileSection>
  );
}

function DeleteEverything() {
  const [working, setWorking] = useState(false);
  const [undo, setUndo] = useState<(() => void) | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (undo) note.current?.focus();
  }, [undo]);

  const run = async () => {
    setWorking(true);
    try {
      const restore = await deleteEverything();
      const takeBack = () => {
        restore();
        window.clearTimeout(timer.current);
        setUndo(null);
        toast.dismiss('delete-everything');
        toast.success('Everything is back.');
      };
      setUndo(() => takeBack);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setUndo(null), UNDO_MS);
      toast.info('Deleted everything Cicerone knew about you.', {
        id: 'delete-everything',
        duration: UNDO_MS,
        action: { label: 'Undo', onClick: takeBack },
      });
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-danger/30 p-4">
      <h3 className="text-subheading">Start over</h3>
      <p className="text-sm text-muted-foreground">
        Deletes your profile, memories, taste scores, trip conversations and recent searches from this
        browser. Saved trips stay: delete those in My trips.
      </p>
      <Button
        variant="outline"
        className="self-start text-danger"
        leadingIcon={<Trash2 aria-hidden="true" />}
        loading={working}
        onClick={() => void run()}
      >
        Delete everything Cicerone knows about me
      </Button>
      {undo ? (
        <div
          ref={note}
          tabIndex={-1}
          className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm outline-hidden"
        >
          <span>Deleted. You have a few seconds to take it back.</span>
          <Button size="sm" onClick={undo}>
            Undo delete
          </Button>
        </div>
      ) : null}
    </div>
  );
}
