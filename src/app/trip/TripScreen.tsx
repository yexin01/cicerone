import { Compass, Inbox, MessageCircle, Newspaper, ShieldCheck, Wallet } from 'lucide-react';
import { useEffect, useLayoutEffect } from 'react';
import { useDocumentTitle } from '../../components/ui/hooks/useDocumentTitle.ts';
import { BriefPanel } from '../../features/brief/index.ts';
import { ChatPanel } from '../../features/chat/index.ts';
import { ImportInbox } from '../../features/import/index.ts';
import { ItineraryWorkspace } from '../../features/itinerary/index.ts';
import { TripMap } from '../../features/map/index.ts';
import { MemorySuggestions } from '../../features/onboarding/index.ts';
import { NearbySearchPanel, PlaceDetailsPanel } from '../../features/places/index.ts';
import { PlanSummary } from '../../features/planner/index.ts';
import { BudgetPanel, TripHealthPanel } from '../../features/trip-tools/index.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import {
  useProposals,
  useTrip,
  useTripMeta,
  useTripsStore,
  useTripWarnings,
} from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { useTripHydration } from '../../lib/trip/hydrate.ts';
import { tripName, warningCounts } from '../../lib/trip/labels.ts';
import { useLegSync } from '../../lib/trip/legSync.ts';
import { readLayout, writeLayout } from './layoutPreferences.ts';
import { RegionBoundary } from './RegionBoundary.tsx';
import { TripHeader } from './TripHeader.tsx';
import { TripNotFound } from './TripNotFound.tsx';
import { TripWorkspaceLayout, type WorkspacePanel } from './TripWorkspaceLayout.tsx';
import { useTripView } from './useTripView.ts';

const DESKTOP = '(min-width: 1024px)';
const PHONE = '(max-width: 767px)';

/** Reopens last time's panel, on a desktop only: on smaller screens it would cover the trip. */
function reopenLastPanel(): void {
  const ui = useUiStore.getState();
  if (ui.activePanel !== null || !window.matchMedia(DESKTOP).matches) return;
  const last = readLayout().activePanel;
  if (last) ui.openPanel(last);
}

export function TripScreen({ tripId }: { tripId: string }) {
  const exists = useTrip(tripId) !== undefined;
  return exists ? <OpenTrip tripId={tripId} /> : <TripNotFound />;
}

function OpenTrip({ tripId }: { tripId: string }) {
  return useTripView(tripId, reopenLastPanel) ? <Workspace tripId={tripId} /> : null;
}

function Workspace({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const activePanel = useUiStore((s) => s.activePanel);
  const mapVisible = useUiStore((s) => s.mapVisible);
  const warnings = warningCounts(useTripWarnings(tripId)).attention;
  const pending = useProposals(tripId).filter((p) => p.status === 'pending').length;

  useLegSync(tripId);
  useTripHydration(tripId);
  useDocumentTitle(trip ? tripName(trip) : null);
  useEffect(() => {
    useTripsStore.getState().touchOpened(tripId);
    // the plan that made this trip has been seen now, whichever way led here
    const { generation, dismiss } = useGenerationStore.getState();
    if (generation?.status === 'succeeded' && generation.tripId === tripId) dismiss();
  }, [tripId]);
  // Remember which panel was last open. A layout effect, so it stops listening before the next
  // screen resets the view state.
  useLayoutEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (state.activePanel === previous.activePanel || window.matchMedia(PHONE).matches) return;
        writeLayout({ activePanel: state.activePanel });
      }),
    [],
  );

  const panel = (
    id: string,
    label: string,
    icon: WorkspacePanel['icon'],
    content: WorkspacePanel['content'],
    badge?: number,
  ): WorkspacePanel => ({
    id,
    label,
    icon,
    content: <RegionBoundary name={label}>{content}</RegionBoundary>,
    ...(badge ? { badge } : {}),
  });

  const chat = panel('chat', 'Chat', <MessageCircle />, <ChatPanel tripId={tripId} />, pending);
  const reading = [
    panel('brief', 'Brief', <Newspaper />, <BriefPanel tripId={tripId} />),
    panel('health', 'Health', <ShieldCheck />, <TripHealthPanel tripId={tripId} />, warnings),
    panel('budget', 'Budget', <Wallet />, <BudgetPanel tripId={tripId} />),
  ];
  const panels = readOnly
    ? reading
    : [
        chat,
        ...reading,
        panel('places', 'Explore', <Compass />, <NearbySearchPanel tripId={tripId} />),
        panel('inbox', 'Inbox', <Inbox />, <ImportInbox tripId={tripId} />),
      ];

  return (
    <>
      <TripWorkspaceLayout
        header={
          <RegionBoundary name="The trip header">
            <TripHeader tripId={tripId} readOnly={readOnly} />
          </RegionBoundary>
        }
        itinerary={
          <RegionBoundary name="The plan">
            <PlanSummary tripId={tripId} />
            {readOnly ? null : <MemorySuggestions tripId={tripId} />}
            <ItineraryWorkspace tripId={tripId} readOnly={readOnly} />
          </RegionBoundary>
        }
        map={
          <RegionBoundary name="The map">
            <TripMap tripId={tripId} readOnly={readOnly} />
          </RegionBoundary>
        }
        panels={panels}
        activePanel={activePanel}
        onActivePanelChange={(next) => {
          const ui = useUiStore.getState();
          if (next) ui.openPanel(next);
          else ui.closePanel();
        }}
        mapHidden={!mapVisible}
        onMapHiddenChange={(hidden) => useUiStore.getState().setMapVisible(!hidden)}
      />
      <RegionBoundary name="Place details">
        <PlaceDetailsPanel tripId={tripId} />
      </RegionBoundary>
    </>
  );
}
