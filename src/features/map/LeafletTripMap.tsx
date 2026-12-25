import 'leaflet/dist/leaflet.css';
import './map.css';
import L from 'leaflet';
import { useEffect, useMemo, useRef } from 'react';
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from 'react-leaflet';
import { Button, dayColor, useReducedMotion, useResizeObserver } from '../../components/ui/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { mapModel, type Pin } from './mapModel.ts';

const point = (at: LatLng): [number, number] => [at.lat, at.lng];

function pinIcon(pin: Pin, active: boolean): L.DivIcon {
  const size = active ? 40 : 30;
  return L.divIcon({
    className: 'trip-pin',
    // Only numbers and our own colour variable go into this markup, never text from the trip.
    html: `<span class="trip-pin-dot${active ? ' trip-pin-active' : ''}" style="background:${dayColor(pin.dayNumber).hex}">${pin.number}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });
}

const stayIcon = L.divIcon({
  className: 'trip-pin',
  html: '<span class="trip-pin-stay" aria-hidden="true">⌂</span>',
  iconSize: [30, 30],
  iconAnchor: [15, 15],
});

const previewIcon = L.divIcon({
  className: 'trip-pin',
  html: '<span class="trip-pin-preview" aria-hidden="true"></span>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

/** Markers are focusable buttons: give them a real name. */
const named = (name: string) => ({
  add: (event: L.LeafletEvent) => (event.target as L.Marker).getElement()?.setAttribute('aria-label', name),
});

/** Keeps the view on what is shown and tells Leaflet when its box changes size. */
function Camera({ points, fitKey }: { points: Array<[number, number]>; fitKey: string }) {
  const map = useMap();
  const fitted = useRef('');
  const [ref] = useResizeObserver<HTMLElement>(() => map.invalidateSize());

  useEffect(() => {
    ref(map.getContainer());
    return () => ref(null);
  }, [map, ref]);

  useEffect(() => {
    if (fitted.current === fitKey || points.length === 0) return;
    fitted.current = fitKey;
    map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 15, animate: false });
  }, [map, points, fitKey]);

  return null;
}

/** Flies to the stop of the latest "show on map" request. */
function Focus({ pins }: { pins: Pin[] }) {
  const map = useMap();
  const still = useReducedMotion();
  const focus = useUiStore((s) => s.focusRequest);
  const handled = useRef(0);
  useEffect(() => {
    if (!focus || handled.current === focus.nonce) return;
    const pin = pins.find((p) => p.id === focus.activityId);
    if (!pin) return;
    handled.current = focus.nonce;
    map.setView(point(pin.at), Math.max(map.getZoom(), 15), { animate: !still });
  }, [map, focus, pins, still]);
  return null;
}

export function LeafletTripMap({
  tripId,
  tiles,
}: {
  tripId: string;
  tiles: { url: string; attribution: string };
}) {
  const trip = useTrip(tripId);
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const hoveredId = useUiStore((s) => s.hoveredActivityId);
  const preview = useUiStore((s) => s.previewPlaces);
  const model = useMemo(
    () => (trip ? mapModel(trip, selectedDay, { withholdGoogle: true }) : null),
    [trip, selectedDay],
  );
  const points = useMemo(
    () => [...(model?.pins ?? []).map((p) => point(p.at)), ...(model?.stay ? [point(model.stay.at)] : [])],
    [model],
  );
  if (!trip || !model) return null;
  const centre = points[0] ?? (trip.center ? point(trip.center) : ([20, 0] as [number, number]));
  const previews = (preview?.places ?? []).filter((p) => p.location && p.provider !== 'google');

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={centre}
        zoom={points.length || trip.center ? 13 : 2}
        className="h-full w-full"
        scrollWheelZoom
      >
        <TileLayer url={tiles.url} attribution={tiles.attribution} />
        <Camera points={points} fitKey={`${selectedDay ?? 'all'}:${points.length}`} />
        <Focus pins={model.pins} />
        {model.lines.map((line) => (
          <Polyline
            key={line.dayNumber}
            positions={line.points.map(point)}
            pathOptions={{ color: dayColor(line.dayNumber).hex, weight: 3, opacity: 0.75, dashArray: '6 6' }}
          />
        ))}
        {model.stay ? (
          <Marker position={point(model.stay.at)} icon={stayIcon} eventHandlers={named(model.stay.name)} />
        ) : null}
        {previews.map((place) =>
          place.location ? (
            <Marker
              key={`${place.provider}:${place.id}`}
              position={point(place.location)}
              icon={previewIcon}
              eventHandlers={named(place.name)}
            >
              <Popup>{place.name}</Popup>
            </Marker>
          ) : null,
        )}
        {model.pins.map((pin) => {
          const active = pin.id === selectedId || pin.id === hoveredId;
          return (
            <Marker
              key={pin.id}
              position={point(pin.at)}
              icon={pinIcon(pin, active)}
              zIndexOffset={active ? 1000 : 0}
              eventHandlers={{
                ...named(pin.name),
                click: () => useUiStore.getState().select(pin.id),
                mouseover: () => useUiStore.getState().hover(pin.id),
                mouseout: () => useUiStore.getState().hover(null),
              }}
            >
              <Popup>
                <div className="flex flex-col items-start gap-1.5">
                  <strong>{pin.title}</strong>
                  <span>
                    Day {pin.dayNumber} at {pin.time}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => useUiStore.getState().openDetails({ activityId: pin.id, name: pin.title })}
                  >
                    Details
                  </Button>
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>
      {model.unplaced + model.withheld > 0 ? (
        <p className="pointer-events-none absolute top-2 right-2 left-14 z-(--z-raised) mx-auto w-fit rounded-md border border-border bg-surface/95 px-3 py-1.5 text-caption shadow-sm">
          {model.unplaced > 0 ? `${countLabel(model.unplaced, 'stop')} not on the map yet. ` : ''}
          {model.withheld > 0 ? `${countLabel(model.withheld, 'Google place')} not shown on this map.` : ''}
        </p>
      ) : null}
    </div>
  );
}
