/**
 * Google's own component for a place (Places UI Kit). Where the billing terms require it, this is
 * the only way Google's details reach the screen: we hand it a place id and it draws everything,
 * including its attribution. Nothing about the place passes through our markup.
 */

import { APIProvider, useApiLoadingStatus, useMapsLibrary } from '@vis.gl/react-google-maps';
import { createElement, useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Callout, ExternalLink, Skeleton, cn } from '../../components/ui/index.ts';
import { googleMapsPlaceUrl } from '../../../shared/links.ts';

export interface GooglePlaceElementProps {
  apiKey: string;
  placeId: string;
  /** Our own name for the stop, for the link offered when Google's component cannot load. */
  label: string;
  /** The small card for lists, or everything Google shows about a place. */
  variant: 'compact' | 'full';
}

/** How long to wait for Google before offering the link instead. */
const PATIENCE_MS = 15_000;

/** The component's theming hooks, pointed at our tokens so it follows light and dark. */
const THEME = {
  width: '100%',
  '--gmp-mat-color-surface': 'var(--surface-raised)',
  '--gmp-mat-color-on-surface': 'var(--foreground)',
  '--gmp-mat-color-on-surface-variant': 'var(--muted-foreground)',
  '--gmp-mat-color-primary': 'var(--primary)',
  '--gmp-mat-color-outline-decorative': 'var(--border)',
  '--gmp-mat-font-family': 'inherit',
} as CSSProperties;

// one constant of each: a new array or function would make the loader run its effect again
const LIBRARIES: string[] = [];
const ignore = () => {};

export default function GooglePlaceElement({ apiKey, ...props }: GooglePlaceElementProps) {
  return (
    // a failed load is shown below, not logged by the library
    <APIProvider apiKey={apiKey} libraries={LIBRARIES} onError={ignore}>
      <Element key={props.placeId} {...props} />
    </APIProvider>
  );
}

function Element({ placeId, label, variant }: Omit<GooglePlaceElementProps, 'apiKey'>) {
  const places = useMapsLibrary('places');
  const status = useApiLoadingStatus();
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  useEffect(() => {
    if (state !== 'loading') return;
    const timer = setTimeout(() => setState('failed'), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const listen = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const loaded = () => setState('shown');
    const failed = () => setState('failed');
    node.addEventListener('gmp-load', loaded);
    node.addEventListener('gmp-error', failed);
    return () => {
      node.removeEventListener('gmp-load', loaded);
      node.removeEventListener('gmp-error', failed);
    };
  }, []);

  if (state === 'failed' || status === 'FAILED' || status === 'AUTH_FAILURE') {
    return (
      <Callout tone="warning" title="Google's place details did not load">
        <ExternalLink href={googleMapsPlaceUrl({ name: label, placeId })} showHost={false}>
          See this place on Google Maps
        </ExternalLink>
      </Callout>
    );
  }
  return (
    <div className="min-w-0">
      {state === 'loading' ? (
        <div role="status" className={cn('flex flex-col gap-2', variant === 'full' && 'mb-3')}>
          <span className="sr-only">Loading details from Google</span>
          {variant === 'full' ? <Skeleton className="h-40 w-full" /> : null}
          <Skeleton lines={variant === 'full' ? 4 : 2} />
        </div>
      ) : null}
      {places
        ? createElement(
            variant === 'full' ? 'gmp-place-details' : 'gmp-place-details-compact',
            { ref: listen, style: THEME },
            createElement('gmp-place-details-place-request', { place: placeId }),
            createElement('gmp-place-all-content'),
          )
        : null}
    </div>
  );
}
