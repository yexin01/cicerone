import { ArrowDown, MessageCircle, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { Button, Callout, EmptyState, IconButton, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useIsMobile } from '../../components/ui/hooks/useIsMobile.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useProposals, useTrip } from '../../lib/stores/trips.ts';
import { useUiStore, type ChatRequestSeed } from '../../lib/stores/ui.ts';
import { Announcer } from './Announcer.tsx';
import { isStreaming, useChatStore, useThread } from './chatStore.ts';
import { Composer, type ComposerProps } from './Composer.tsx';
import {
  NOTHING_DISMISSED,
  requestContext,
  resolveContext,
  selectionKey,
  type PinnedContext,
} from './context.ts';
import { ContextBar } from './ContextBar.tsx';
import { ProposalCard } from './ProposalCard.tsx';
import { ReplyView } from './ReplyView.tsx';
import { starterPrompts } from './starters.ts';
import { useStickToBottom } from './useStickToBottom.ts';

/** Whole seconds left until `time`; 0 once it has passed. */
function useSecondsUntil(time: number): number {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (time <= Date.now()) return () => {};
      const timer = setInterval(onChange, 500);
      return () => clearInterval(timer);
    },
    [time],
  );
  return useSyncExternalStore(subscribe, () => Math.max(0, Math.ceil((time - Date.now()) / 1000)));
}

type DraftComposerProps = Omit<ComposerProps, 'value' | 'onChange' | 'onSend'> & {
  tripId: string;
  onSend: (text: string) => void;
};

/** Reads the draft here, so that typing does not redraw the conversation above. */
function DraftComposer({ tripId, onSend, ...props }: DraftComposerProps) {
  const draft = useChatStore((s) => s.drafts[tripId] ?? '');
  return (
    <Composer
      {...props}
      value={draft}
      onChange={(text) => useChatStore.getState().setDraft(tripId, text)}
      onSend={() => onSend(draft)}
    />
  );
}

