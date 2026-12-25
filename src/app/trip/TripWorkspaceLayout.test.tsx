import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resizeElement, setViewport } from '../../components/ui/testing/environment.ts';
import { LAYOUT_STORAGE_KEY, readLayout } from './layoutPreferences.ts';
import { TripWorkspaceLayout, type TripWorkspaceLayoutProps } from './TripWorkspaceLayout.tsx';
import { useTripWorkspace } from './workspaceContext.ts';

const mapMounts = vi.fn();
const mapUnmounts = vi.fn();

function FakeMap() {
  useEffect(() => {
    mapMounts();
    return mapUnmounts;
  }, []);
  return <p>The map</p>;
}

function Stops() {
  const workspace = useTripWorkspace();
  return (
    <>
      <button onClick={() => workspace?.showMap()}>Show on map</button>
      <button onClick={() => workspace?.openPanel('chat')}>Ask about this</button>
      <p>Mode: {workspace?.mode}</p>
      <p>Map visible: {String(workspace?.mapVisible)}</p>
    </>
  );
}

const panels: NonNullable<TripWorkspaceLayoutProps['panels']> = [
  { id: 'chat', label: 'Chat', icon: <svg />, badge: 2, content: <input aria-label="Message" /> },
  { id: 'brief', label: 'Briefing', icon: <svg />, badge: true, content: <p>Briefing text</p> },
];

function Workspace(props: Partial<TripWorkspaceLayoutProps>) {
  return (
    <TripWorkspaceLayout
      header={<h1>Lisbon</h1>}
      itinerary={<Stops />}
      map={<FakeMap />}
      panels={panels}
      {...props}
    />
  );
}

const itinerary = () => screen.getByRole('region', { name: 'Itinerary' });
const map = () => screen.getByRole('region', { name: 'Map' });
const views = () => screen.getByRole('navigation', { name: 'Trip views' });
const view = (name: RegExp) => within(views()).getByRole('button', { name });
const sidePanel = () => screen.getByRole('complementary');
const handle = () => screen.getByRole('separator', { name: 'Resize itinerary' });
const shown = (element: HTMLElement) => {
  const hidden = element.getAttribute('data-state') === 'hidden';
  // hidden regions must also be out of the tab order and the accessibility tree
  expect(element.hasAttribute('inert')).toBe(hidden);
  return !hidden;
};
/** Gives the area between header and rail a width, as a browser would. */
const layOut = (width: number) => {
  const stage = itinerary().parentElement;
  if (!stage) throw new Error('no stage');
  act(() => resizeElement(stage, width, 700));
};

beforeEach(() => {
  localStorage.clear();
  mapMounts.mockClear();
  mapUnmounts.mockClear();
});

describe('the tab bar of the workspace', () => {
  it('is marked on a phone only, so that toasts stay clear of it', () => {
    setViewport(390, 844);
    const { unmount } = render(<Workspace />);
    expect(views()).toHaveAttribute('data-tabbar');
    unmount();
    setViewport(1280, 800);
    render(<Workspace />);
    expect(views()).not.toHaveAttribute('data-tabbar');
  });
});

