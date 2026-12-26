/**
 * The map and everything around it, the same for both map libraries: what is drawn, what is
 * selected, where the camera goes, and the controls, notices and cards on top.
 */

import { X } from 'lucide-react';
import {
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { IconButton, useReducedMotion, useResizeObserver, useTheme } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useGeolocation } from '../../lib/hooks/useGeolocation.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { useHydrationStore } from '../../lib/trip/hydrate.ts';
import { useLegSyncStore } from '../../lib/trip/legSync.ts';
import { locatedStops } from '../../lib/trip/selectors.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { FindPlaceDialog } from '../places/index.ts';
import { AddToPlanDialog } from './AddToPlanDialog.tsx';
import type { CanvasProps, Insets, MapCamera, MarkerSpec } from './canvas.ts';
import { CanvasBoundary } from './CanvasBoundary.tsx';
import { GoogleCanvas, LeafletCanvas } from './canvases.ts';
import { declutter } from './declutter.ts';
import type { GoogleFailure } from './GoogleCanvas.tsx';
import { lineStyle } from './lineStyle.ts';
import { MapLoading } from './MapLoading.tsx';
import {
  buildMapModel,
  initialView,
  isStopPin,
  keptTitle,
  stopFromPin,
  type MapPin,
  type PreviewPin,
  type SavedPin,
  type UnplacedStop,
} from './mapModel.ts';
import { MapToolbar } from './MapToolbar.tsx';
import { NotOnMap } from './NotOnMap.tsx';
import { PinCard } from './PinCard.tsx';
import { NothingToShow, PlaceList } from './PlaceList.tsx';
import { useCameraControl } from './useCameraControl.ts';

export type MapProvider =
  | { kind: 'leaflet'; tiles: { url: string; attribution: string } }
  | {
      kind: 'google';
      browserKey: string;
      mapId: string | undefined;
      onFailure: (reason: GoogleFailure) => void;
    };

export interface MapViewProps {
  tripId: string;
  trip: Itinerary;
  readOnly: boolean;
  provider: MapProvider;
  /** Why this is not the map that was expected, shown over it. */
  notice?: ReactNode;
  /** Starts the canvas again after it failed to start. */
  onRestart: () => void;
}

/** Narrower than this, controls show icons only. */
const COMPACT_WIDTH = 560;
/** Up to this many suggestions are labelled at once. */
const LABELLED = 4;
/** Lower than this, the card says less and notices make room for it. */
const SHORT_HEIGHT = 440;
/** Room below the card for the map library's credit line. */
const CREDIT_HEIGHT = 24;

/** Keys with which a focused map is panned or zoomed. */
const MOVING_KEYS = /^(Arrow(Up|Down|Left|Right)|[+\-=_])$/;
const ZOOM_BUTTONS = '.leaflet-control-zoom, .gm-bundled-control';

/** Pins that are only context are not selectable, spread apart or counted. */
const isContext = (pin: MapPin) => isStopPin(pin) && pin.faint;

/** Drawing order: context below saved places below stops below whatever is being looked at. */
function zIndexOf(pin: MapPin, selected: boolean, hovered: boolean): number {
  if (selected) return 10_000;
  if (hovered) return 5_000;
  if (isStopPin(pin)) return pin.faint ? -3_000 : 0;
  return pin.kind === 'preview' ? 1_000 : pin.kind === 'stay' ? -500 : -1_000;
}

