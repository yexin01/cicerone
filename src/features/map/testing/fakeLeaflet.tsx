/* eslint-disable react-refresh/only-export-components -- stands in for a library in tests */
/**
 * `react-leaflet` for tests: the same components, as plain elements, and a map that records where
 * it was asked to look. Use it with `vi.mock('react-leaflet', () => import('./testing/...'))`.
 */

import L from 'leaflet';
import {
  createContext,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';

export type CameraCall =
  | { kind: 'fit'; bounds: L.LatLngBounds; animate: boolean | undefined }
  | { kind: 'view'; center: L.LatLng; zoom: number }
  | { kind: 'reveal'; at: L.LatLng }
  | { kind: 'resize' };

type MapHandlers = Partial<Record<'click' | 'dragstart' | 'zoomend', () => void>>;

export class FakeLeafletMap {
  readonly calls: CameraCall[] = [];
  handlers: MapHandlers = {};
  readonly attributionControl = { setPrefix: () => {} };
  private readonly size = L.point(800, 600);
  private readonly container = document.createElement('div');
  center: L.LatLng;
  zoom: number;

  constructor(center: L.LatLng, zoom: number) {
    this.center = center;
    this.zoom = zoom;
  }

  getSize() {
    return this.size;
  }
  getZoom() {
    return this.zoom;
  }
  getContainer() {
    return this.container;
  }
  project(at: L.LatLng, zoom: number) {
    return L.CRS.EPSG3857.latLngToPoint(at, zoom);
  }
  unproject(point: L.Point, zoom: number) {
    return L.CRS.EPSG3857.pointToLatLng(point, zoom);
  }
  latLngToContainerPoint(at: L.LatLng) {
    return this.project(at, this.zoom)
      .subtract(this.project(this.center, this.zoom))
      .add(this.size.divideBy(2));
  }
  fitBounds(bounds: L.LatLngBounds, options?: { animate?: boolean }) {
    this.calls.push({ kind: 'fit', bounds, animate: options?.animate });
    this.center = bounds.getCenter();
    this.zoom = 14;
  }
  setView(center: L.LatLng, zoom: number) {
    this.calls.push({ kind: 'view', center, zoom });
    this.center = center;
    this.zoom = zoom;
  }
  panInside(at: L.LatLng) {
    this.calls.push({ kind: 'reveal', at });
  }
  invalidateSize() {
    this.calls.push({ kind: 'resize' });
  }
}

/** Set `broken` to make the next map fail as it is made. */
export const leaflet: { maps: FakeLeafletMap[]; broken: boolean } = { maps: [], broken: false };

export function theMap(): FakeLeafletMap {
  const map = leaflet.maps.at(-1);
  if (!map) throw new Error('no map');
  return map;
}

const MapContext = createContext<FakeLeafletMap | null>(null);

export function useMap(): FakeLeafletMap {
  const map = useContext(MapContext);
  if (!map) throw new Error('outside a map');
  return map;
}

export function useMapEvents(handlers: MapHandlers): FakeLeafletMap {
  const map = useMap();
  useEffect(() => {
    Object.assign(map, { handlers });
  });
  return map;
}

export function MapContainer({
  center,
  zoom,
  children,
  scrollWheelZoom,
  dragging,
}: {
  center: L.LatLng;
  zoom: number;
  children: ReactNode;
  scrollWheelZoom: boolean;
  dragging: boolean;
}) {
  const [map] = useState(() => new FakeLeafletMap(center, zoom));
  if (leaflet.broken) throw new Error('This device cannot draw a map');
  useEffect(() => {
    leaflet.maps.push(map);
    return () => void leaflet.maps.splice(leaflet.maps.indexOf(map), 1);
  }, [map]);
  return (
    <MapContext value={map}>
      <div data-testid="leaflet-map" data-wheel={scrollWheelZoom} data-dragging={dragging}>
        {children}
      </div>
    </MapContext>
  );
}

export function TileLayer({ url, attribution }: { url: string; attribution: string }) {
  return <div data-testid="tiles" data-url={url} data-attribution={attribution} />;
}

export function ZoomControl() {
  return null;
}

export function Marker({
  ref,
  position,
  icon,
  zIndexOffset,
  keyboard,
  eventHandlers,
}: {
  ref?: Ref<{ getElement: () => HTMLElement | null }>;
  position: L.LatLng;
  icon: L.DivIcon;
  zIndexOffset: number;
  keyboard: boolean;
  eventHandlers: {
    click: () => void;
    keydown: (event: { originalEvent: KeyboardEvent }) => void;
    mouseover: () => void;
    mouseout: () => void;
  };
}) {
  const element = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({ getElement: () => element.current }), []);
  const { html } = icon.options;
  useLayoutEffect(() => {
    if (html instanceof HTMLElement) element.current?.replaceChildren(html);
  }, [html]);
  return (
    <div
      ref={element}
      role={keyboard ? 'button' : undefined}
      tabIndex={keyboard ? 0 : undefined}
      data-testid="marker"
      data-lat={position.lat}
      data-z={zIndexOffset}
      onClick={() => eventHandlers.click()}
      onKeyDown={(event) => eventHandlers.keydown({ originalEvent: event.nativeEvent })}
      onMouseOver={() => eventHandlers.mouseover()}
      onMouseOut={() => eventHandlers.mouseout()}
      onFocus={() => {}}
    />
  );
}

export function Polyline({
  ref,
  positions,
  pathOptions,
}: {
  ref?: Ref<{ bringToFront: () => void }>;
  positions: L.LatLng[];
  pathOptions: { color: string; weight: number; opacity: number; dashArray: string };
}) {
  useImperativeHandle(ref, () => ({ bringToFront: () => {} }), []);
  return (
    <div
      data-testid="line"
      data-points={positions.length}
      data-dash={pathOptions.dashArray}
      data-opacity={pathOptions.opacity}
      data-weight={pathOptions.weight}
    />
  );
}

export function Circle({ className, radius }: { className: string; radius: number }) {
  return <div data-testid={className} data-radius={radius} />;
}

export function CircleMarker({ className }: { className: string }) {
  return <div data-testid={className} />;
}
