/** "How Cicerone sees you", updating as the page is edited, and the exact words the planner gets. */

import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { renderProfileForPrompt, summarizeProfile } from '../../../shared/personalization.ts';
import { Button, Card, Collapsible, SegmentedControl } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';

/** How many memories each part of the app passes on (the server's prompts set these). */
const AUDIENCES = { plans: 10, chat: 15 } as const;
type Audience = keyof typeof AUDIENCES;

export function SummaryCard({ onTakeQuiz }: { onTakeQuiz: () => void }) {
  const profile = useProfileStore((s) => s.profile);
  const chips = summarizeProfile(profile);

  return (
    <Card as="section" aria-labelledby="summary-title" className="flex flex-col gap-3 p-4">
      <h2 id="summary-title" className="text-subheading">
        How Cicerone sees you
      </h2>
      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <li
              key={chip}
              className="rounded-full bg-primary-subtle px-2.5 py-1 text-caption font-semibold break-words text-primary"
            >
              {chip}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          Nothing in particular yet. Answer a few quick questions, or fill in only what matters to you.
        </p>
      )}
      <Button
        variant={chips.length > 0 ? 'ghost' : 'primary'}
        size="sm"
        className="self-start"
        leadingIcon={<Sparkles aria-hidden="true" />}
        onClick={onTakeQuiz}
      >
        {chips.length > 0 ? 'Retake the quick questions' : 'Answer a few quick questions'}
      </Button>
      <Collapsible
        title="What the planner is told"
        className="border-t border-border"
        contentClassName="pb-0"
      >
        <Disclosure />
      </Collapsible>
    </Card>
  );
}

function Disclosure() {
  const profile = useProfileStore((s) => s.profile);
  const learning = useProfileStore((s) => s.learningEnabled);
  const [audience, setAudience] = useState<Audience>('plans');
  const withheld = audience === 'chat' && !learning;
  const text = renderProfileForPrompt(profile, undefined, { maxMemories: AUDIENCES[audience] });

  return (
    <div className="flex flex-col gap-2.5 text-sm">
      <SegmentedControl<Audience>
        label="Told to"
        size="sm"
        fullWidth
        options={[
          { value: 'plans', label: 'Planner' },
          { value: 'chat', label: 'Chat' },
        ]}
        value={audience}
        onValueChange={setAudience}
      />
      {withheld ? (
        <p>Learning is switched off, so the chat is told nothing about you.</p>
      ) : text ? (
        <pre
          tabIndex={0}
          aria-label="Text sent about you"
          className="max-h-72 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap"
        >
          {text}
        </pre>
      ) : (
        <p>Nothing yet: plans are made without knowing anything about you.</p>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-4 text-caption text-muted-foreground">
        <li>This is the text the AI model receives, word for word.</li>
        <li>What you choose for a particular trip takes the place of the same line here.</li>
        <li>
          Your home currency sets how prices are shown. Destination ideas also use your home city and
          interests, and briefings use at most 8 memories.
        </li>
        {learning ? (
          <li>To word new suggestions, learning also sends your memories and a digest of recent actions.</li>
        ) : null}
        <li>Your profile travels with each request and is not kept on the server.</li>
      </ul>
    </div>
  );
}
