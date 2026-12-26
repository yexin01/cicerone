import { ArrowUp, Link2, Mic, MicOff, Square } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode, type RefObject } from 'react';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { cn } from '../../components/ui/cn.ts';
import { useIsMobile } from '../../components/ui/hooks/useIsMobile.ts';
import { Button, IconButton, Textarea } from '../../components/ui/index.ts';
import { useDictation } from './useDictation.ts';

export const MESSAGE_LIMIT = 2000;
/** The count appears once it starts to matter. */
const COUNT_FROM = MESSAGE_LIMIT * 0.8;

export interface ComposerProps {
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  /** Sending is possible right now. The text is kept while it is not. */
  ready: boolean;
  /** No assistant at all: nothing can be typed. */
  unavailable: boolean;
  /** The panel is on screen; dictation does not outlive it. */
  visible: boolean;
  /** A pasted link is better imported than discussed. */
  onImportLink: (url: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** What the message will be about. */
  children?: ReactNode;
}

const isLink = (text: string) => !/\s/.test(text) && isSafeHttpUrl(text);

export function Composer(props: ComposerProps) {
  const { value, onChange, onSend, onStop, streaming, ready, unavailable, visible, inputRef } = props;
  const phone = useIsMobile();
  const countId = useId();
  const [pasted, setPasted] = useState<string | null>(null);
  const { supported, listening, hearing, problem, start, finish, stop } = useDictation((text) =>
    onChange(value.trim() ? `${value.trimEnd()} ${text}` : text),
  );

  const tooLong = value.length > MESSAGE_LIMIT;
  const sendable = ready && !streaming && value.trim() !== '' && !tooLong;
  // The offer lasts as long as the link is in the box.
  const link = pasted && value.includes(pasted) ? pasted : null;

  useEffect(() => {
    if (!visible) stop();
    const onHidden = () => document.hidden && stop();
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [visible, stop]);

  const send = () => {
    if (!sendable) return;
    stop();
    onSend();
    // ready for the next one; a phone keyboard is left as the traveler has it
    if (!phone) inputRef.current?.focus();
  };

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-surface px-3 pt-2.5 pb-3">
      {props.children}

      {link ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted px-3 py-2"
        >
          <Link2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1 text-caption">
            That looks like a link. The inbox can read places from it.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onChange(value.replace(link, '').trim());
              setPasted(null);
              props.onImportLink(link);
            }}
          >
            Import this link instead
          </Button>
        </div>
      ) : null}

      {listening ? (
        <p role="status" className="flex items-start gap-2 text-caption text-muted-foreground">
          <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-danger" />
          <span>
            Listening. Your browser turns speech into text and may use an online service to do it.
            {hearing ? <span className="block text-foreground">{hearing}</span> : null}
          </span>
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-caption text-danger">
          {problem}
        </p>
      ) : null}

      <form
        className={cn(
          'flex items-end gap-1 rounded-xl border border-input bg-surface py-1 pr-1 pl-1 transition-colors',
          'focus-within:border-ring focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-ring',
          unavailable && 'bg-muted opacity-60',
        )}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <Textarea
          ref={inputRef}
          aria-label="Message Cicerone"
          aria-describedby={value.length > COUNT_FROM ? countId : undefined}
          aria-invalid={tooLong || undefined}
          placeholder="Ask about your trip"
          rows={1}
          autoGrow
          maxRows={6}
          disabled={unavailable}
          value={value}
          className="min-h-10 flex-1 border-0 bg-transparent py-2 focus-visible:outline-none disabled:bg-transparent pointer-coarse:min-h-11"
          onChange={(event) => onChange(event.target.value)}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text').trim();
            if (isLink(text)) setPasted(text);
          }}
          onKeyDown={(event) => {
            // A phone keyboard's Enter is for new lines; there is a button to send.
            if (event.key !== 'Enter' || event.shiftKey || phone) return;
            // This Enter only accepts a word of an input method. Safari reports it once that is
            // over, told apart by nothing but its key code.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            send();
          }}
        />
        {supported && !unavailable ? (
          <IconButton
            label={listening ? 'Stop dictating' : 'Dictate message'}
            aria-pressed={listening}
            className="pointer-coarse:size-11"
            onClick={listening ? finish : start}
          >
            {listening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
          </IconButton>
        ) : null}
        {streaming ? (
          <IconButton
            label="Stop reply"
            variant="secondary"
            className="pointer-coarse:size-11"
            onClick={(event) => {
              // The same button is about to become "Send": without this, the browser would submit.
              event.preventDefault();
              // nor is the second click of a double click on "Send" meant for "Stop"
              if (event.detail <= 1) onStop();
            }}
          >
            <Square aria-hidden="true" className="fill-current" />
          </IconButton>
        ) : (
          <IconButton
            type="submit"
            label="Send message"
            variant="primary"
            className="pointer-coarse:size-11"
            disabled={!sendable}
          >
            <ArrowUp aria-hidden="true" />
          </IconButton>
        )}
      </form>

      {value.length > COUNT_FROM ? (
        <p
          id={countId}
          className={cn('tabular text-right text-caption', tooLong ? 'text-danger' : 'text-muted-foreground')}
        >
          {tooLong ? 'Too long to send: ' : ''}
          {value.length.toLocaleString()} of {MESSAGE_LIMIT.toLocaleString()} characters
        </p>
      ) : null}
    </div>
  );
}
