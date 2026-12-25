import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

export interface ResizeHandleProps {
  label: string;
  /** Id of the region being sized. */
  controls: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** The value to remember (end of a drag, or a key press). */
  onCommit: (value: number) => void;
  onReset: () => void;
}

/** A vertical splitter: drag it, or focus it and use the arrow keys (Shift for bigger steps). */
export function ResizeHandle({
  label,
  controls,
  value,
  min,
  max,
  onChange,
  onCommit,
  onReset,
}: ResizeHandleProps) {
  const drag = useRef<{ x: number; width: number; latest: number } | null>(null);
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 64 : 16;
    let next: number;
    if (event.key === 'ArrowLeft') next = value - step;
    else if (event.key === 'ArrowRight') next = value + step;
    else if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    else if (event.key === 'Enter') {
      event.preventDefault();
      onReset();
      return;
    } else return;
    event.preventDefault();
    next = clamp(next);
    onChange(next);
    onCommit(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault(); // no text selection while dragging
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width: value, latest: value };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag.current) return;
    drag.current.latest = clamp(drag.current.width + event.clientX - drag.current.x);
    onChange(drag.current.latest);
  };
  const onPointerEnd = () => {
    if (drag.current) onCommit(drag.current.latest);
    drag.current = null;
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={`${value} pixels`}
      tabIndex={0}
      data-print="hide"
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onDoubleClick={onReset}
      className="group relative z-(--z-raised) w-px shrink-0 cursor-col-resize touch-none bg-border outline-hidden after:absolute after:inset-y-0 after:-inset-x-2"
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 -inset-x-px bg-transparent transition-colors group-hover:bg-primary/50 group-focus-visible:bg-ring"
      />
      <span
        aria-hidden="true"
        className="absolute top-1/2 left-1/2 h-10 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-border-strong bg-surface-raised transition-colors group-hover:border-primary group-focus-visible:border-ring group-focus-visible:bg-ring"
      />
    </div>
  );
}