export function MapView({ tripId, trip, readOnly, provider, notice, onRestart }: MapViewProps) {
  // Anything from Google stays off a map that is not Google's.
  const withholdGoogle = provider.kind !== 'google';
  const ownLabels = useCapabilities().placeDetailsUi === 'google_ui_kit';
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const hoveredId = useUiStore((s) => s.hoveredActivityId);
  const focus = useUiStore((s) => s.focusRequest);
  const preview = useUiStore((s) => s.previewPlaces);
  const userLocation = useUiStore((s) => s.userLocation);
  const lookingUp = useHydrationStore((s) => s.byTrip[tripId]?.status === 'checking');
  const routeCredit = useLegSyncStore((s) => s.byTrip[tripId]?.attribution);
  const online = useOnlineStatus();
  const { resolved: theme } = useTheme();
  const reducedMotion = useReducedMotion();
  const embedded = useTripWorkspace() === null;
  const geolocation = useGeolocation();

  const [showSaved, setShowSaved] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [extraKey, setExtraKey] = useState<string | null>(null);
  const [hoveredExtra, setHoveredExtra] = useState<string | null>(null);
  const [focusCard, setFocusCard] = useState(false);
  const [finding, setFinding] = useState<UnplacedStop | null>(null);
  const [adding, setAdding] = useState<PreviewPin | SavedPin | null>(null);
  const [camera, setCamera] = useState<MapCamera | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const [tilesFailing, setTilesFailing] = useState(false);

  const model = useMemo(
    () => buildMapModel(trip, { selectedDay, withholdGoogle, showSaved, preview }),
    [trip, selectedDay, withholdGoogle, showSaved, preview],
  );
  const [initial] = useState(() => initialView(model, trip));

  // A stop selected elsewhere replaces whatever else was open.
  const [lastSelected, setLastSelected] = useState(selectedId);
  if (lastSelected !== selectedId) {
    setLastSelected(selectedId);
    if (selectedId) setExtraKey(null);
  }

  const selectedKey = selectedId ?? extraKey;
  const selectedPin = model.pins.find((pin) => pin.key === selectedKey && !isContext(pin)) ?? null;
  const hoveredKey = hoveredId ?? hoveredExtra;

  const offsets = useMemo(
    () =>
      declutter(
        model.pins.filter((pin) => !isContext(pin)),
        zoom ?? initial.zoom,
      ),
    [model, zoom, initial],
  );

  const markers = useMemo(() => {
    const fewSuggestions = model.pins.filter((pin) => pin.kind === 'preview').length <= LABELLED;
    return model.pins.map((pin): MarkerSpec => {
      const context = isContext(pin);
      const selected = !context && (pin.key === selectedKey || (pin.kind === 'preview' && pin.active));
      const hovered = !context && pin.key === hoveredKey;
      return {
        key: pin.key,
        at: pin.at,
        name: pin.name,
        zIndex: zIndexOf(pin, selected, hovered),
        offset: offsets.get(pin.key),
        current: pin.key === selectedKey,
        focusable: !context,
        face: {
          kind: pin.kind,
          ...(isStopPin(pin)
            ? { number: pin.number, color: pin.color, hollow: pin.hollow, faint: pin.faint }
            : {}),
          selected,
          hovered,
          // A few suggestions are named where they are; many labels would bury the map. A stop's
          // name appears when pointed at.
          ...((pin.kind === 'preview' && (selected || hovered || fewSuggestions)) || (hovered && !selected)
            ? { label: pin.title }
            : {}),
        },
      };
    });
  }, [model, selectedKey, hoveredKey, offsets]);

  const highlighted = hoveredId ?? selectedId;
  const lines = useMemo(
    () =>
      model.lines.map((line) => ({
        key: line.key,
        path: line.path,
        style: lineStyle(line, highlighted, theme),
      })),
    [model, highlighted, theme],
  );

  const host = useRef<HTMLDivElement | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const insets = useMemo(
    () => (): Insets => {
      const height = host.current?.clientHeight ?? 0;
      let above = (top.current?.offsetHeight ?? 0) + 28;
      let below = (foot.current?.offsetHeight ?? 0) + CREDIT_HEIGHT + 20;
      // A short map keeps most of its height for the pins themselves.
      const room = height * 0.65;
      if (height > 0 && above + below > room) {
        const scale = room / (above + below);
        above *= scale;
        below *= scale;
      }
      return { top: above, right: 48, bottom: below, left: 32 };
    },
    [],
  );

  const day = model.dayNumber;
  const focusNonce = focus && focus.activityId === selectedId ? focus.nonce : null;
  const control = useCameraControl({
    camera,
    viewKey: `${tripId}:${day ?? 'all'}`,
    viewPoints: model.viewPoints,
    tripPoints: model.tripPoints,
    previewKey: model.pins.flatMap((p) => (p.kind === 'preview' ? [p.key] : [])).join('|'),
    previewPoints: model.pins.flatMap((p) => (p.kind === 'preview' ? [p.at] : [])),
    selected: selectedPin ? { key: selectedPin.key, at: selectedPin.at } : null,
    focusNonce,
    animate: !reducedMotion,
    insets,
  });

  // Asked to show a stop of a day that is filtered out: show that day. Only for a new request, so
  // that the day filter stays the traveler's to change.
  const showItsDay = useEffectEvent(() => {
    const found = model.pins.find((pin) => pin.key === focus?.activityId);
    const ui = useUiStore.getState();
    if (found && isStopPin(found) && found.faint && ui.selectedActivityId === found.key) {
      ui.select(found.key, { dayNumber: found.dayNumber });
    }
  });
  useEffect(() => showItsDay(), [focus?.nonce]);

  // The position is shown when asked for; the map then moves to it once.
  const awaitingLocation = useRef(false);
  useEffect(() => {
    if (!userLocation || !awaitingLocation.current) return;
    awaitingLocation.current = false;
    control.goTo(userLocation.location);
  }, [userLocation, control]);

  const [sizeRef, size] = useResizeObserver<HTMLDivElement>((next) => {
    // Hidden with no size at all, there is nothing to lay out; the next size does it.
    if (next.width > 0 && next.height > 0) control.resized();
  });
  const attachHost = useMemo(
    () => (node: HTMLDivElement | null) => {
      host.current = node;
      sizeRef(node);
    },
    [sizeRef],
  );

  const activate = (key: string, via: 'pointer' | 'keyboard') => {
    const pin = model.pins.find((p) => p.key === key);
    if (!pin) return;
    const ui = useUiStore.getState();
    control.selectingFromMap(key);
    if (isStopPin(pin)) {
      setExtraKey(null);
      // A faint pin belongs to another day: selecting it shows that day.
      ui.select(key, pin.faint ? { dayNumber: pin.dayNumber } : {});
    } else {
      ui.clearSelection();
      setExtraKey(key);
      if (pin.kind === 'preview' && preview) ui.setPreviewPlaces({ ...preview, activeId: pin.place?.id });
    }
    if (via === 'keyboard') setFocusCard(true);
  };

  const hover = (key: string | null) => {
    const pin = key === null ? undefined : model.pins.find((p) => p.key === key);
    useUiStore.getState().hover(pin && isStopPin(pin) && !pin.faint ? pin.key : null);
    setHoveredExtra(pin && !isStopPin(pin) ? pin.key : null);
  };

  // Focus returns to the pin for the keyboard only: the map pans to a focused pin, which a
  // traveler who closed the card by pointer did not ask for.
  const byPointer = useRef(false);
  const closeCard = () => {
    const key = selectedKey;
    const hadFocus = foot.current?.contains(document.activeElement) ?? false;
    useUiStore.getState().clearSelection();
    setExtraKey(null);
    if (!hadFocus || !key || byPointer.current) return;
    const pins = host.current?.querySelectorAll<HTMLElement>('[data-pin-key]') ?? [];
    // Leaflet marks the element that takes focus, Google's map something inside it.
    Array.from(pins)
      .find((node) => node.dataset.pinKey === key)
      ?.closest<HTMLElement>('[tabindex], button')
      ?.focus();
  };

  // The list covers the map; whoever closes it goes back to the button that opened it.
  const opener = useRef<HTMLElement | null>(null);
  const toggleList = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setListOpen(!listOpen);
  };
  const closeList = () => {
    setListOpen(false);
    // Once the toolbar is usable again.
    requestAnimationFrame(() => opener.current?.focus());
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (listOpen) closeList();
    else if (selectedPin) closeCard();
    else return;
    event.preventDefault();
  };

  const openDetails = (pin: MapPin) => {
    const ui = useUiStore.getState();
    if (isStopPin(pin)) {
      const { place } = pin.activity;
      ui.openDetails({
        activityId: pin.key,
        name: pin.title,
        forDate: pin.date,
        ...(place ? { place } : {}),
      });
    } else if (pin.kind !== 'stay') {
      const place = pin.kind === 'preview' ? pin.place : pin.saved.place;
      if (place) {
        ui.openDetails({
          place: { provider: place.provider, id: place.id },
          name: pin.title,
          stop: stopFromPin(pin, keptTitle(pin, ownLabels)),
        });
      }
    }
  };

  const detailsOf = (activity: Activity) =>
    useUiStore.getState().openDetails({ activityId: activity.id, name: activity.title });

  const showFromList = (pin: MapPin) => {
    setListOpen(false);
    if (isStopPin(pin)) {
      setExtraKey(null);
      useUiStore.getState().focusOnMap(pin.key);
    } else {
      activate(pin.key, 'pointer');
      control.goTo(pin.at);
    }
    setFocusCard(true);
  };

  const fitDayNumber = day ?? (selectedPin && isStopPin(selectedPin) ? selectedPin.dayNumber : null);
  const fitDay = () => {
    if (fitDayNumber === null) return;
    control.fitPoints(
      locatedStops(trip, fitDayNumber).flatMap((s) => {
        const pin = model.pins.find((p) => p.key === s.activity.id);
        return pin ? [pin.at] : [];
      }),
    );
  };

  const toggleLocation = () => {
    if (userLocation) {
      awaitingLocation.current = false;
      geolocation.stop();
    } else {
      awaitingLocation.current = true;
      geolocation.request();
    }
  };

  const canvasProps: CanvasProps = {
    initial,
    markers,
    lines,
    here: userLocation ? { at: userLocation.location, accuracyMeters: userLocation.accuracyMeters } : null,
    theme,
    embedded,
    layerKey: `${tripId}:${day ?? 'all'}`,
    onCamera: setCamera,
    onZoom: setZoom,
    onUserMove: control.userMoved,
    onBackgroundClick: () => {
      if (selectedKey) closeCard();
    },
    onPinActivate: activate,
    onPinHover: hover,
    onTilesFailing: setTilesFailing,
  };

  const hasEstimates = model.lines.some((line) => line.estimated);
  const stopCount = trip.days.reduce((sum, d) => sum + d.activities.length, 0);
  const compact = size.width > 0 && size.width < COMPACT_WIDTH;
  const short = size.height > 0 && size.height < SHORT_HEIGHT;
  // On a short map an open card leaves no room for the notices.
  const crowded = short && selectedPin !== null;
  const listPins = model.pins.filter((pin) => !isContext(pin));

  return (
    <>
      <div
        className="trip-map relative isolate h-full w-full overflow-hidden"
        onKeyDown={onKeyDown}
        onKeyDownCapture={() => {
          byPointer.current = false;
        }}
        onPointerDownCapture={() => {
          byPointer.current = true;
        }}
      >
        <div
          ref={top}
          inert={listOpen}
          className="pointer-events-none absolute top-2 right-12 left-2 z-(--z-header) flex flex-col items-start gap-2"
        >
          <MapToolbar
            compact={compact}
            onFitTrip={model.tripPoints.length > 0 ? control.fitTrip : null}
            fitDay={fitDayNumber === null ? null : { dayNumber: fitDayNumber, fit: fitDay }}
            list={{ open: listOpen, toggle: toggleList }}
            saved={
              model.savedCount > 0
                ? { count: model.savedCount, shown: showSaved, toggle: () => setShowSaved(!showSaved) }
                : null
            }
            location={
              'geolocation' in navigator
                ? {
                    shown: userLocation !== null,
                    busy: geolocation.status === 'requesting',
                    toggle: toggleLocation,
                  }
                : null
            }
          />
          {crowded ? null : (
            <>
              {notice}
              {!online ? (
                <Notice>You are offline. Parts of the map may be missing.</Notice>
              ) : tilesFailing ? (
                <Notice>Map images could not be loaded. Your stops are still placed.</Notice>
              ) : null}
              {geolocation.message ? <Notice>{geolocation.message}</Notice> : null}
              <NotOnMap
                trip={trip}
                stops={model.unplaced}
                lookingUp={lookingUp}
                readOnly={readOnly}
                onFind={setFinding}
              />
              {model.hiddenElsewhere > 0 ? (
                <Notice>Some places from Google are only shown on a Google map.</Notice>
              ) : null}
            </>
          )}
        </div>

        <div
          ref={attachHost}
          // What the list covers is out of reach until it is closed.
          inert={listOpen}
          className="h-full w-full"
          // Zooming and keyboard panning have no event of their own that our moves do not share.
          onWheelCapture={control.userMoved}
          onDoubleClickCapture={control.userMoved}
          onTouchMoveCapture={control.userMoved}
          onKeyDownCapture={(event) => {
            if (MOVING_KEYS.test(event.key)) control.userMoved();
          }}
          onClickCapture={(event: SyntheticEvent) => {
            if ((event.target as Element).closest(ZOOM_BUTTONS)) control.userMoved();
          }}
        >
          <CanvasBoundary
            onRetry={onRestart}
            fallback={<PlaceList trip={trip} dayNumber={day} pins={listPins} onDetails={detailsOf} />}
          >
            <Suspense fallback={<MapLoading />}>
              {provider.kind === 'google' ? (
                <GoogleCanvas
                  {...canvasProps}
                  browserKey={provider.browserKey}
                  mapId={provider.mapId}
                  onFailure={provider.onFailure}
                />
              ) : (
                <LeafletCanvas {...canvasProps} tiles={provider.tiles} />
              )}
            </Suspense>
          </CanvasBoundary>
        </div>

        {model.pins.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 z-(--z-raised) grid place-items-center p-4">
            <NothingToShow hasStops={stopCount > 0} />
          </div>
        ) : null}

        <div
          ref={foot}
          className="pointer-events-none absolute inset-x-2 bottom-6 z-(--z-header) flex flex-col items-center gap-1.5"
        >
          {!listOpen && selectedPin ? (
            <PinCard
              trip={trip}
              pin={selectedPin}
              readOnly={readOnly}
              brief={short}
              takeFocus={focusCard}
              onFocusTaken={() => setFocusCard(false)}
              onClose={closeCard}
              onDetails={openDetails}
              onAdd={(pin) => {
                if (pin.kind === 'preview' || pin.kind === 'saved') setAdding(pin);
              }}
            />
          ) : null}
          {!crowded && (hasEstimates || routeCredit) ? (
            <p className="max-w-full self-start rounded-sm bg-surface/90 px-1.5 py-0.5 text-[0.6875rem] leading-tight text-muted-foreground">
              {hasEstimates ? 'Dashed lines are straight-line estimates, not routes. ' : ''}
              {routeCredit ? `Travel data: ${routeCredit}` : ''}
            </p>
          ) : null}
        </div>

        {listOpen ? (
          <section
            aria-label="List of places"
            className="absolute inset-0 z-(--z-panel) flex flex-col bg-surface"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
              <h2 className="font-semibold">{day === null ? 'All places' : `Places on day ${day}`}</h2>
              <IconButton label="Close the list" autoFocus onClick={closeList}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <PlaceList
                trip={trip}
                dayNumber={day}
                pins={listPins}
                onShow={showFromList}
                onDetails={detailsOf}
              />
            </div>
          </section>
        ) : null}
      </div>

      {finding ? (
        <FindPlaceDialog
          tripId={tripId}
          trip={trip}
          stop={finding}
          onClose={() => setFinding(null)}
          onFound={() => {
            control.userMoved();
            useUiStore.getState().focusOnMap(finding.activityId);
            // The button this was opened with may be gone: on to the stop, once the dialog is.
            requestAnimationFrame(() => setFocusCard(true));
          }}
        />
      ) : null}
      {adding ? (
        <AddToPlanDialog
          tripId={tripId}
          trip={trip}
          pin={adding}
          initialDay={day ?? trip.days[0]?.dayNumber ?? 1}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="pointer-events-auto max-w-sm rounded-md border border-border bg-surface px-3 py-1.5 text-caption shadow-sm"
    >
      {children}
    </p>
  );
}
