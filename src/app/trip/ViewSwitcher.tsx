import { Map as MapIcon, NotebookText } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cn } from '../../components/ui/cn.ts';
import type { WorkspaceMode } from './workspaceContext.ts';

export interface SwitcherPanel {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: number | string | boolean | undefined;
}

export interface ViewSwitcherProps {
  ref?: Ref<HTMLElement>;
  mode: WorkspaceMode;
  panels: readonly SwitcherPanel[];
  activePanel: string | null;
  baseView: 'plan' | 'map';
  mapHidden: boolean;
  /** Ids of the regions, for `aria-controls`. */
  regions: { plan: string; map: string; panel: string };
  onSelectPanel: (id: string) => void;
  onSelectView: (view: 'plan' | 'map') => void;
  onToggleMap: () => void;
}

type BadgeValue = number | string | boolean | undefined;

function hasBadge(value: BadgeValue): value is number | string | true {
  return value !== undefined && value !== false && value !== 0 && value !== '';
}

/** The visual mark on the icon. Its meaning is spoken after the label, by `badgeText`. */
function Badge({ value }: { value: BadgeValue }) {
  if (!hasBadge(value)) return null;
  if (value === true) {
    return (
      <span
        aria-hidden="true"
        className="absolute -top-0.5 -right-1 size-2.5 rounded-full border-2 border-surface bg-accent"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="tabular absolute -top-2 left-3.5 min-w-4.5 rounded-full border-2 border-surface bg-accent px-1 text-center text-[0.625rem] leading-3.5 font-bold text-accent-foreground"
    >
      {value}
    </span>
  );
}

function badgeText(value: BadgeValue): string {
  if (!hasBadge(value)) return '';
  return value === true ? ', new' : `, ${value}`;
}

/**
 * The workspace's own navigation: a bottom bar on phones (one view at a time), a slim rail on the
 * right of larger screens (map visibility and side panels).
 */
export function ViewSwitcher({
  ref,
  mode,
  panels,
  activePanel,
  baseView,
  mapHidden,
  regions,
  onSelectPanel,
  onSelectView,
  onToggleMap,
}: ViewSwitcherProps) {
  const phone = mode === 'phone';
  const item = (options: {
    view: string;
    label: string;
    icon: ReactNode;
    pressed: boolean;
    controls: string;
    badge?: BadgeValue;
    onClick: () => void;
  }) => (
    <button
      key={options.view}
      type="button"
      data-view={options.view}
      aria-pressed={options.pressed}
      aria-controls={options.controls}
      onClick={options.onClick}
      className={cn(
        'group flex min-w-0 flex-col items-center justify-center gap-1 font-semibold -outline-offset-2 transition-colors',
        // eight tabs across 320 px leave 40 px each: smaller and tighter there, so no label is cut off
        phone
          ? 'h-16 flex-1 text-[0.6875rem] max-[22.5rem]:text-[0.625rem] max-[22.5rem]:tracking-tighter'
          : 'min-h-14 w-14 rounded-lg text-[0.625rem]',
        options.pressed ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <span
        className={cn(
          'flex h-7 w-12 max-w-full items-center justify-center rounded-full transition-colors [&_svg]:size-5',
          options.pressed ? 'bg-primary-subtle' : 'group-hover:bg-muted',
        )}
      >
        <span className="relative flex">
          <span aria-hidden="true" className="flex">
            {options.icon}
          </span>
          <Badge value={options.badge} />
        </span>
      </span>
      <span className="max-w-full truncate px-0.5 max-[22.5rem]:px-0">{options.label}</span>
      {hasBadge(options.badge) ? <span className="sr-only">{badgeText(options.badge)}</span> : null}
    </button>
  );

  return (
    <nav
      ref={ref}
      aria-label="Trip views"
      // lifts toasts above the bar on phones (index.css)
      data-tabbar={phone ? '' : undefined}
      data-print="hide"
      className={cn(
        'z-(--z-panel) flex shrink-0 bg-surface',
        phone
          ? 'border-t border-border pb-safe'
          : 'w-16 flex-col items-center gap-1 overflow-y-auto border-l border-border py-2',
      )}
    >
      {phone ? (
        <>
          {item({
            view: 'plan',
            label: 'Plan',
            icon: <NotebookText />,
            pressed: !activePanel && baseView === 'plan',
            controls: regions.plan,
            onClick: () => onSelectView('plan'),
          })}
          {item({
            view: 'map',
            label: 'Map',
            icon: <MapIcon />,
            pressed: !activePanel && baseView === 'map',
            controls: regions.map,
            onClick: () => onSelectView('map'),
          })}
        </>
      ) : (
        <>
          {item({
            view: 'map',
            label: 'Map',
            icon: <MapIcon />,
            pressed: !mapHidden,
            controls: regions.map,
            onClick: onToggleMap,
          })}
          {panels.length > 0 ? <span aria-hidden="true" className="my-1 h-px w-8 bg-border" /> : null}
        </>
      )}
      {panels.map((panel) =>
        item({
          view: panel.id,
          label: panel.label,
          icon: panel.icon,
          badge: panel.badge,
          pressed: panel.id === activePanel,
          controls: regions.panel,
          onClick: () => onSelectPanel(panel.id),
        }),
      )}
    </nav>
  );
}
