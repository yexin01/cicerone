/** After one tooltip closes, the next opens at once for this long (scanning a toolbar). */
const WARM_FOR = 400;
let lastClosedAt = 0;

/** The single pending open or close of one tooltip. */
export function createTooltipTimer() {
  let pending: number | undefined;
  const cancel = () => window.clearTimeout(pending);
  return {
    cancel,
    schedule(run: () => void, delay: number) {
      cancel();
      pending = window.setTimeout(run, delay);
    },
    openDelay: (delay: number) => (Date.now() - lastClosedAt < WARM_FOR ? 0 : delay),
    closed() {
      lastClosedAt = Date.now();
    },
  };
}
