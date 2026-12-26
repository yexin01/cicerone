import { useEffect } from 'react';
import { keepScreenOn, usePlanningNow } from './planning.ts';

/** While a trip is being planned: ask before the page is left, and keep a phone from locking. */
export function PlanningGuard() {
  const planning = usePlanningNow();
  useEffect(() => {
    if (!planning) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    const letGo = keepScreenOn();
    return () => {
      window.removeEventListener('beforeunload', ask);
      letGo();
    };
  }, [planning]);
  return null;
}