describe('TripWorkspaceLayout on a desktop', () => {
  beforeEach(() => setViewport(1280, 800));

  it('shows itinerary and map, with the side panel closed', () => {
    render(<Workspace />);
    expect(shown(itinerary())).toBe(true);
    expect(shown(map())).toBe(true);
    expect(shown(sidePanel())).toBe(false);
    expect(view(/^Map/)).toHaveAttribute('aria-pressed', 'true');
    expect(view(/^Chat/)).toHaveAccessibleName(/Chat\s*, 2/);
    expect(view(/^Briefing/)).toHaveAccessibleName(/Briefing\s*, new/);
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
  });

  it('opens a panel, moves focus into it, and hands focus back on close', async () => {
    const onActivePanelChange = vi.fn();
    render(<Workspace onActivePanelChange={onActivePanelChange} />);
    await userEvent.click(view(/^Chat/));
    expect(onActivePanelChange).toHaveBeenLastCalledWith('chat');
    const panel = screen.getByRole('complementary', { name: 'Chat' });
    expect(shown(panel)).toBe(true);
    expect(panel).toHaveFocus();
    expect(view(/^Chat/)).toHaveAttribute('aria-pressed', 'true');
    expect(view(/^Chat/)).toHaveAttribute('aria-controls', panel.id);

    await userEvent.click(within(panel).getByRole('button', { name: 'Close panel' }));
    expect(onActivePanelChange).toHaveBeenLastCalledWith(null);
    expect(shown(sidePanel())).toBe(false);
    expect(view(/^Chat/)).toHaveFocus();
  });

  it('keeps a visited panel mounted, so drafts survive switching', async () => {
    render(<Workspace />);
    await userEvent.click(view(/^Chat/));
    await userEvent.type(screen.getByLabelText('Message'), 'less walking');
    await userEvent.click(view(/^Briefing/));
    expect(screen.getByText('Briefing text')).toBeInTheDocument();
    expect(screen.getByLabelText('Message').closest('[data-panel]')).toHaveAttribute('inert');
    await userEvent.click(view(/^Chat/));
    expect(screen.getByLabelText('Message')).toHaveValue('less walking');
    // pressing the open panel's button again closes it
    await userEvent.click(view(/^Chat/));
    expect(shown(sidePanel())).toBe(false);
  });

  it('remembers the open panel, hidden map and width on this device', async () => {
    const first = render(<Workspace />);
    layOut(1200);
    await userEvent.click(view(/^Briefing/));
    handle().focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(readLayout()).toEqual({ itineraryWidth: 456, mapHidden: false, activePanel: 'brief' });
    first.unmount();

    render(<Workspace />);
    layOut(1200);
    expect(screen.getByRole('complementary', { name: 'Briefing' })).toHaveAttribute('data-state', 'visible');
    expect(handle()).toHaveAttribute('aria-valuenow', '456');
  });

  it('ignores broken or unknown stored values', () => {
    localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ itineraryWidth: 'wide', mapHidden: 'yes', activePanel: 'gone' }),
    );
    render(<Workspace />);
    expect(handle()).toHaveAttribute('aria-valuenow', '440');
    expect(shown(map())).toBe(true);
    expect(shown(sidePanel())).toBe(false);

    localStorage.setItem(LAYOUT_STORAGE_KEY, '{not json');
    expect(readLayout()).toEqual({ itineraryWidth: 440, mapHidden: false, activePanel: null });
  });

  it('resizes the itinerary from the keyboard, keeping room for the map', async () => {
    render(<Workspace />);
    layOut(1200);
    handle().focus();
    expect(handle()).toHaveAttribute('aria-valuemin', '320');
    expect(handle()).toHaveAttribute('aria-valuemax', '760');
    await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(handle()).toHaveAttribute('aria-valuenow', '376');
    await userEvent.keyboard('{Home}');
    expect(handle()).toHaveAttribute('aria-valuenow', '320');
    await userEvent.keyboard('{End}');
    expect(handle()).toHaveAttribute('aria-valuenow', '760');
    expect(itinerary()).toHaveStyle({ width: '760px' });
    await userEvent.keyboard('{Enter}');
    expect(handle()).toHaveAttribute('aria-valuenow', '440');

    // a narrower window limits the width: map keeps at least 280px
    layOut(700);
    expect(handle()).toHaveAttribute('aria-valuemax', '420');
    expect(handle()).toHaveAttribute('aria-valuenow', '420');
  });

  it('can hide the map without unmounting it, and bring it back', async () => {
    render(<Workspace />);
    await userEvent.click(view(/^Map/));
    expect(view(/^Map/)).toHaveAttribute('aria-pressed', 'false');
    expect(shown(map())).toBe(false);
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getByText('Map visible: false')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show on map' }));
    expect(shown(map())).toBe(true);
    expect(mapMounts).toHaveBeenCalledOnce();
    expect(mapUnmounts).not.toHaveBeenCalled();
  });

  it('lets content open a panel', async () => {
    render(<Workspace />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask about this' }));
    expect(screen.getByRole('complementary', { name: 'Chat' })).toHaveFocus();
  });

  it('can be controlled from outside', async () => {
    const onActivePanelChange = vi.fn();
    function Controlled() {
      const [active, setActive] = useState<string | null>(null);
      return (
        <>
          <button onClick={() => setActive('brief')}>External</button>
          <Workspace
            activePanel={active}
            onActivePanelChange={(id) => {
              onActivePanelChange(id);
              if (id !== 'chat') setActive(id);
            }}
          />
        </>
      );
    }
    render(<Controlled />);
    await userEvent.click(view(/^Chat/));
    expect(onActivePanelChange).toHaveBeenCalledWith('chat');
    expect(shown(sidePanel())).toBe(false); // the parent said no
    await userEvent.click(screen.getByRole('button', { name: 'External' }));
    expect(screen.getByRole('complementary', { name: 'Briefing' })).toHaveAttribute('data-state', 'visible');
  });
});

