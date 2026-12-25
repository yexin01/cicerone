/**
 * The visible part of a pin, drawn the same way on both maps. It is plain DOM because Leaflet takes
 * elements, not React nodes. Text is only ever set as `textContent`: titles and place names come
 * from providers, imports and language models.
 */

import type { PinKind } from './mapModel.ts';

export interface PinFace {
  kind: PinKind;
  /** Shown inside stop and transfer pins. */
  number?: number;
  /** Day colour, 1..8. */
  color?: number;
  hollow?: boolean;
  faint?: boolean;
  selected?: boolean;
  hovered?: boolean;
  /** A name shown under the pin. */
  label?: string;
}

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** Constant markup only: nothing from the trip goes through `innerHTML`. */
const ICONS = {
  stay: svg('<path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/>'),
  saved: svg('<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>'),
  preview: svg('<path d="M12 5v14"/><path d="M5 12h14"/>'),
};

function span(className: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

/**
 * The elements are made once and then changed in place: replacing the one under a pointer between
 * press and release would swallow the click.
 */
function parts(element: HTMLElement): { content: HTMLElement; label: HTMLElement } {
  const [shape, label] = element.children;
  if (shape?.firstElementChild instanceof HTMLElement && label instanceof HTMLElement) {
    return { content: shape.firstElementChild, label };
  }
  const made = {
    shape: span('trip-pin-shape'),
    content: span('trip-pin-content'),
    label: span('trip-pin-label'),
  };
  made.shape.append(made.content);
  // The space keeps "2" and a name apart where a pin's text is read as one string.
  element.replaceChildren(made.shape, ' ', made.label);
  return made;
}

export function paintPin(element: HTMLElement, face: PinFace): void {
  const flags = [
    face.hollow && 'is-hollow',
    face.faint && 'is-faint',
    face.selected && 'is-selected',
    face.hovered && 'is-hovered',
  ].filter(Boolean);
  element.className = ['trip-pin-face', `trip-pin--${face.kind}`, ...flags].join(' ');
  element.style.setProperty('--pin-color', face.color ? `var(--day-${face.color})` : '');
  const { content, label } = parts(element);
  if (face.kind === 'stop' || face.kind === 'transfer') {
    const text = face.faint || face.number === undefined ? '' : String(face.number);
    if (content.textContent !== text) content.textContent = text;
    delete content.dataset.icon;
  } else if (content.dataset.icon !== face.kind) {
    content.dataset.icon = face.kind;
    content.innerHTML = ICONS[face.kind];
  }
  label.textContent = face.label ?? '';
  label.hidden = !face.label;
}
