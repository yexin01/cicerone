// Walking-skeleton version: the chat workstream (U3) replaces this file and keeps the props.
import { SendHorizontal, Square } from 'lucide-react';
import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Callout, IconButton, Textarea, useIsMobile } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { MemorySuggestions } from '../onboarding/index.ts';
import { isReplying, useChatStore, useThread } from './chatStore.ts';
import { Reply } from './Reply.tsx';

const STARTERS = ['Add a coffee break to day 1', 'Find a good place for dinner', 'What should I book ahead?'];

export function ChatPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const thread = useThread(tripId);
  const request = useUiStore((s) => s.chatRequest);
  const { status, mode, canPlan } = useCapabilities();
  const online = useOnlineStatus();
  const phone = useIsMobile();
  const draft = useChatStore((s) => s.drafts[tripId] ?? '');
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const replying = isReplying(thread);
  const unavailable = status === 'ready' && !canPlan;
  const blocked = unavailable || !online;
  const last = thread.at(-1);

  const setDraft = (text: string) => useChatStore.getState().setDraft(tripId, text);
  const send = (text: string) => {
    pinned.current = true;
    useChatStore.getState().send(tripId, text);
  };

  // "Ask about this stop" and friends arrive through the ui store.
  useEffect(() => {
    if (!request) return;
    const ui = useUiStore.getState();
    if (ui.chatRequest?.nonce !== request.nonce) return;
    ui.consumeChatRequest(request.nonce);
    if (request.autoSend && request.text) useChatStore.getState().send(tripId, request.text);
    else if (request.text) useChatStore.getState().setDraft(tripId, request.text);
    input.current?.focus();
  }, [request, tripId]);

  // Follow the reply as it grows, unless the reader has scrolled up.
  useEffect(() => {
    const element = log.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [thread]);

  if (!trip) return null;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!draft.trim() || replying || blocked) return;
    send(draft);
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || phone) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={log}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        role="region"
        aria-label="Conversation"
        tabIndex={0}
      >
        {thread.length === 0 ? (
          <div className="flex flex-col gap-3 text-sm">
            <p>
              Ask about your trip, or ask for a change. Cicerone proposes changes and nothing moves until you
              apply them.
            </p>
            <ul aria-label="Ideas" className="flex flex-col items-start gap-2">
              {STARTERS.map((starter) => (
                <li key={starter}>
                  <Button size="sm" variant="outline" disabled={blocked} onClick={() => send(starter)}>
                    {starter}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className="flex flex-col gap-4">
            {thread.map((entry, index) =>
              entry.role === 'user' ? (
                <li
                  key={entry.id}
                  aria-label="You"
                  className="max-w-[85%] self-end rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap text-primary-foreground"
                >
                  {entry.text}
                </li>
              ) : (
                <Reply
                  key={entry.id}
                  tripId={tripId}
                  reply={entry}
                  latest={index === thread.length - 1}
                  onPrompt={send}
                  onRetry={() => useChatStore.getState().retry(tripId)}
                />
              ),
            )}
          </ol>
        )}
        <MemorySuggestions tripId={tripId} />
      </div>

      {/* Replies are announced once, when complete, not word by word. */}
      <p role="status" className="sr-only">
        {last?.role !== 'model'
          ? ''
          : last.status === 'streaming'
            ? 'Cicerone is replying.'
            : last.status === 'done'
              ? `Cicerone replied. ${last.text}`
              : ''}
      </p>

      <form onSubmit={submit} className="flex shrink-0 flex-col gap-2 border-t border-border p-3 pb-safe">
        {unavailable ? (
          <Callout tone="info">
            The assistant needs a language model, which this server does not have.
          </Callout>
        ) : null}
        {!online ? (
          <Callout tone="warning">You are offline. The assistant needs a connection.</Callout>
        ) : null}
        {mode === 'demo' ? (
          <p className="text-xs text-muted-foreground">Demo mode: the answers are scripted.</p>
        ) : null}
        <div className="flex items-end gap-2">
          <Textarea
            ref={input}
            aria-label="Message Cicerone"
            value={draft}
            rows={2}
            maxLength={2000}
            placeholder="Ask or request a change"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {replying ? (
            <IconButton
              label="Stop reply"
              variant="outline"
              onClick={() => useChatStore.getState().stop(tripId)}
            >
              <Square aria-hidden="true" />
            </IconButton>
          ) : (
            <IconButton
              label="Send message"
              type="submit"
              variant="primary"
              disabled={!draft.trim() || blocked}
            >
              <SendHorizontal aria-hidden="true" />
            </IconButton>
          )}
        </div>
      </form>
    </div>
  );
}
