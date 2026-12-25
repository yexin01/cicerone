/** `false` when the browser does not allow copying (no permission, or a page served over http). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const canShareNatively = (): boolean => typeof navigator.share === 'function';

/** Opens the system share sheet. `false` only when it could not be opened at all. */
export async function shareNatively(data: { title: string; url: string }): Promise<boolean> {
  try {
    await navigator.share(data);
    return true;
  } catch (error) {
    // Closing the sheet is a choice, not a failure.
    return error instanceof DOMException && error.name === 'AbortError';
  }
}
