import { useEffect, useState, type ComponentType } from 'react';

export interface OnDemandViews<P> {
  /** Shown during the download. Default: nothing. */
  Loading?: ComponentType<P>;
  /** Shown when the download failed, offline or after a new version was deployed. */
  Unavailable: ComponentType<P>;
}

/**
 * A part of a screen whose code is downloaded when it is first shown. `React.lazy` remembers a
 * failed download for as long as the page is open; here the part asks again the next time it is shown.
 */
export function onDemand<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { Loading, Unavailable }: OnDemandViews<P>,
): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  return function OnDemand(props: P) {
    const [Part, setPart] = useState<ComponentType<P> | null>(() => loaded);
    useEffect(() => {
      if (loaded) return undefined;
      let shown = true;
      load().then(
        (part) => {
          loaded = part;
          if (shown) setPart(() => part);
        },
        () => {
          if (shown) setPart(() => Unavailable);
        },
      );
      return () => {
        shown = false;
      };
    }, []);
    const Shown = Part ?? Loading;
    return Shown ? <Shown {...props} /> : null;
  };
}
