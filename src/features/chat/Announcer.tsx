import { useEffect, useRef, useState } from 'react';
import { getCapabilitiesSnapshot } from '../../lib/config.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { nextSentences } from './speech.ts';
import { replyText, type ReplyEntry } from './thread.ts';

interface Line {
  key: number;
  text: string;
}

interface Heard {
  id: string;
  upTo: number;
  steps: Set<string>;
  over: boolean;
}

/** What a finished reply holds besides its words. */
function cardsIn(reply: ReplyEntry, offersMemory: boolean, demo: boolean): string[] {
  return reply.parts.flatMap((part) => {
    if (part.kind === 'tool' && part.name === 'propose_changes' && part.status === 'error') {
      return [`A change was refused. ${part.summary ?? ''}`.trim()];
    }
    if (part.kind === 'memory' && offersMemory) {
      return ['Cicerone asks whether to remember something. Nothing is saved until you choose.'];
    }
    if (part.kind === 'places') {
      return part.places.length === 1 ? ['1 place shown.'] : [`${part.places.length} places shown.`];
    }
    if (part.kind === 'proposal') {
      return [`Suggested change: ${part.change.summary}. Nothing changes until you apply it.`];
    }
    if (part.kind === 'grounded') {
      return [`A ${demo ? 'demo' : 'live web'} answer with sources is shown.`];
    }
    return [];
  });
}

/**
 * The only live region of the conversation. The transcript itself is silent, so that a reader is
 * not flooded with every fragment. Replies that were already over when first seen are not read out.
 */
export function Announcer({ reply }: { reply: ReplyEntry | undefined }) {
  const [lines, setLines] = useState<Line[]>([]);
  const heard = useRef<Heard | null>(null);
  const count = useRef(0);

  useEffect(() => {
    if (!reply) return;
    const say: string[] = [];
    if (heard.current?.id !== reply.id) {
      const streaming = reply.status === 'streaming';
      heard.current = { id: reply.id, upTo: 0, steps: new Set(), over: !streaming };
      if (streaming) say.push('Cicerone is replying.');
    }
    const state = heard.current;
    if (state.over) return;

    const finished = reply.status !== 'streaming';
    for (const part of reply.parts) {
      if (part.kind !== 'tool' || state.steps.has(part.id)) continue;
      state.steps.add(part.id);
      say.push(part.label);
    }
    const sentences = nextSentences(replyText(reply), state.upTo, finished);
    state.upTo = sentences.end;
    if (sentences.say) say.push(sentences.say);

    if (finished) {
      state.over = true;
      const demo = getCapabilitiesSnapshot().mode === 'demo';
      say.push(...cardsIn(reply, useProfileStore.getState().learningEnabled, demo));
      if (reply.status === 'done') say.push('Reply complete.');
      else if (reply.status === 'stopped') say.push('Reply stopped.');
      else say.push(`Reply failed. ${reply.error?.message ?? ''}`.trim());
    }
    if (say.length === 0) return;
    const added = say.map((text) => ({ key: ++count.current, text }));
    setLines((previous) => [...previous, ...added].slice(-8));
  }, [reply]);

  return (
    <div role="log" aria-label="Replies, read aloud" className="sr-only">
      {lines.map((line) => (
        <p key={line.key}>{line.text}</p>
      ))}
    </div>
  );
}
