/** Loads Google's component only when a Google place is actually shown. */

import { Component, Suspense, lazy, type ReactNode } from 'react';
import { Callout, ExternalLink, Skeleton } from '../../components/ui/index.ts';
import { googleMapsPlaceUrl } from '../../../shared/links.ts';
import type { GooglePlaceElementProps } from './GooglePlaceElement.tsx';

const GooglePlaceElement = lazy(() => import('./GooglePlaceElement.tsx'));

/** A failed download of the component must not take the panel or the list with it. */
class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function GooglePlace(props: GooglePlaceElementProps) {
  return (
    <Boundary
      fallback={
        <Callout tone="warning" title="Google's place details did not load">
          <ExternalLink
            href={googleMapsPlaceUrl({ name: props.label, placeId: props.placeId })}
            showHost={false}
          >
            See this place on Google Maps
          </ExternalLink>
        </Callout>
      }
    >
      <Suspense fallback={<Skeleton lines={props.variant === 'full' ? 4 : 2} />}>
        <GooglePlaceElement {...props} />
      </Suspense>
    </Boundary>
  );
}
