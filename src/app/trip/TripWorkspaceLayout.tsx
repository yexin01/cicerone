import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { cn } from '../../components/ui/cn.ts';
import { useIsMobile } from '../../components/ui/hooks/useIsMobile.ts';
import { useMediaQuery } from '../../components/ui/hooks/useMediaQuery.ts';
import { useResizeObserver } from '../../components/ui/hooks/useResizeObserver.ts';
import { IconButton } from '../../components/ui/IconButton.tsx';
import { pushLayer } from '../../components/ui/overlay/layers.ts';
import { useWorkspaceShell } from '../shell/shellContext.ts';
import {
  DEFAULT_ITINERARY_WIDTH,
  MAX_ITINERARY_WIDTH,
  MIN_ITINERARY_WIDTH,
  readLayout,
  writeLayout,
} from './layoutPreferences.ts';
import { ResizeHandle } from './ResizeHandle.tsx';
import { ViewSwitcher } from './ViewSwitcher.tsx';
import { WorkspaceContext, type TripWorkspaceApi, type WorkspaceMode } from './workspaceContext.ts';

export interface WorkspacePanel {
  /** Stable id such as "chat". "plan" and "map" are reserved. */
  id: string;
  label: string;
  icon: ReactNode;
  /**
   * Mounted when first opened and kept afterwards. It gets a full-height flex column that scrolls;
   * to pin a footer (a chat input), make the root `flex min-h-0 flex-1 flex-col` with its own
   * scrolling part.
   */
  content: ReactNode;
  /** A count, a short text, or `true` for a dot. */
  badge?: number | string | boolean;
}

export interface TripWorkspaceLayoutProps {
  /** Trip title (as the page's h1), dates and actions. */
  header: ReactNode;
  itinerary: ReactNode;
  /** Should fill its box (`h-full w-full`). Always mounted, never given zero size. */
  map: ReactNode;
  panels?: readonly WorkspacePanel[];
  /** Controlled open panel; `null` closes. Omit to let the layout manage (and remember) it. */
  activePanel?: string | null;
  defaultActivePanel?: string | null;
  onActivePanelChange?: (id: string | null) => void;
  /** Controlled map visibility (larger screens). Omit to let the layout manage and remember it. */
  mapHidden?: boolean;
  onMapHiddenChange?: (hidden: boolean) => void;
  /** Phones: which of plan and map shows while no panel is open. */
  mobileView?: 'plan' | 'map';
  defaultMobileView?: 'plan' | 'map';
  onMobileViewChange?: (view: 'plan' | 'map') => void;
  /** Where the back arrow on phones leads (the app header is hidden there). */
  backHref?: string;
  backLabel?: string;
}

const MIN_MAP_WIDTH = 280;
/** Hidden but still laid out, so a map keeps its size and a panel its scroll position. */
const parked = 'invisible pointer-events-none -z-10 opacity-0';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The trip screen. Desktop: itinerary | map | side panel, with a resizable divider. Tablet: two
 * columns, panels slide over the map. Phone: one view at a time with a bottom switcher. All three
 * share one DOM structure, so nothing remounts when a screen is rotated or a window resized.
 */
