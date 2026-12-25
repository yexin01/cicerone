/** Remembers which route was last arrived at and whether its heading still needs focus. */
export interface ArrivalTracker {
  /** Records the path; true when this is a navigation (not the first page load). */
  visit: (path: string) => boolean;
  pending: () => boolean;
  done: () => void;
}

export function createArrivalTracker(): ArrivalTracker {
  let last: string | null = null;
  let waiting = false;
  return {
    visit(path) {
      if (path === last) return false;
      // the first page load keeps the browser's own focus and scroll
      waiting = last !== null;
      last = path;
      return waiting;
    },
    pending: () => waiting,
    done: () => {
      waiting = false;
    },
  };
}
