/** The OpenStreetMap implementation. Leaflet's stylesheet is loaded by the app's own. */

import './map.css';
import L from 'leaflet';
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Circle,
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  TileLayer,
  ZoomControl,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import type { CanvasProps, LineSpec, MarkerSpec } from './canvas.ts';
import { latLng, leafletCamera } from './leafletCamera.ts';
import { paintPin } from './pinFace.ts';

const PIN_SIZE = 30;
/**
 * OpenStreetMap asks for a link to its licence with the credit. A deployment that wrote its own
 * markup keeps it as it is.
 */
const creditLine = (attribution: string) =>
  attribution.includes('<')
    ? attribution
    : attribution.replace(
        'OpenStreetMap',
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">$&</a>',
      );
/** Failed images with none loaded before the traveler is told. */
const TILE_FAILURES = 4;

function Bridge({
  onCamera,
  onZoom,
  onUserMove,
  onBackgroundClick,
}: Pick<CanvasProps, 'onCamera' | 'onZoom' | 'onUserMove' | 'onBackgroundClick'>) {
  const map = useMap();
  useMapEvents({
    zoomend: () => onZoom(map.getZoom()),
    dragstart: () => onUserMove(),
    click: () => onBackgroundClick(),
  });

  const attach = useEffectEvent((instance: L.Map) => {
    // The credit line keeps to the data: the library's own link would not fit on a phone.
    instance.attributionControl?.setPrefix(false);
    // The map takes focus for the arrow and zoom keys, so it needs a role and a name.
    instance.getContainer().setAttribute('role', 'group');
    instance.getContainer().setAttribute('aria-label', 'Trip map: arrow keys move it, plus and minus zoom');
    onCamera(leafletCamera(instance));
    onZoom(instance.getZoom());
  });
  const detach = useEffectEvent(() => onCamera(null));
  useEffect(() => {
    attach(map);
    return () => detach();
  }, [map]);
  return null;
}

function PinMarker({
  spec,
  onActivate,
  onHover,
}: {
  spec: MarkerSpec;
  onActivate: CanvasProps['onPinActivate'];
  onHover: CanvasProps['onPinHover'];
}) {
  const marker = useRef<L.Marker>(null);
  const [face] = useState(() => document.createElement('span'));
  useLayoutEffect(() => paintPin(face, spec.face), [face, spec.face]);
  const { dx = 0, dy = 0 } = spec.offset ?? {};
  const icon = useMemo(
    () =>
      L.divIcon({
        className: 'trip-pin',
        html: face,
        iconSize: [PIN_SIZE, PIN_SIZE],
        iconAnchor: [PIN_SIZE / 2 - dx, PIN_SIZE / 2 - dy],
      }),
    [face, dx, dy],
  );

  const { key, name, current, focusable } = spec;
  useEffect(() => {
    const element = marker.current?.getElement();
    if (!element) return;
    element.dataset.pinKey = key;
    if (focusable) {
      element.setAttribute('aria-label', name);
    } else {
      // Context for the eye only; the day filter and the list reach these stops.
      element.setAttribute('aria-hidden', 'true');
      element.removeAttribute('role');
      element.removeAttribute('tabindex');
    }
    if (current) element.setAttribute('aria-current', 'true');
    else element.removeAttribute('aria-current');
  });

  // Keyboard focus highlights the stop in the timeline, as the pointer does.
  const highlight = useEffectEvent((on: boolean) => onHover(on ? key : null));
  useEffect(() => {
    const element = marker.current?.getElement();
    if (!element || !focusable) return;
    const enter = () => highlight(true);
    const leave = () => highlight(false);
    element.addEventListener('focus', enter);
    element.addEventListener('blur', leave);
    return () => {
      element.removeEventListener('focus', enter);
      element.removeEventListener('blur', leave);
    };
  }, [focusable]);

  const handlers = useMemo(
    () => ({
      click: () => onActivate(key, 'pointer'),
      keydown: (event: L.LeafletKeyboardEvent) => {
        const pressed = event.originalEvent.key;
        if (pressed !== 'Enter' && pressed !== ' ') return;
        event.originalEvent.preventDefault();
        onActivate(key, 'keyboard');
      },
      mouseover: () => onHover(key),
      mouseout: () => onHover(null),
    }),
    [key, onActivate, onHover],
  );

  return (
    <Marker
      ref={marker}
      position={latLng(spec.at)}
      icon={icon}
      zIndexOffset={spec.zIndex}
      keyboard={focusable}
      eventHandlers={handlers}
    />
  );
}

function RouteLine({ spec }: { spec: LineSpec }) {
  const line = useRef<L.Polyline>(null);
  const { color, weight, opacity, dash, order } = spec.style;
  useEffect(() => {
    if (order > 2) line.current?.bringToFront();
  }, [order]);
  return (
    <Polyline
      ref={line}
      positions={spec.path.map(latLng)}
      interactive={false}
      pathOptions={{ color, weight, opacity, dashArray: dash ? dash.join(' ') : '', lineCap: 'round' }}
    />
  );
}

export function LeafletCanvas({
  tiles,
  initial,
  markers,
  lines,
  here,
  embedded,
  layerKey,
  onCamera,
  onZoom,
  onUserMove,
  onBackgroundClick,
  onPinActivate,
  onPinHover,
  onTilesFailing,
}: CanvasProps & { tiles: { url: string; attribution: string } }) {
  // Fixed when the map is made. In a scrolling page one finger must keep scrolling the page.
  const [fixed] = useState(() => ({
    center: latLng(initial.center),
    zoom: initial.zoom,
    scrollWheelZoom: !embedded,
    dragging: !(embedded && window.matchMedia('(pointer: coarse)').matches),
  }));
  const tally = useRef({ failed: 0, loaded: 0 });
  const tileHandlers = useMemo(
    () => ({
      tileload: () => {
        tally.current.loaded += 1;
        onTilesFailing(false);
      },
      tileerror: () => {
        tally.current.failed += 1;
        if (tally.current.loaded === 0 && tally.current.failed >= TILE_FAILURES) onTilesFailing(true);
      },
    }),
    [onTilesFailing],
  );

  return (
    <MapContainer
      center={fixed.center}
      zoom={fixed.zoom}
      scrollWheelZoom={fixed.scrollWheelZoom}
      dragging={fixed.dragging}
      zoomControl={false}
      className="h-full w-full"
    >
      <TileLayer
        url={tiles.url}
        attribution={creditLine(tiles.attribution)}
        maxZoom={19}
        eventHandlers={tileHandlers}
      />
      <ZoomControl position="topright" />
      <Bridge
        onCamera={onCamera}
        onZoom={onZoom}
        onUserMove={onUserMove}
        onBackgroundClick={onBackgroundClick}
      />
      {lines.map((spec) => (
        <RouteLine key={spec.key} spec={spec} />
      ))}
      {here?.accuracyMeters ? (
        <Circle
          center={latLng(here.at)}
          radius={here.accuracyMeters}
          interactive={false}
          className="trip-here-accuracy"
        />
      ) : null}
      {here ? (
        <>
          {/* A halo tells the traveler apart from the faint pins of other days. */}
          <CircleMarker center={latLng(here.at)} radius={15} interactive={false} className="trip-here-halo" />
          <CircleMarker center={latLng(here.at)} radius={8} interactive={false} className="trip-here-dot" />
        </>
      ) : null}
      <Fragment key={layerKey}>
        {markers.map((spec) => (
          <PinMarker key={spec.key} spec={spec} onActivate={onPinActivate} onHover={onPinHover} />
        ))}
      </Fragment>
    </MapContainer>
  );
}
