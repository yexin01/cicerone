export interface Hotkey {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/** Parses "mod+shift+z". `mod` is Command on Apple devices and Control elsewhere. */
export function parseHotkey(combo: string): Hotkey {
  const parts = combo.toLowerCase().split('+');
  // "mod++" style: an empty last part means the key itself is "+".
  const key = parts.pop() || '+';
  return {
    key: key === 'esc' ? 'escape' : key === 'space' ? ' ' : key,
    mod: parts.includes('mod'),
    ctrl: parts.includes('ctrl'),
    meta: parts.includes('meta'),
    alt: parts.includes('alt'),
    shift: parts.includes('shift'),
  };
}

export function matchesHotkey(event: KeyboardEvent, hotkey: Hotkey, apple: boolean): boolean {
  if (event.key.toLowerCase() !== hotkey.key) return false;
  const ctrl = hotkey.ctrl || (hotkey.mod && !apple);
  const meta = hotkey.meta || (hotkey.mod && apple);
  if (event.ctrlKey !== ctrl || event.metaKey !== meta || event.altKey !== hotkey.alt) return false;
  // Punctuation such as "?" already implies whatever shift state the keyboard needs for it.
  const printableSymbol = hotkey.key.length === 1 && !/[a-z0-9 ]/.test(hotkey.key);
  return printableSymbol || event.shiftKey === hotkey.shift;
}