describe('TripWorkspaceLayout on a tablet', () => {
  beforeEach(() => setViewport(834, 1112));

  it('floats the panel over the columns; Escape puts it away', async () => {
    render(<Workspace />);
    expect(screen.getByText('Mode: tablet')).toBeInTheDocument();
    await userEvent.click(view(/^Chat/));
    expect(shown(sidePanel())).toBe(true);
    expect(shown(itinerary())).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(shown(sidePanel())).toBe(false);
    expect(view(/^Chat/)).toHaveFocus();
  });

  it('does not reopen a stored panel over the trip', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ activePanel: 'chat' }));
    render(<Workspace />);
    expect(shown(sidePanel())).toBe(false);
  });

  it('uncovers the map when asked for it', async () => {
    render(<Workspace />);
    await userEvent.click(view(/^Chat/));
    await userEvent.click(view(/^Map/));
    expect(shown(sidePanel())).toBe(false);
    expect(shown(map())).toBe(true);
  });
});

describe('TripWorkspaceLayout on a phone', () => {
  beforeEach(() => setViewport(390, 844));

  it('shows one view at a time while the map stays mounted', async () => {
    const onMobileViewChange = vi.fn();
    render(<Workspace onMobileViewChange={onMobileViewChange} />);
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(view(/^Plan/)).toHaveAttribute('aria-pressed', 'true');
    expect([shown(itinerary()), shown(map()), shown(sidePanel())]).toEqual([true, false, false]);
    expect(screen.getByText('The map')).toBeInTheDocument();

    await userEvent.click(view(/^Map/));
    expect(onMobileViewChange).toHaveBeenLastCalledWith('map');
    expect([shown(itinerary()), shown(map()), shown(sidePanel())]).toEqual([false, true, false]);
    expect(view(/^Map/)).toHaveFocus();

    await userEvent.click(view(/^Chat/));
    expect([shown(itinerary()), shown(map()), shown(sidePanel())]).toEqual([false, false, true]);

    await userEvent.click(view(/^Plan/));
    expect([shown(itinerary()), shown(map()), shown(sidePanel())]).toEqual([true, false, false]);
    expect(mapMounts).toHaveBeenCalledOnce();
    expect(mapUnmounts).not.toHaveBeenCalled();
  });

  it('keeps everything mounted through a rotation to tablet width and back', async () => {
    render(<Workspace />);
    await userEvent.click(view(/^Chat/));
    await userEvent.type(screen.getByLabelText('Message'), 'draft');
    act(() => setViewport(900, 600));
    act(() => setViewport(1280, 800));
    act(() => setViewport(390, 844));
    expect(screen.getByLabelText('Message')).toHaveValue('draft');
    expect(mapMounts).toHaveBeenCalledOnce();
    expect(mapUnmounts).not.toHaveBeenCalled();
  });

  it('switches to the map and focuses it when content asks', async () => {
    render(<Workspace />);
    await userEvent.click(screen.getByRole('button', { name: 'Show on map' }));
    expect(shown(map())).toBe(true);
    expect(map()).toHaveFocus();
  });

  it('does not reopen a stored side panel over the plan', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ activePanel: 'chat' }));
    render(<Workspace />);
    expect(shown(itinerary())).toBe(true);
    expect(shown(sidePanel())).toBe(false);
  });

  it('has a way back, since the app header is hidden', () => {
    render(<Workspace />);
    expect(screen.getByRole('link', { name: 'Back to my trips' })).toHaveAttribute('href', '/trips');
  });
});
