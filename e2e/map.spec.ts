import type { Locator, Page } from '@playwright/test';
import { openView, planTrip, stopList, stopTitles, tabTo } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const region = (page: Page) => page.getByRole('region', { name: 'Map', exact: true });
const pins = (page: Page, day = '\\d+') =>
  region(page).getByRole('button', { name: new RegExp(`^Day ${day}, stop \\d+: `) });

/** A day 1 pin with its stop's title. */
async function aPin(page: Page): Promise<{ pin: Locator; title: string; name: string }> {
  const first = pins(page, '1').first();
  await expect(first).toBeVisible();
  const name = (await first.getAttribute('aria-label')) ?? '';
  const title = name.replace(/^Day \d+, stop \d+: /, '');
  return { pin: region(page).getByRole('button', { name, exact: true }), title, name };
}

test('pins are named after their stops and open them', async ({ page }) => {
  await planTrip(page);
  const titles = await stopTitles(page);
  const map = region(page);

  const pin = map.getByRole('button', { name: /^Day 1, stop \d+: / }).first();
  await expect(pin).toBeVisible();
  const [, number = '', title = ''] =
    /stop (\d+): (.+)$/.exec((await pin.getAttribute('aria-label')) ?? '') ?? [];
  // The pin carries its stop's number and name.
  expect(titles[Number(number) - 1]).toBe(title);
  await pin.press('Enter');
  await map.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
});

test('opened again from My trips, the map still shows the stops', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('link', { name: 'My trips' }).first().click();
  await page.getByRole('link', { name: /Rome/ }).first().click();
  // The map measures itself while the page is still taking shape; its pins must not end up off screen.
  const pins = region(page).getByRole('button', { name: /^Day \d+, stop \d+: / });
  await expect(pins.first()).toBeInViewport();
  for (const pin of await pins.all()) await expect(pin).toBeInViewport();
});

test('draws every stop with its legs and credits the map data', async ({ page }) => {
  await planTrip(page);
  const count = await page
    .getByRole('list', { name: /^Day \d+ stops$/ })
    .getByRole('heading')
    .count();
  await expect(pins(page)).toHaveCount(count);
  await expect(region(page).locator('path.leaflet-interactive, .leaflet-overlay-pane path')).not.toHaveCount(
    0,
  );
  await expect(region(page).getByRole('link', { name: 'OpenStreetMap' })).toBeVisible();
  await expect(region(page).getByText(/straight-line estimates, not routes/)).toBeVisible();
});

test('stays in step with the list, both ways', async ({ page }) => {
  await planTrip(page);
  const { pin, title } = await aPin(page);
  const stop = stopList(page, 1).getByRole('listitem', { name: title, exact: true });

  await stop.getByRole('heading', { name: title }).hover();
  await expect(pin.locator('.trip-pin-face')).toHaveClass(/is-hovered/);
  await page.mouse.move(0, 0);
  await expect(pin.locator('.trip-pin-face')).not.toHaveClass(/is-hovered/);

  await stop.getByRole('button', { name: `More actions for ${title}` }).click();
  await page.getByRole('menuitem', { name: 'Show on map' }).click();
  await expect(pin).toHaveAttribute('aria-current', 'true');
  const card = region(page).getByRole('group', { name: new RegExp(`: ${title}$`) });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeHidden();

  // "Show on map" zoomed in on one stop: back out before picking another day's.
  await region(page).getByRole('button', { name: 'Fit trip' }).click();
  await pins(page, '2').first().click();
  await expect(region(page).getByRole('group', { name: /^Day 2, stop 1:/ })).toBeVisible();
  const [other = ''] = await stopTitles(page, 2);
  await expect(stopList(page, 2).getByRole('heading', { name: other })).toBeInViewport();
});

test('is worked entirely from the keyboard', async ({ page }) => {
  await planTrip(page);
  const { pin, title, name } = await aPin(page);
  await region(page).getByRole('button', { name: 'Fit trip' }).focus();
  await tabTo(page, pin);
  await page.keyboard.press('Enter');
  const card = region(page).getByRole('group', { name });
  await expect(card).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(pin).toBeFocused();

  const toggle = region(page).getByRole('button', { name: 'List of places' });
  await toggle.press('Enter');
  const list = region(page).getByRole('region', { name: 'List of places' });
  await expect(list.getByRole('region', { name: 'Day 1 places' })).toContainText(title);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('follows the day filter', async ({ page }) => {
  await planTrip(page);
  const second = await stopTitles(page, 2);
  await page.getByRole('button', { name: 'Day 2', exact: true }).click();
  await expect(pins(page, '2')).toHaveCount(second.length);
  await expect(pins(page, '1')).toHaveCount(0);
  await expect(region(page).getByRole('button', { name: 'Fit day 2' })).toBeVisible();
  for (const pin of await pins(page, '2').all()) await expect(pin).toBeInViewport();
});

test('keeps its size when the columns move', async ({ page }) => {
  await planTrip(page);
  const canvas = region(page).locator('.leaflet-container');
  const width = async () => (await canvas.boundingBox())?.width ?? 0;
  await expect(pins(page).first()).toBeVisible();
  const before = await width();
  const divider = page.getByRole('separator').first();
  await divider.focus();
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(width).not.toBe(before);
  const box = await region(page).boundingBox();
  expect(await width()).toBeCloseTo(box?.width ?? 0, -1);
  // Every pin is still in view after the refit.
  for (const pin of await pins(page).all()) await expect(pin).toBeInViewport();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('is its own view', async ({ page }) => {
    await planTrip(page);
    await openView(page, 'Map');
    await expect(page.getByRole('region', { name: 'Map', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Day 1, stop \d+:/ }).first()).toBeVisible();
  });

  test('opens a stop by touch and is still whole after switching views', async ({ page }) => {
    await planTrip(page);
    await openView(page, 'Map');
    const { pin, name } = await aPin(page);
    await pin.tap();
    const card = region(page).getByRole('group', { name });
    await expect(card.getByRole('button', { name: 'Details' })).toBeInViewport();
    await card.getByRole('button', { name: 'Close' }).tap();

    await openView(page, 'Plan');
    await openView(page, 'Map');
    for (const each of await pins(page).all()) await expect(each).toBeInViewport();
  });
});
