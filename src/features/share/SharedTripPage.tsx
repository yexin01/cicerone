/**
 * A trip somebody sent, either inside the link (`/s#...`) or behind a short link (`/shared/:token`).
 * It is shown from memory, read-only, and nothing is kept unless the viewer saves a copy. No
 * account, no questions first.
 */

import { useEffect, useState } from 'react';
import { Page } from '../../app/layout/Page.tsx';
import { LoadingBlock, VisuallyHidden } from '../../components/ui/index.ts';
import { useCapabilities, useConfig } from '../../lib/config.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { isSharePayload } from '../../../shared/share.ts';
import { readLinkPayload, readStoredShare, type SharedTrip } from './model/sharedTrip.ts';
import { useShareBackend } from './shareBackend.ts';
import { LinkProblemScreen, type Problem } from './shared/LinkProblemScreen.tsx';
import { SharedTripView, type SharedBy } from './shared/SharedTripView.tsx';

/** How long to wait for the accounts feature, which is what can look a short link up. */
const BACKEND_PATIENCE_MS = 15_000;

export function SharedTripPage({ token }: { token?: string }) {
  return token === undefined ? <FromLink /> : <FromShortLink token={token} />;
}

function Loading() {
  return (
    <Page width="narrow">
      <VisuallyHidden as="h1">Shared trip</VisuallyHidden>
      <LoadingBlock label="Opening the shared trip" />
    </Page>
  );
}

const readHash = () => window.location.hash.slice(1);

/** The payload in the address. Another link pasted into the same tab replaces the trip. */
function usePayload(): string {
  const [payload, setPayload] = useState(readHash);
  useEffect(() => {
    const onChange = () => {
      const next = readHash();
      // Any other fragment is a jump within the page, not another trip.
      if (isSharePayload(next)) setPayload(next);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return payload;
}

/** Puts an accepted trip into memory and shows it. */
function Open({ itinerary, via }: { itinerary: Itinerary; via: SharedBy }) {
  const [opened, setOpened] = useState<{ itinerary: Itinerary; tripId: string } | null>(null);
  useEffect(() => {
    let current = true;
    // The store is not written while React renders.
    queueMicrotask(() => {
      if (!current) return;
      setOpened({ itinerary, tripId: useTripsStore.getState().openEphemeralTrip(itinerary) });
    });
    return () => {
      current = false;
    };
  }, [itinerary]);
  if (opened?.itinerary !== itinerary) return <Loading />;
  return <SharedTripView key={opened.tripId} tripId={opened.tripId} via={via} />;
}

function FromLink() {
  const payload = usePayload();
  const [read, setRead] = useState<{ payload: string; trip: SharedTrip } | null>(null);
  useEffect(() => {
    let current = true;
    void readLinkPayload(payload).then((trip) => {
      if (current) setRead({ payload, trip });
    });
    return () => {
      current = false;
    };
  }, [payload]);
  if (read?.payload !== payload) return <Loading />;
  return read.trip.ok ? (
    <Open itinerary={read.trip.itinerary} via="link" />
  ) : (
    <LinkProblemScreen problem={read.trip.problem} />
  );
}

type Looked = SharedTrip | { ok: false; problem: Problem };

function FromShortLink({ token }: { token: string }) {
  const backend = useShareBackend();
  const { status, cloud } = useCapabilities();
  const config = useConfig();
  const [attempt, setAttempt] = useState(0);
  const [looked, setLooked] = useState<{ attempt: number; result: Looked } | null>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!backend) return;
    let current = true;
    const settle = (result: Looked) => {
      if (current) setLooked({ attempt, result });
    };
    backend.get(token).then(
      (value) => settle(readStoredShare(value)),
      () => settle({ ok: false, problem: 'unreachable' }),
    );
    return () => {
      current = false;
    };
  }, [backend, token, attempt]);

  const waiting = !backend && cloud;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setGaveUp(true), BACKEND_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // A trip already on screen stays, whatever happens to the backend afterwards.
  if (looked?.attempt === attempt) {
    return looked.result.ok ? (
      <Open itinerary={looked.result.itinerary} via="shortLink" />
    ) : (
      <LinkProblemScreen problem={looked.result.problem} onRetry={() => setAttempt((n) => n + 1)} />
    );
  }
  if (!backend) {
    if (status === 'ready' && !cloud) return <LinkProblemScreen problem="no_accounts" />;
    if (status === 'offline') {
      return <LinkProblemScreen problem="unreachable" onRetry={() => void config.refetch()} />;
    }
    if (gaveUp) {
      return <LinkProblemScreen problem="unreachable" onRetry={() => window.location.reload()} />;
    }
  }
  return <Loading />;
}
