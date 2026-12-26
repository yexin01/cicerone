const KEY = 'cicerone:reloaded';
const NOT_AGAIN_FOR_MS = 60_000;

/** True once a minute at most, so that a page that cannot be had never makes the tab reload in circles. */
function mayReload(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY)) < NOT_AGAIN_FOR_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
    return true;
  } catch {
    return false; // no storage, no way to know
  }
}

/**
 * A plan being made and an import nobody has reviewed end with the page. Whatever holds such work makes
 * the browser ask before the page is left; this puts the same question to it without the browser.
 */
const nothingToLose = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

/**
 * For a page whose code did not arrive. After a deployment an open tab asks for files that are gone,
 * and the address it is going to is served by the new build, so the tab is reloaded there. Not
 * without a connection, nor when work would be lost. The error screen, with a button to reload, is
 * what is left then.
 */
export function reloadForPage(error: unknown): Promise<never> {
  if (!navigator.onLine || !nothingToLose() || !mayReload()) return Promise.reject(error as Error);
  window.location.reload();
  return new Promise(() => {}); // the page is on its way out
}
