/**
 * The Google Maps implementation, kept thin: everything about what is shown and where the camera
 * goes is decided by the shared view.
 */

import './map.css';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  Circle,
  Map,
  Polyline,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { CanvasProps, LineSpec, MarkerSpec } from './canvas.ts';
import { watchGoogleAuth } from './googleAuth.ts';
import { googleCamera } from './googleCamera.ts';
import { paintPin } from './pinFace.ts';

/** `load`: the script did not arrive. `auth`: Google refused the key. */
export type GoogleFailure = 'load' | 'auth' | 'timeout';

/** A script that arrives but never starts gives no error of its own. */
export const GOOGLE_LOAD_TIMEOUT_MS = 20_000;

/** Advanced markers need a map id; this one is Google's for development. */
const FALLBACK_MAP_ID = 'DEMO_MAP_ID';

function LoadWatch({ onFailure }: { onFailure: (reason: GoogleFailure) => void }) {
  const status = useApiLoadingStatus();
  const fail = useEffectEvent(onFailure);
  // A status of "failed" may be left over from an earlier attempt that is now being repeated.
  const tried = useRef(false);

  useEffect(() => watchGoogleAuth(() => fail('auth')), []);

  useEffect(() => {
    if (status === APILoadingStatus.LOADING) tried.current = true;
    if (status === APILoadingStatus.FAILED && tried.current) fail('load');
    if (status === APILoadingStatus.AUTH_FAILURE) fail('auth');
    if (status === APILoadingStatus.LOADED) return;
    const timer = window.setTimeout(() => fail('timeout'), GOOGLE_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  return null;
}

function Bridge({ onCamera, onZoom }: Pick<CanvasProps, 'onCamera' | 'onZoom'>) {
  const map = useMap();
  const attach = useEffectEvent((instance: google.maps.Map) => {
    onCamera(googleCamera(instance));
    onZoom(instance.getZoom() ?? 13);
  });
  const detach = useEffectEvent(() => onCamera(null));
  useEffect(() => {
    if (!map) return;
    attach(map);
    return () => detach();
  }, [map]);
  return null;
}

/** Puts an element made outside React into the marker. */
function Mount({ element }: { element: HTMLElement }) {
  const host = useCallback((node: HTMLDivElement | null) => node?.replaceChildren(element), [element]);
  return <div ref={host} />;
}

function PinMarker({
  spec,
  byKeyboard,
  onActivate,
  onHover,
}: {
  spec: MarkerSpec;
  byKeyboard: RefObject<boolean>;
  onActivate: CanvasProps['onPinActivate'];
  onHover: CanvasProps['onPinHover'];
}) {
  const [face] = useState(() => document.createElement('span'));
  useLayoutEffect(() => paintPin(face, spec.face), [face, spec.face]);
  // What the shared view looks for when focus returns to a pin.
  useLayoutEffect(() => face.setAttribute('data-pin-key', spec.key), [face, spec.key]);
  return (
    <AdvancedMarker
      position={spec.at}
      title={spec.name}
      zIndex={spec.zIndex}
      anchorLeft={`calc(-50% + ${spec.offset?.dx ?? 0}px)`}
      anchorTop={`calc(-50% + ${spec.offset?.dy ?? 0}px)`}
      className="trip-pin"
      onClick={() => onActivate(spec.key, byKeyboard.current ? 'keyboard' : 'pointer')}
      onMouseEnter={() => onHover(spec.key)}
      onMouseLeave={() => onHover(null)}
    >
      <Mount element={face} />
    </AdvancedMarker>
  );
}

/** Dashes are symbols repeated along an invisible line. */
function strokeOf({ color, weight, opacity, dash, order }: LineSpec['style']) {
  if (!dash) {
    return {
      strokeColor: color,
      strokeOpacity: opacity,
      strokeWeight: weight,
      icons: [],
      zIndex: order,
    };
  }
  const [length, gap] = dash;
  return {
    strokeOpacity: 0,
    zIndex: order,
    icons: [
      {
        icon: {
          path: 'M 0,-0.5 0,0.5',
          strokeColor: color,
          strokeOpacity: opacity,
          strokeWeight: weight,
          scale: length,
        },
        offset: '0',
        repeat: `${length + gap}px`,
      },
    ],
  };
}

export function GoogleCanvas({
  browserKey,
  mapId,
  onFailure,
  initial,
  markers,
  lines,
  here,
  theme,
  embedded,
  layerKey,
  onCamera,
  onZoom,
  onUserMove,
  onBackgroundClick,
  onPinActivate,
  onPinHover,
}: CanvasProps & {
  browserKey: string;
  mapId: string | undefined;
  onFailure: (reason: GoogleFailure) => void;
}) {
  const [start] = useState(() => initial);
  // Stable: the loader starts over whenever this changes.
  const onError = useCallback(() => onFailure('load'), [onFailure]);
  // A marker's click event does not say how it was made; the keys pressed before it do.
  const byKeyboard = useRef(false);

  return (
    <div
      className="h-full w-full"
      onKeyDownCapture={(event) => {
        byKeyboard.current = event.key === 'Enter' || event.key === ' ';
      }}
      onPointerDownCapture={() => {
        byKeyboard.current = false;
      }}
    >
      <APIProvider apiKey={browserKey} onError={onError}>
        <LoadWatch onFailure={onFailure} />
        <Map
          // The colour scheme is fixed when a map is made.
          key={theme}
          mapId={mapId ?? FALLBACK_MAP_ID}
          colorScheme={theme === 'dark' ? 'DARK' : 'LIGHT'}
          defaultCenter={start.center}
          defaultZoom={start.zoom}
          gestureHandling={embedded ? 'cooperative' : 'greedy'}
          clickableIcons={false}
          mapTypeControl={false}
          streetViewControl={false}
          fullscreenControl={false}
          cameraControl={false}
          zoomControl
          className="h-full w-full"
          onDragstart={onUserMove}
          onClick={onBackgroundClick}
          onZoomChanged={(event) => onZoom(event.detail.zoom)}
        >
          <Bridge onCamera={onCamera} onZoom={onZoom} />
          {lines.map((spec) => (
            <Polyline key={spec.key} path={spec.path} clickable={false} {...strokeOf(spec.style)} />
          ))}
          {here?.accuracyMeters ? (
            <Circle
              center={here.at}
              radius={here.accuracyMeters}
              clickable={false}
              strokeColor="#2f55e8"
              strokeOpacity={0.4}
              strokeWeight={1}
              fillColor="#2f55e8"
              fillOpacity={0.12}
            />
          ) : null}
          {here ? (
            <AdvancedMarker position={here.at} title="Your location" anchorLeft="-50%" anchorTop="-50%">
              <div className="trip-here-marker" />
            </AdvancedMarker>
          ) : null}
          {/* Recreated together so that the tab order stays the plan's order. */}
          <Fragment key={layerKey}>
            {markers.map((spec) => (
              <PinMarker
                key={spec.key}
                spec={spec}
                byKeyboard={byKeyboard}
                onActivate={onPinActivate}
                onHover={onPinHover}
              />
            ))}
          </Fragment>
        </Map>
      </APIProvider>
    </div>
  );
}
