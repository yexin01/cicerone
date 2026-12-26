/**
 * "Know before you go". What the server may keep is saved per trip for reading without a
 * connection; the live web check is only ever shown. Parts that come from the trip itself (time,
 * weather, packing list) do not wait for the briefing.
 */

import { useEffect, useId } from 'react';
import { Button, Callout, ErrorState, useReducedMotion } from '../../components/ui/index.ts';
import { useBrief } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { destinationNow } from '../../lib/trip/selectors.ts';
import type { DestinationBrief, Itinerary } from '../../../shared/schemas.ts';
import { AtAGlance } from './AtAGlance.tsx';
import { LiveUpdates } from './LiveUpdates.tsx';
import { OnTheGround } from './OnTheGround.tsx';
import { PackingList } from './PackingList.tsx';
import { Phrases } from './Phrases.tsx';
import { briefQuestion, briefRequest, briefSignature, currencyCode } from './request.ts';
import { Lines } from './Section.tsx';
import { Sources } from './Sources.tsx';
import { useBriefEntry, useBriefStore, type SavedBrief } from './store.ts';
import { YourDates } from './YourDates.tsx';

export function BriefPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  return trip ? <Briefing tripId={tripId} trip={trip} /> : null;
}

const when = (iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/** A saved copy as an answer from before; one without the written advice is worth asking again. */
const asAnswer = ({ brief, advice, savedAt }: SavedBrief) => ({
  response: { brief, ...(advice ? { advice } : {}) },
  at: advice === 'unavailable' ? 0 : Date.parse(savedAt) || 0,
});

const hasTips = (brief: DestinationBrief) =>
  [brief.bestAreas, brief.transportTips, brief.safetyTips, brief.etiquette].some((list) => list?.length);

function Chips({ sections }: { sections: { id: string; label: string }[] }) {
  const reducedMotion = useReducedMotion();
  const jump = (id: string) => {
    document.getElementById(id)?.scrollIntoView({
      block: 'start',
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
    document.getElementById(`${id}-title`)?.focus({ preventScroll: true });
  };
  return (
    <nav aria-label="Parts of the briefing">
      <ul className="flex flex-wrap gap-1.5">
        {sections.map(({ id, label }) => (
          <li key={id}>
            <Button variant="outline" size="sm" onClick={() => jump(id)}>
              {label}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Briefing({ tripId, trip }: { tripId: string; trip: Itinerary }) {
  const profile = useProfileStore((s) => s.profile);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const online = useOnlineStatus();
  const capabilities = useCapabilities();
  // Without a language model nobody will write the advice, however often it is asked for.
  const noModel = capabilities.status === 'ready' && !capabilities.canPlan;
  const prefix = useId();
  const entry = useBriefEntry(tripId);
  const request = briefRequest(trip, profile);
  const signature = briefSignature(trip);
  const question = request ? briefQuestion(request) : undefined;
  const saved = entry.saved?.signature === signature ? entry.saved : undefined;
  const query = useBrief(request, saved && saved.question === question ? asAnswer(saved) : undefined);
  /** What the server said since the page was loaded, as opposed to the copy from this device. */
  const answer = query.data && !query.data.kept ? query.data : undefined;

  const brief = query.data?.brief ?? saved?.brief;
  const advice = query.data ? query.data.advice : saved?.advice;
  const pending = brief === undefined && query.fetchStatus === 'fetching';
  const failed = brief === undefined && query.isError;

  useEffect(() => {
    if (!answer) return;
    const at = new Date(query.dataUpdatedAt).toISOString();
    useBriefStore.getState().keep(tripId, { signature, question }, answer, at);
  }, [answer, query.dataUpdatedAt, signature, question, tripId]);
  const packing = brief?.packing;
  useEffect(() => {
    if (packing) useBriefStore.getState().offer(tripId, signature, packing);
  }, [packing, signature, tripId]);

  const ids = {
    facts: `${prefix}facts`,
    dates: `${prefix}dates`,
    live: `${prefix}live`,
    ground: `${prefix}ground`,
    phrases: `${prefix}phrases`,
    packing: `${prefix}packing`,
    sources: `${prefix}sources`,
  };
  // The server makes no live check for a trip that is over.
  const over = request?.endDate !== undefined && request.endDate < destinationNow(trip).date;
  const showGround = pending || (brief !== undefined && hasTips(brief));
  const showPhrases = pending || Boolean(brief?.phrases?.length);
  const chips = [
    { id: ids.facts, label: 'At a glance', shown: true },
    { id: ids.dates, label: 'Your dates', shown: true },
    { id: ids.live, label: 'Live', shown: !over },
    { id: ids.ground, label: 'Local advice', shown: showGround },
    { id: ids.phrases, label: 'Phrases', shown: showPhrases },
    { id: ids.packing, label: 'Packing', shown: true },
  ].filter((chip) => chip.shown);

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      <div className="flex flex-col gap-3">
        <p className="eyebrow text-muted-foreground">Know before you go</p>
        {pending ? <Lines label="Preparing your briefing" /> : null}
        {brief?.summary ? <p className="text-base">{brief.summary}</p> : null}
        {!answer && saved ? (
          <p role="status" className="text-caption text-muted-foreground">
            Saved copy from {when(saved.savedAt)}.{query.isError ? ' It could not be updated just now.' : ''}
            {!online ? ' You are offline.' : ''}
          </p>
        ) : null}
        {!brief && !online ? (
          <Callout tone="info" title="Not saved for offline reading yet">
            The briefing needs a connection the first time you open it. Your packing list works either way.
          </Callout>
        ) : null}
        {failed ? (
          <ErrorState
            compact
            title="No briefing right now"
            message={query.error.message}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        ) : null}
        {brief && advice === 'unavailable' ? (
          <Callout
            tone="info"
            title={noModel ? 'Only the facts' : 'Only the facts for now'}
            action={
              noModel ? undefined : (
                <Button
                  size="sm"
                  variant="outline"
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  Try again
                </Button>
              )
            }
          >
            {noModel
              ? 'No AI model is set up on this server, so tips, etiquette and packing advice are not written.'
              : 'Tips, etiquette and packing advice could not be written this time.'}
          </Callout>
        ) : null}
        <Chips sections={chips} />
      </div>

      <AtAGlance
        id={ids.facts}
        trip={trip}
        brief={brief}
        pending={pending}
        home={currencyCode(profile.homeCurrency)}
      />
      <YourDates
        id={ids.dates}
        tripId={tripId}
        trip={trip}
        brief={brief}
        pending={pending}
        readOnly={readOnly}
      />
      {over ? null : (
        <LiveUpdates
          id={ids.live}
          answer={answer?.live}
          state={answer || failed ? 'checked' : query.isFetching ? 'checking' : 'saved'}
          online={online}
          refreshing={query.isFetching}
          failed={query.isRefetchError}
          onRefresh={() => void query.refetch()}
        />
      )}
      {showGround ? <OnTheGround id={ids.ground} brief={brief} pending={pending} /> : null}
      {showPhrases ? <Phrases id={ids.phrases} brief={brief} pending={pending} /> : null}
      <PackingList id={ids.packing} tripId={tripId} pending={pending} />
      {brief ? <Sources id={ids.sources} brief={brief} written={advice === 'written'} /> : null}
    </div>
  );
}
