/** Hands the browser a file made here. */

export interface FileContent {
  name: string;
  /** MIME type. */
  type: string;
  content: string;
}

/** Some browsers read the blob after the click has returned, so the address outlives it a little. */
export const REVOKE_AFTER_MS = 30_000;

export function downloadFile({ name, type, content }: FileContent): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
