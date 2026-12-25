import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useUiStore } from '../../lib/stores/ui.ts';
import { createQueryWrapper, placeSummary, resetDataLayer } from '../../test/msw/server.ts';
import { PlaceCard } from './index.ts';

beforeEach(resetDataLayer);

const show = (card: Parameters<typeof PlaceCard>[0]) =>
  render(<PlaceCard {...card} />, { wrapper: createQueryWrapper() });

describe('PlaceCard', () => {
  it('shows only what the server sent', () => {
    show({ place: { provider: 'osm', id: 'osm:node/9', name: 'Bare Bench' } });
    const card = screen.getByRole('article', { name: 'Bare Bench' });
    expect(card).toHaveTextContent(/^Bare Bench$/);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows rating, price, type, distance and whether it is open', () => {
    show({
      place: placeSummary({ rating: 4.64, userRatingCount: 1234, priceLevel: 2, openNow: false }),
      distanceMeters: 420,
    });
    expect(screen.getByText('Rated 4.6 out of 5 from 1,234 reviews')).toBeInTheDocument();
    expect(screen.getByText('Moderate')).toBeVisible();
    expect(screen.getByText('Market')).toBeVisible();
    expect(screen.getByText('420 m')).toBeVisible();
    expect(screen.getByText('Closed now')).toBeVisible();
  });

  it('says that a place is gone rather than open', () => {
    show({ place: placeSummary({ openNow: true, businessStatus: 'closed_permanently' }) });
    expect(screen.getByText('Permanently closed')).toBeVisible();
    expect(screen.queryByText('Open now')).not.toBeInTheDocument();
  });

  it('marks what could not be matched to a real place', () => {
    show({ place: { provider: 'osm', id: '', name: 'Somewhere' } });
    expect(screen.getByText('Not verified')).toBeVisible();
  });

  it('drops a photo that cannot be loaded, together with its credit', () => {
    show({
      place: placeSummary({ photo: { url: '/api/places/photo?ref=x', attributions: [{ name: 'Ada' }] } }),
      compact: true,
    });
    const image = document.querySelector('img');
    expect(image).toHaveAttribute('src', expect.stringContaining('ref=x'));
    expect(image).toHaveAttribute('alt', '');
    expect(screen.getByText('Ada')).toBeVisible();
    fireEvent.error(image as HTMLImageElement);
    expect(document.querySelector('img')).not.toBeInTheDocument();
    expect(screen.queryByText('Ada')).not.toBeInTheDocument();
  });

  it('highlights its pin while it is pointed at or focused', () => {
    const place = placeSummary();
    useUiStore.getState().setPreviewPlaces({ source: 'search', places: [place] });
    show({ place, actions: <button type="button">Add</button> });
    const card = screen.getByRole('article', { name: place.name });
    fireEvent.pointerEnter(card);
    expect(useUiStore.getState().previewPlaces?.activeId).toBe(place.id);
    fireEvent.pointerLeave(card);
    expect(useUiStore.getState().previewPlaces?.activeId).toBeUndefined();
    fireEvent.focus(screen.getByRole('button', { name: 'Add' }));
    expect(useUiStore.getState().previewPlaces?.activeId).toBe(place.id);
    fireEvent.blur(screen.getByRole('button', { name: 'Add' }), { relatedTarget: document.body });
    expect(useUiStore.getState().previewPlaces?.activeId).toBeUndefined();
  });
});
