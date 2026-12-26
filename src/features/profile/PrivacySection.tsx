/** Learning on or off, what is waiting, taking the data away, and deleting it. */

import { Download, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Collapsible, Switch, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { restoreProfileData } from '../onboarding/index.ts';
import {
  UNDO_MS,
  deleteEverything,
  dropUndoDelete,
  offerUndoDelete,
  useUndoDelete,
} from './deleteEverything.ts';
import { downloadExport } from './exportData.ts';
import { ProfileSection } from './ProfileSection.tsx';

/** Switching off also drops what was waiting; that part can be taken back. */
function setLearning(on: boolean) {
  const store = useProfileStore.getState();
  store.syncFromStorage();
  const { pendingSignals, suggestions, contradicted } = useProfileStore.getState();
  store.setLearningEnabled(on);
  if (on || pendingSignals.length + suggestions.length + contradicted.length === 0) return;
  toast.info('Learning is off, and what was waiting has been discarded.', {
    action: {
      label: 'Undo',
      onClick: () =>
        restoreProfileData(() => ({ learningEnabled: true, pendingSignals, suggestions, contradicted })),
    },
  });
}

/** Drops the actions not yet learned from, with the way back. */
function discardPending() {
  const taken = useProfileStore.getState().takeSignals();
  toast.success('Discarded. Those actions will not be learned from.', {
    action: { label: 'Undo', onClick: () => useProfileStore.getState().restoreSignals(taken) },
  });
}

export function PrivacySection() {
  const learning = useProfileStore((s) => s.learningEnabled);
  const pending = useProfileStore((s) => s.pendingSignals);
  const rejected = useProfileStore((s) => s.rejected);
  // this tab is older than the data: it cannot read it, so it must not offer a partial copy
  const outdated = useProfileStore((s) => s.persistError?.kind === 'newer_version');
  const { cloud } = useCapabilities();

  return (
    <ProfileSection
      id="privacy"
      title="Privacy and data"
      description="You decide what Cicerone notices, and you can take it all with you or delete it."
    >
      <Switch
        label="Learn from what I do"
        description="Notices likes, removals and saved places. They move your taste scores, and Cicerone may suggest things to remember: no memory is added without your OK."
        checked={learning}
        onCheckedChange={setLearning}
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
                <span className="capitalize">{signal.kind}</span>: {signal.activity?.title}
              </li>
            ))}
          </ul>
          <Button variant="outline" size="sm" className="mt-2" onClick={discardPending}>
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
              <li key={key} className="break-words first-letter:uppercase">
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
            ? 'In this browser. If you sign in, a copy is also kept in your account so that your devices match; deleting everything below empties the profile there too.'
            : 'In this browser only: accounts are not set up here, so no copy is kept anywhere else.'}{' '}
          When you plan or chat, open a trip briefing or ask for ideas, and when Cicerone learns, your profile
          is sent along with the request. The server does not store it; the AI model that writes the answer
          reads what it needs from it. Places, stays and addresses in a trip are looked up with a map service,
          which is told nothing else about you.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-subheading">Download my data</h3>
        <p className="text-sm text-muted-foreground">
          {outdated
            ? 'Reload the page first: a newer version of Cicerone has saved your data.'
            : 'Your profile, memories and everything waiting to be learned from. Trips and conversations are not included.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            leadingIcon={<Download aria-hidden="true" />}
            disabled={outdated}
            onClick={() => downloadExport('markdown')}
          >
            Readable document
          </Button>
          <Button
            variant="outline"
            leadingIcon={<Download aria-hidden="true" />}
            disabled={outdated}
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
  const undo = useUndoDelete((s) => s.undo);
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const justDeleted = useRef(false);
  useEffect(() => {
    if (!undo || !justDeleted.current) return;
    justDeleted.current = false;
    note.current?.focus();
  }, [undo]);

  const run = async () => {
    setWorking(true);
    try {
      const restore = await deleteEverything();
      const takeBack = () => {
        dropUndoDelete();
        restore();
        toast.dismiss('delete-everything');
        toast.success('Everything is back.');
      };
      justDeleted.current = true;
      offerUndoDelete(takeBack);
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
        Deletes your profile, memories, taste scores, trip conversations, recent searches, imports saved for
        later, briefings, packing lists and ticked-off stops from this browser. Saved trips stay: delete those
        in My trips.
      </p>
      <Button
        ref={button}
        variant="outline"
        className="self-start text-danger"
        leadingIcon={<Trash2 aria-hidden="true" />}
        loading={working}
        // a second deletion would replace the way back with one that restores nothing
        disabled={undo !== null}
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
          <Button
            size="sm"
            onClick={() => {
              undo();
              // enabled again only after the next draw
              window.requestAnimationFrame(() => button.current?.focus());
            }}
          >
            Undo delete
          </Button>
        </div>
      ) : null}
    </div>
  );
}
