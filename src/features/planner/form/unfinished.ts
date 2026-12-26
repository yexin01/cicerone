/**
 * "9:--" is on screen but is not a time, and would be left out without a word: the browser itself says
 * what is missing. True when it had to.
 */
export function stopAtUnfinished(form: HTMLElement | null): boolean {
  const unfinished = [...(form?.querySelectorAll('input') ?? [])].find((input) => input.validity.badInput);
  unfinished?.reportValidity();
  return unfinished !== undefined;
}