function Conversation({ tripId }: { tripId: string }) {
  const entries = useThread(tripId);
  const pinned = useChatStore((s) => s.pinned[tripId] ?? null);
  const wait = useSecondsUntil(useChatStore((s) => s.waitUntil));
  const trip = useTrip(tripId);
  const proposals = useProposals(tripId);
  const capabilities = useCapabilities();
  // Google's terms: outside the EEA a reply may name places its search returned, so those are not kept.
  const keepPlaceAnswers = !(capabilities.mode === 'google' && capabilities.placeDetailsUi === 'api');
  useEffect(() => useChatStore.setState({ keepPlaceAnswers }), [keepPlaceAnswers]);
  const online = useOnlineStatus();
  const learning = useProfileStore((s) => s.learningEnabled);
  const workspace = useTripWorkspace();
  const selectedDayNumber = useUiStore((s) => s.selectedDayNumber);
  const selectedActivityId = useUiStore((s) => s.selectedActivityId);
  const userLocation = useUiStore((s) => s.userLocation);
  const chatRequest = useUiStore((s) => s.chatRequest);
  const [dismissed, setDismissed] = useState(NOTHING_DISMISSED);
  const now = useNow();
  const input = useRef<HTMLTextAreaElement>(null);
  /** The text last put in the box for the traveler. */
  const prefilled = useRef('');
  const { scrollRef, contentRef, away, onScroll, onWheel, onClickCapture, follow } =
    useStickToBottom(entries);

  // Before painting, so that a saved conversation does not flash in after an empty one.
  useLayoutEffect(() => useChatStore.getState().load(tripId), [tripId]);

  const context = resolveContext({
    trip,
    selection: { dayNumber: selectedDayNumber, activityId: selectedActivityId },
    pinned,
    dismissed,
    userLocation,
    now: now.getTime(),
  });

  const unavailable = capabilities.status === 'ready' && !capabilities.canPlan;
  const unreachable = capabilities.status === 'offline';
  const offline = !online || unreachable;
  const ready = !unavailable && !offline && wait === 0;
  const streaming = isStreaming(entries);
  const lastEntry = entries.at(-1);
  const lastReply = lastEntry?.role === 'model' ? lastEntry : undefined;
  // The refused reply itself already counts down; say it only where that reply is not the last thing.
  const explainWait = wait > 0 && lastReply?.error?.code !== 'rate_limited';

  const send = (text: string, about = context) => {
    const sent = useChatStore.getState().send(tripId, text, requestContext(about));
    if (sent) follow();
    return sent;
  };
  const phone = useIsMobile();
  /**
   * Where the keyboard goes when the control just used is gone. Not into the box on a phone: that
   * would cover half the screen with a keyboard nobody asked for.
   */
  const rest = () => {
    if (phone) scrollRef.current?.focus({ preventScroll: true });
    else input.current?.focus();
  };
  const retry = () => {
    if (!useChatStore.getState().retry(tripId, requestContext(context))) return;
    follow();
    rest();
  };
  /** A tapped suggestion is sent at once, or waits in the box until it can be. */
  const ask = (text: string) => {
    if (ready && !streaming) {
      send(text);
      rest();
    } else {
      useChatStore.getState().setDraft(tripId, text);
      input.current?.focus();
    }
  };

  const takeRequest = (request: ChatRequestSeed) => {
    useUiStore.getState().consumeChatRequest(request.nonce);
    const store = useChatStore.getState();
    store.load(tripId);

    let about: PinnedContext | null = pinned;
    if (request.activityId !== undefined || request.dayNumber !== undefined) {
      about = {
        activityId: request.activityId ?? null,
        dayNumber: request.dayNumber ?? null,
        seen: selectionKey({ dayNumber: selectedDayNumber, activityId: selectedActivityId }),
      };
      store.pin(tripId, about);
      setDismissed(NOTHING_DISMISSED);
    }

    if (request.text) {
      const sent =
        request.autoSend === true &&
        ready &&
        send(
          request.text,
          resolveContext({
            trip,
            selection: { dayNumber: selectedDayNumber, activityId: selectedActivityId },
            pinned: about,
            dismissed: NOTHING_DISMISSED,
            userLocation,
            now: now.getTime(),
          }),
        );
      // Not sent: it waits in the box, after anything typed there. An earlier opening that was
      // left as it was is replaced, not piled up.
      if (!sent) {
        const typed = useChatStore.getState().drafts[tripId]?.trim();
        const keep = typed && typed !== request.text.trim() && typed !== prefilled.current;
        store.setDraft(tripId, keep ? `${typed}\n${request.text}` : request.text);
        prefilled.current = request.text.trim();
      }
    }
    input.current?.focus();
  };

  const consume = useRef(takeRequest);
  useEffect(() => {
    consume.current = takeRequest;
  });
  const loading = capabilities.status === 'loading';
  useEffect(() => {
    // Sending on arrival needs to know whether there is an assistant at all.
    if (!chatRequest || (chatRequest.autoSend && loading)) return;
    consume.current(chatRequest);
  }, [chatRequest, loading]);

  const importLink = (url: string) => {
    // The inbox has no way to receive it, so it goes along on the clipboard.
    void navigator.clipboard?.writeText(url).then(
      () => toast.info('Link copied', { description: 'Paste it into the inbox to import it.' }),
      () => toast.info('Paste the link into the inbox to import it.'),
    );
    if (workspace) workspace.openPanel('inbox');
    else useUiStore.getState().openPanel('inbox');
  };

  const clear = () => {
    const restore = useChatStore.getState().clear(tripId);
    if (restore) toast.info('Conversation cleared', { action: { label: 'Undo', onClick: restore } });
    rest();
  };

  // Changes still waiting for an answer whose message is no longer shown must stay reachable.
  const shown = new Set(
    entries.flatMap((entry) =>
      entry.role === 'model'
        ? entry.parts.flatMap((part) => (part.kind === 'proposal' ? [part.proposalId] : []))
        : [],
    ),
  );
  const orphans = proposals.filter((p) => p.status === 'pending' && !shown.has(p.id));
  const demo = capabilities.mode === 'demo';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {demo || entries.length > 0 ? (
        <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <p className="text-caption text-muted-foreground">
            {demo ? 'Demo mode: the answers are scripted.' : ''}
          </p>
          {entries.length > 0 ? (
            <IconButton label="Clear conversation" size="sm" tooltipSide="left" onClick={clear}>
              <Trash2 aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          onWheel={onWheel}
          onClickCapture={onClickCapture}
          role="region"
          aria-label="Conversation"
          tabIndex={0}
          // Contains the hidden labels inside: they would otherwise make the whole panel scroll.
          className="relative h-full overflow-y-auto overscroll-contain px-4 py-4 -outline-offset-2"
        >
          <div ref={contentRef} className="flex min-h-full flex-col gap-5">
            {entries.length === 0 ? (
              <div className="my-auto flex flex-col gap-4">
                <EmptyState
                  compact
                  icon={<MessageCircle />}
                  title="Ask about your trip"
                  description="Cicerone can look places up, check hours and weather, and suggest changes. Your plan only changes when you apply one."
                />
                <ul aria-label="Suggested questions" className="flex flex-col gap-2">
                  {starterPrompts(trip, context.dayNumber, todayInTimeZone(trip?.timeZone, now)).map(
                    (prompt) => (
                      <li key={prompt}>
                        <Button
                          variant="outline"
                          fullWidth
                          className="justify-start text-left font-normal"
                          disabled={unavailable}
                          onClick={() => ask(prompt)}
                        >
                          {prompt}
                        </Button>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            ) : (
              <ol className="flex flex-col gap-5">
                {entries.map((entry) => {
                  const latest = entry === lastEntry;
                  if (entry.role === 'user') {
                    return (
                      <li key={entry.id} aria-label="You" className="flex flex-col items-end gap-2">
                        <p className="max-w-[88%] rounded-2xl rounded-br-md bg-primary-subtle px-3.5 py-2 text-sm break-words whitespace-pre-wrap">
                          {entry.text}
                        </p>
                        {latest ? (
                          <div className="flex items-center gap-2 text-caption text-muted-foreground">
                            No reply arrived.
                            <Button size="sm" variant="outline" disabled={!ready} onClick={retry}>
                              Ask again
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    );
                  }
                  return (
                    <ReplyView
                      key={entry.id}
                      tripId={tripId}
                      reply={entry}
                      dayInView={context.dayNumber}
                      wait={latest ? wait : 0}
                      onRetry={latest && !offline && !unavailable ? retry : undefined}
                      onAsk={latest && !unavailable ? ask : undefined}
                    />
                  );
                })}
              </ol>
            )}

            {orphans.length > 0 ? (
              <section aria-label="Waiting for your decision" className="flex flex-col gap-2">
                <h3 className="eyebrow text-muted-foreground">Waiting for your decision</h3>
                {orphans.map((p) => (
                  <ProposalCard key={p.id} tripId={tripId} proposalId={p.id} />
                ))}
              </section>
            ) : null}
          </div>
        </div>

        {away ? (
          <Button
            size="sm"
            variant="outline"
            className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            onClick={() => {
              follow();
              scrollRef.current?.focus({ preventScroll: true });
            }}
          >
            <ArrowDown aria-hidden="true" />
            Latest
          </Button>
        ) : null}
      </div>

      {unavailable || offline || explainWait ? (
        <div className="flex shrink-0 flex-col gap-2 px-3 pb-2">
          {unavailable ? (
            <Callout tone="info">
              The assistant needs a language model, which this server does not have. Your plan still works
              without it.
            </Callout>
          ) : null}
          {offline ? (
            <Callout tone="warning" live>
              {online ? 'The server cannot be reached.' : 'You are offline.'} The assistant needs a
              connection; what you type is kept.
            </Callout>
          ) : null}
          {explainWait ? (
            <Callout tone="warning">
              That was a lot of messages at once. You can send the next one in {wait} s.
            </Callout>
          ) : null}
        </div>
      ) : null}

      <DraftComposer
        tripId={tripId}
        onSend={send}
        onStop={() => {
          useChatStore.getState().stop(tripId);
          rest();
        }}
        streaming={streaming}
        ready={ready}
        unavailable={unavailable}
        visible={!workspace || workspace.activePanel === 'chat'}
        onImportLink={importLink}
        inputRef={input}
      >
        <ContextBar
          context={context}
          profileWithheld={!learning}
          onRemove={(what) => {
            rest();
            setDismissed((previous) => {
              const same = previous.key === context.key ? previous : { ...previous, stop: false, day: false };
              return {
                ...same,
                key: context.key,
                ...(what === 'stop' ? { stop: true } : {}),
                ...(what === 'day' ? { day: true } : {}),
                ...(what === 'location' ? { location: context.location?.at ?? null } : {}),
              };
            });
          }}
        />
      </DraftComposer>
      <Announcer reply={lastReply} />
    </div>
  );
}

export function ChatPanel({ tripId }: { tripId: string }) {
  // A new conversation view per trip: nothing on screen or in its state carries over.
  return <Conversation key={tripId} tripId={tripId} />;
}
