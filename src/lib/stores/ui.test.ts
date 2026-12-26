import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { placeSummary } from '../../test/msw/fixtures.ts';
import { resetDataLayer } from '../../test/msw/state.ts';
import { useProfileStore } from './profile.ts';
import { UI_STORAGE_KEY, resetUiStore, useDistanceUnits, useUiStore } from './ui.ts';

const ui = () => useUiStore.getState();

beforeEach(resetDataLayer);

/** Fills everything that belongs to one trip. */
function fill() {
  ui().selectDay(2);
  ui().focusOnMap('uffizi');
  ui().hover('lunch');
  ui().setPreviewPlaces({ source: 'chat', places: [placeSummary()], activeId: 'osm:node/1' });
  ui().openPanel('brief');
  ui().askAssistant({ text: 'Why this?', activityId: 'uffizi' });
  ui().openDetails({ activityId: 'uffizi' });
  ui().setUserLocation({ location: { lat: 1, lng: 2 }, at: '2026-05-04T00:00:00Z' });
}

describe('selection and focus', () => {
  it('counts focus requests so that the same stop can be asked for twice', () => {
    ui().focusOnMap('a');
    const first = ui().focusRequest!.nonce;
    ui().focusOnMap('a');
    expect(ui().focusRequest!.nonce).toBeGreaterThan(first);
    expect(ui().selectedActivityId).toBe('a');
  });

  it('clears the stop when the day changes, but not when it is picked again', () => {
    ui().select('a', { dayNumber: 1 });
    ui().selectDay(1);
    expect(ui().selectedActivityId).toBe('a');
    ui().selectDay(null);
    expect(ui()).toMatchObject({ selectedDayNumber: null, selectedActivityId: null });
    ui().select('b');
    ui().hover('c');
    ui().clearSelection();
    expect(ui()).toMatchObject({ selectedActivityId: null, hoveredActivityId: null, focusRequest: null });
  });
});

describe('panels, previews and requests', () => {
  it('opens, closes and toggles one panel', () => {
    ui().togglePanel('chat');
    expect(ui().activePanel).toBe('chat');
    ui().togglePanel('health');
    expect(ui().activePanel).toBe('health');
    ui().togglePanel('health');
    expect(ui().activePanel).toBeNull();
    ui().openPanel('places');
    ui().closePanel();
    expect(ui().activePanel).toBeNull();
  });

  it('removes preview pins, optionally only those of one source', () => {
    ui().setPreviewPlaces({ source: 'search', places: [placeSummary()] });
    ui().clearPreviewPlaces('chat');
    expect(ui().previewPlaces).not.toBeNull();
    ui().clearPreviewPlaces('search');
    expect(ui().previewPlaces).toBeNull();
    ui().setPreviewPlaces({ source: 'wishlist', places: [] });
    ui().clearPreviewPlaces();
    expect(ui().previewPlaces).toBeNull();
  });

  it('hands a question to the chat exactly once', () => {
    ui().askAssistant({ dayNumber: 2, autoSend: true });
    const request = ui().chatRequest!;
    expect(ui().activePanel).toBe('chat');
    ui().askAssistant({ text: 'another' });
    ui().consumeChatRequest(request.nonce);
    expect(ui().chatRequest?.text).toBe('another');
    ui().consumeChatRequest(ui().chatRequest!.nonce);
    expect(ui().chatRequest).toBeNull();
  });

  it('opens and closes place details', () => {
    ui().openDetails({ place: { provider: 'osm', id: 'x' }, name: 'X' });
    expect(ui().detailsTarget?.name).toBe('X');
    ui().closeDetails();
    expect(ui().detailsTarget).toBeNull();
  });
});

describe('per trip state', () => {
  it('is reset when another trip is opened, but not for the same one', () => {
    ui().resetForTrip('a');
    fill();
    ui().resetForTrip('a');
    expect(ui().detailsTarget).not.toBeNull();

    ui().resetForTrip('b');
    expect(ui()).toMatchObject({
      tripId: 'b',
      selectedDayNumber: null,
      selectedActivityId: null,
      hoveredActivityId: null,
      focusRequest: null,
      previewPlaces: null,
      activePanel: null,
      chatRequest: null,
      detailsTarget: null,
    });
    expect(ui().userLocation).not.toBeNull();
  });

  it('keeps a question asked before any trip was open', () => {
    ui().askAssistant({ text: 'hi' });
    ui().resetForTrip('a');
    expect(ui().chatRequest?.text).toBe('hi');
  });
});

describe('the day shown', () => {
  /** The page as it was just loaded: nothing is left in memory. */
  const reload = (tripId: string) => {
    resetUiStore();
    ui().resetForTrip(tripId);
  };

  beforeEach(() => sessionStorage.clear());

  it('is still shown when the page is loaded again', () => {
    ui().resetForTrip('a');
    ui().selectDay(3);
    reload('a');
    expect(ui().selectedDayNumber).toBe(3);
    ui().selectDay(null);
    reload('a');
    expect(ui().selectedDayNumber).toBeNull();
  });

  it('means nothing on another trip, and gives way to a day that was just asked for', () => {
    ui().resetForTrip('a');
    ui().selectDay(3);
    reload('b');
    expect(ui().selectedDayNumber).toBeNull();
    reload('a');
    expect(ui().selectedDayNumber).toBeNull();

    ui().selectDay(3);
    resetUiStore();
    ui().selectDay(1);
    ui().resetForTrip('a');
    expect(ui().selectedDayNumber).toBe(1);
  });

  it('does without a storage that holds something else', () => {
    sessionStorage.setItem('cicerone.day.v1', '{"tripId":"a","dayNumber":"3"}');
    reload('a');
    expect(ui().selectedDayNumber).toBeNull();
  });
});

describe('what is persisted', () => {
  it('is only the units and the map visibility', () => {
    fill();
    ui().setUnits('imperial');
    ui().setMapVisible(false);
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY)!)).toEqual({
      units: 'imperial',
      mapVisible: false,
    });
    expect(Object.keys(localStorage)).toEqual([UI_STORAGE_KEY]);
    resetUiStore();
    expect(ui()).toMatchObject({ units: 'imperial', mapVisible: false, previewPlaces: null });
  });

  it('falls back to defaults on bad data, and follows other tabs', () => {
    localStorage.setItem(UI_STORAGE_KEY, '{"units":"parsec"}');
    resetUiStore();
    expect(ui()).toMatchObject({ units: null, mapVisible: true });
    localStorage.setItem(UI_STORAGE_KEY, '{"units":"metric","mapVisible":false}');
    window.dispatchEvent(new StorageEvent('storage', { key: UI_STORAGE_KEY }));
    expect(ui()).toMatchObject({ units: 'metric', mapVisible: false });
  });

  it('takes the units from the profile until chosen here', () => {
    const { result } = renderHook(() => useDistanceUnits());
    expect(result.current).toBe('metric');
    act(() => void useProfileStore.getState().updateProfile({ units: 'imperial' }));
    expect(result.current).toBe('imperial');
    act(() => ui().setUnits('metric'));
    expect(result.current).toBe('metric');
  });
});