export function TripWorkspaceLayout({
  header,
  itinerary,
  map,
  panels = [],
  activePanel,
  defaultActivePanel,
  onActivePanelChange,
  mapHidden: controlledMapHidden,
  onMapHiddenChange,
  mobileView,
  defaultMobileView = 'plan',
  onMobileViewChange,
  backHref = '/trips',
  backLabel = 'Back to my trips',
}: TripWorkspaceLayoutProps) {
  useWorkspaceShell();
  const isPhone = useIsMobile();
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const mode: WorkspaceMode = isDesktop ? 'desktop' : isPhone ? 'phone' : 'tablet';
  const phone = mode === 'phone';

  const id = useId();
  const regions = { plan: `${id}-plan`, map: `${id}-map`, panel: `${id}-panel` };

  const [stored] = useState(readLayout);
  const [width, setWidth] = useState(stored.itineraryWidth);
  const [ownMapHidden, setOwnMapHidden] = useState(stored.mapHidden);
  const mapHidden = controlledMapHidden ?? ownMapHidden;
  // only a desktop has room to reopen last time's panel without covering the trip
  const [ownPanel, setOwnPanel] = useState(
    defaultActivePanel !== undefined ? defaultActivePanel : mode === 'desktop' ? stored.activePanel : null,
  );
  const [ownView, setOwnView] = useState(defaultMobileView);
  const baseView = mobileView ?? ownView;

  const requested = activePanel !== undefined ? activePanel : ownPanel;
  const current = panels.find((panel) => panel.id === requested) ?? null;
  const currentId = current?.id ?? null;

  // panels mount on first use and then stay, keeping drafts and scroll positions
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  if (currentId && !visited.has(currentId)) setVisited(new Set([...visited, currentId]));

  const [stageRef, stage] = useResizeObserver<HTMLDivElement>();
  const panelWidth = stage.width ? Math.round(clamp(stage.width * 0.3, 320, 400)) : 384;
  const room =
    mode === 'tablet'
      ? Math.min(stage.width * 0.6, stage.width - MIN_MAP_WIDTH)
      : stage.width - (current ? panelWidth : 0) - MIN_MAP_WIDTH;
  const maxWidth = stage.width
    ? Math.round(clamp(room, MIN_ITINERARY_WIDTH, MAX_ITINERARY_WIDTH))
    : MAX_ITINERARY_WIDTH;
  const shownWidth = Math.min(width, maxWidth);

  const navRef = useRef<HTMLElement>(null);
  const planRef = useRef<HTMLElement>(null);
  const mapRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // focus moves after the render that reveals its target
  const [focusRequest, setFocusRequest] = useState<{ target: string } | null>(null);
  useLayoutEffect(() => {
    if (!focusRequest) return;
    const { target } = focusRequest;
    const element =
      target === 'panel'
        ? panelRef.current
        : target === 'plan'
          ? planRef.current
          : target === 'map'
            ? mapRef.current
            : navRef.current?.querySelector<HTMLElement>(`[data-view="${CSS.escape(target)}"]`);
    element?.focus({ preventScroll: true });
  }, [focusRequest]);

  // A panel can also be opened or closed from outside (a card's "Ask about this" sets the
  // controlled prop). Focus goes along, so a keyboard user is never left behind a covered view.
  const workspaceRef = useRef<HTMLDivElement>(null);
  const shownPanel = useRef(currentId);
  useLayoutEffect(() => {
    const previous = shownPanel.current;
    if (previous === currentId) return;
    shownPanel.current = currentId;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || focused === document.body) return;
    const inPanel = panelRef.current?.contains(focused) === true;
    if (currentId) {
      const elsewhere = !inPanel && !navRef.current?.contains(focused) && !focused.matches('h1');
      if (elsewhere && workspaceRef.current?.contains(focused)) {
        panelRef.current?.focus({ preventScroll: true });
      }
    } else if (previous && inPanel) {
      navRef.current?.querySelector<HTMLElement>(`[data-view="${CSS.escape(previous)}"]`)?.focus();
    }
  }, [currentId]);

  const setPanel = (next: string | null) => {
    setOwnPanel(next);
    if (!phone && activePanel === undefined) writeLayout({ activePanel: next });
    if (next !== currentId) onActivePanelChange?.(next);
  };
  const setView = (view: 'plan' | 'map') => {
    setOwnView(view);
    if (view !== baseView) onMobileViewChange?.(view);
  };
  const setHidden = (hidden: boolean) => {
    setOwnMapHidden(hidden);
    if (controlledMapHidden === undefined) writeLayout({ mapHidden: hidden });
    if (hidden !== mapHidden) onMapHiddenChange?.(hidden);
  };

  const closePanel = () => {
    if (!currentId) return;
    // hand focus back to the button that opens the panel, if focus is about to disappear with it
    if (panelRef.current?.contains(document.activeElement)) setFocusRequest({ target: currentId });
    setPanel(null);
  };
  const openPanel = (next: string) => {
    if (!panels.some((panel) => panel.id === next)) return;
    setPanel(next);
    setFocusRequest({ target: 'panel' });
  };

  const api: TripWorkspaceApi = {
    mode,
    activePanel: currentId,
    openPanel,
    closePanel,
    showMap: () => {
      if (phone) {
        setPanel(null);
        setView('map');
        setFocusRequest({ target: 'map' });
      } else {
        setHidden(false);
        if (mode === 'tablet') closePanel();
      }
    },
    showPlan: () => {
      if (!phone) return;
      setPanel(null);
      setView('plan');
      setFocusRequest({ target: 'plan' });
    },
    mapVisible: phone ? !current && baseView === 'map' : !mapHidden,
  };

  // the tablet's panel floats over the content, so Escape puts it away
  const overlayOpen = mode === 'tablet' && currentId !== null;
  const escape = useRef(closePanel);
  useEffect(() => {
    escape.current = closePanel;
  });
  useLayoutEffect(() => {
    if (!overlayOpen) return;
    return pushLayer({
      elements: () => [panelRef.current, navRef.current],
      onEscape: () => escape.current(),
    });
  }, [overlayOpen]);

  const planHidden = phone && (current !== null || baseView !== 'plan');
  const mapParked = phone ? current !== null || baseView !== 'map' : mapHidden;
  const panelHidden = current === null;

  return (
    <WorkspaceContext value={api}>
      <div
        ref={workspaceRef}
        data-workspace={mode}
        data-print-flow=""
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-border bg-background px-2 py-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] sm:px-4">
          {phone ? (
            <Link
              href={backHref}
              aria-label={backLabel}
              data-print="hide"
              className="flex size-11 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
            >
              <ArrowLeft aria-hidden="true" className="size-5" />
            </Link>
          ) : null}
          <div className="min-w-0 flex-1">{header}</div>
        </div>

        <div data-print-flow="" className={cn('flex min-h-0 flex-1', phone ? 'flex-col' : 'flex-row')}>
          <div
            ref={stageRef}
            data-print-flow=""
            className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            <section
              ref={planRef}
              id={regions.plan}
              aria-label="Itinerary"
              tabIndex={-1}
              inert={planHidden}
              data-state={planHidden ? 'hidden' : 'visible'}
              data-print-flow=""
              style={phone || mapHidden ? undefined : { width: shownWidth }}
              className={cn(
                'overflow-y-auto overscroll-contain bg-background -outline-offset-2',
                phone ? 'absolute inset-0' : mapHidden ? 'relative min-w-0 flex-1' : 'relative shrink-0',
                planHidden && parked,
              )}
            >
              {/* without the map the column would stretch: keep lines and cards readable */}
              <div className={cn('flex min-h-full flex-col', !phone && mapHidden && 'mx-auto max-w-3xl')}>
                {itinerary}
              </div>
            </section>

            {!phone && !mapHidden ? (
              <ResizeHandle
                label="Resize itinerary"
                controls={regions.plan}
                value={shownWidth}
                min={MIN_ITINERARY_WIDTH}
                max={maxWidth}
                onChange={setWidth}
                onCommit={(value) => writeLayout({ itineraryWidth: value })}
                onReset={() => {
                  setWidth(DEFAULT_ITINERARY_WIDTH);
                  writeLayout({ itineraryWidth: DEFAULT_ITINERARY_WIDTH });
                }}
              />
            ) : null}

            <section
              ref={mapRef}
              id={regions.map}
              aria-label="Map"
              tabIndex={-1}
              inert={mapParked}
              data-state={mapParked ? 'hidden' : 'visible'}
              data-print="hide"
              className={cn(
                'isolate overflow-hidden bg-muted -outline-offset-2',
                phone
                  ? 'absolute inset-0'
                  : mapHidden
                    ? 'absolute inset-y-0 right-0 w-1/2'
                    : 'relative min-w-0 flex-1',
                mapParked && parked,
              )}
            >
              {map}
            </section>

            <aside
              ref={panelRef}
              id={regions.panel}
              aria-label={current?.label ?? 'Side panel'}
              tabIndex={-1}
              inert={panelHidden}
              data-state={panelHidden ? 'hidden' : 'visible'}
              data-print="hide"
              style={mode === 'desktop' ? { width: panelWidth } : undefined}
              className={cn(
                'flex min-h-0 flex-col bg-surface -outline-offset-2',
                phone && 'absolute inset-0',
                mode === 'tablet' &&
                  'absolute inset-y-0 right-0 z-(--z-panel) w-[min(24rem,100%)] border-l border-border shadow-lg',
                mode === 'tablet' && !panelHidden && 'animate-slide-in-right',
                mode === 'desktop' && 'shrink-0 border-l border-border',
                mode === 'desktop' && (panelHidden ? 'absolute inset-y-0 right-0' : 'relative'),
                panelHidden && parked,
              )}
            >
              <div
                className={cn(
                  'flex shrink-0 items-center justify-between gap-2 border-b border-border py-1.5 pr-2 pl-4',
                  phone && 'sr-only',
                )}
              >
                <h2 className="truncate text-subheading">{current?.label}</h2>
                {phone ? null : (
                  <IconButton label="Close panel" tooltipSide="left" onClick={closePanel}>
                    <X aria-hidden="true" />
                  </IconButton>
                )}
              </div>
              <div className="relative min-h-0 flex-1">
                {panels
                  .filter((panel) => visited.has(panel.id))
                  .map((panel) => {
                    const shown = panel.id === currentId;
                    return (
                      <div
                        key={panel.id}
                        data-panel={panel.id}
                        inert={!shown}
                        className={cn('absolute inset-0 flex flex-col overflow-y-auto', !shown && parked)}
                      >
                        {panel.content}
                      </div>
                    );
                  })}
              </div>
            </aside>
          </div>

          <ViewSwitcher
            ref={navRef}
            mode={mode}
            panels={panels}
            activePanel={currentId}
            baseView={baseView}
            mapHidden={mapHidden}
            regions={regions}
            onSelectPanel={(next) => {
              if (phone) setPanel(next);
              else if (next === currentId) setPanel(null);
              else openPanel(next);
            }}
            onSelectView={(view) => {
              setPanel(null);
              setView(view);
            }}
            onToggleMap={() => {
              // on a tablet the open panel covers the map, so asking for the map puts it away
              if (mode === 'tablet' && currentId && !mapHidden) closePanel();
              else setHidden(!mapHidden);
            }}
          />
        </div>
      </div>
    </WorkspaceContext>
  );
}
