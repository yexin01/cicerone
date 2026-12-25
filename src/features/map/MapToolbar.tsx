/** The map's own controls. On a narrow map they are icons with names; otherwise they say what they do. */

import { Bookmark, CalendarDays, List, LocateFixed, Maximize } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton, cn } from '../../components/ui/index.ts';

export interface MapToolbarProps {
  compact: boolean;
  onFitTrip: (() => void) | null;
  /** The day "fit day" would show; `null` when no day is in view. */
  fitDay: { dayNumber: number; fit: () => void } | null;
  list: { open: boolean; toggle: () => void };
  saved: { count: number; shown: boolean; toggle: () => void } | null;
  location: { shown: boolean; busy: boolean; toggle: () => void } | null;
}

interface Control {
  /** Accessible name. */
  label: string;
  /** Visible text where there is room. */
  text: string;
  icon: ReactNode;
  onClick: () => void;
  /** A toggle. Controls whose name already says which way they go only look `active`. */
  pressed?: boolean;
  active?: boolean;
  busy?: boolean;
}

export function MapToolbar({ compact, onFitTrip, fitDay, list, saved, location }: MapToolbarProps) {
  const controls: Array<Control | null> = [
    onFitTrip ? { label: 'Fit trip', text: 'Fit trip', icon: <Maximize />, onClick: onFitTrip } : null,
    fitDay
      ? {
          label: `Fit day ${fitDay.dayNumber}`,
          text: `Fit day ${fitDay.dayNumber}`,
          icon: <CalendarDays />,
          onClick: fitDay.fit,
        }
      : null,
    { label: 'List of places', text: 'List', icon: <List />, onClick: list.toggle, pressed: list.open },
    saved
      ? {
          label: `Saved places (${saved.count})`,
          text: `Saved places (${saved.count})`,
          icon: <Bookmark />,
          onClick: saved.toggle,
          pressed: saved.shown,
        }
      : null,
    location
      ? {
          label: location.shown ? 'Hide my location' : 'Show my location',
          text: 'My location',
          icon: <LocateFixed />,
          onClick: location.toggle,
          active: location.shown,
          busy: location.busy,
        }
      : null,
  ];
  const appearance = (control: Control) =>
    cn(
      'touch-target pointer-events-auto bg-surface shadow-sm',
      (control.pressed || control.active) && 'border-primary bg-primary-subtle',
    );

  return (
    <div role="group" aria-label="Map controls" className="flex flex-wrap items-start gap-2">
      {controls.map((control) => {
        if (!control) return null;
        return compact ? (
          <IconButton
            key={control.text}
            label={control.label}
            variant="outline"
            tooltipSide="bottom"
            aria-pressed={control.pressed}
            loading={control.busy ?? false}
            className={appearance(control)}
            onClick={control.onClick}
          >
            {control.icon}
          </IconButton>
        ) : (
          <Button
            key={control.text}
            variant="outline"
            size="sm"
            aria-label={control.label === control.text ? undefined : control.label}
            aria-pressed={control.pressed}
            loading={control.busy ?? false}
            leadingIcon={control.icon}
            className={appearance(control)}
            onClick={control.onClick}
          >
            {control.text}
          </Button>
        );
      })}
    </div>
  );
}
