import { encodeSharePayload, packSharePayload, unpackSharePayload } from '../shared/share.ts';
import { sampleItinerary } from '../src/test/msw/fixtures.ts';
import { planTrip, shareLink, stopTitles, tabTo } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const decode = (link: string) => unpackSharePayload(link.split('#')[1] ?? '');

test('a link holds only what was chosen, and a friend can keep a copy', async ({ page, newTraveler }) => {
  await planTrip(page);
  const titles = await stopTitles(page);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share this trip' });
  const field = dialog.getByRole('textbox', { name: 'Share link' });
  await expect(field).toHaveValue(/#d1\./);

  // The demo plan says why it picked each stop: that is the traveler's own, and stays by default.
  const link = await field.inputValue();
  const plain = await decode(link);
  expect(plain?.days.flatMap((day) => day.activities).some((stop) => stop.why)).toBe(false);
  expect(plain?.totalBudget).toBe(0);
  await dialog.getByRole('switch', { name: 'Your notes' }).check();
  await expect(field).toHaveValue(/#d1\./);
  await expect(field).not.toHaveValue(link);
  const withNotes = await decode(await field.inputValue());
  expect(withNotes?.days.flatMap((day) => day.activities).some((stop) => stop.why)).toBe(true);

  const friend = await newTraveler();
  await friend.goto(await field.inputValue());
  await expect.poll(() => stopTitles(friend)).toEqual(titles);
  await expect(friend.getByRole('region', { name: 'About this shared trip' })).toContainText('notes');
  await friend.getByRole('button', { name: 'Save a copy to my trips' }).click();
  await expect(friend).toHaveURL(/\/trip\/[^/]+$/);
  await friend.reload();
  await expect.poll(() => stopTitles(friend)).toEqual(titles);
  await friend.goto('/trips');
  await expect(friend.getByRole('list', { name: 'Your trips' }).getByRole('listitem')).toHaveCount(1);
});

test('a shared trip that is only looked at leaves nothing behind', async ({ page }) => {
  await page.goto(`/s#${await packSharePayload(sampleItinerary())}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeVisible();
  await expect.poll(() => stopTitles(page)).toHaveLength(3);
  await page.goto('/trips');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Your trips' })).toHaveCount(0);
});

test('every export gives a file or a route', async ({ page }) => {
  await planTrip(page);
  const exportMenu = () => page.getByRole('button', { name: 'Export' }).click();
  const item = (name: string | RegExp) => page.getByRole('menuitem', { name });
  const save = async (click: () => Promise<void>) => {
    const download = page.waitForEvent('download');
    await click();
    return (await download).suggestedFilename();
  };

  for (const [name, ending] of [
    ['Calendar (.ics)', /^[\p{L}\p{N}-]+\.ics$/u],
    ['Text file (.md)', /\.md$/],
    ['Trip file (.json)', /\.json$/],
  ] as const) {
    await exportMenu();
    expect(await save(() => item(name).click())).toMatch(ending);
  }

  await exportMenu();
  await item(/GPX, KML or GeoJSON/).click();
  const files = page.getByRole('dialog', { name: 'Files for map apps' });
  for (const format of ['GPX', 'KML', 'GeoJSON']) {
    const name = await save(() => files.getByRole('button', { name: `Download ${format}` }).click());
    expect(name).toMatch(new RegExp(`\\.${format.toLowerCase()}$`));
  }
  await files.getByRole('button', { name: 'Close' }).click();

  await exportMenu();
  await item(/Google Maps day by day/).click();
  const routes = page.getByRole('dialog', { name: 'Google Maps day by day' });
  await expect(routes.getByRole('link', { name: /Open in Google Maps/ })).toHaveCount(3);
});

test('the printed plan has the days and none of the app around them', async ({ page }) => {
  await page.addInitScript('window.printed = 0; window.print = () => { window.printed += 1; };');
  await planTrip(page);
  const titles = await stopTitles(page);
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: 'Print or save as PDF' }).click();

  const day = page.getByRole('region', { name: 'Day 1' });
  await expect(day.getByRole('heading', { level: 3 })).toHaveText(titles);
  await expect.poll(() => page.evaluate<number>('window.printed')).toBe(1);

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation').first()).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Back to the plan' })).toBeHidden();
  await expect(day).toBeVisible();

  // Loading the page again is not asking to print again.
  await page.emulateMedia({ media: 'screen' });
  await page.reload();
  await expect(day).toBeVisible();
  await page.waitForTimeout(600);
  expect(await page.evaluate<number>('window.printed')).toBe(0);
});

test('sharing works with the keyboard alone', async ({ page }) => {
  await planTrip(page);
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await tabTo(page, share);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Share this trip' });
  await tabTo(page, dialog.getByRole('switch', { name: 'Your notes' }));
  await page.keyboard.press('Space');
  await expect(dialog.getByRole('switch', { name: 'Your notes' })).toBeChecked();
  await tabTo(page, dialog.getByRole('button', { name: 'Copy link' }));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(share).toBeFocused();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the preview folds away, and a shared trip can be saved', async ({ page, newTraveler }) => {
    await planTrip(page);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this trip' });
    await expect(dialog.getByRole('heading', { name: /^Day 1/ })).toBeHidden();
    await dialog.getByRole('button', { name: 'Preview what they will see' }).click();
    await expect(dialog.getByRole('heading', { name: /^Day 1/ })).toBeVisible();

    const field = dialog.getByRole('textbox', { name: 'Share link' });
    await expect(field).toHaveValue(/#/);
    const link = await field.inputValue();
    const friend = await newTraveler();
    await friend.setViewportSize({ width: 320, height: 640 });
    await friend.goto(link);
    await expect(friend.getByRole('button', { name: 'Save a copy to my trips' })).toBeInViewport();
    expect(
      await friend.evaluate<boolean>(
        'document.documentElement.scrollWidth > document.documentElement.clientWidth',
      ),
    ).toBe(false);
  });
});

test('the link leaves the trip behind it untouched', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await page.goto(await shareLink(page));
  await expect.poll(() => stopTitles(page)).toEqual(before);
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Your trips' }).getByRole('listitem')).toHaveCount(1);
});

test('a broken link says so', async ({ page }) => {
  await page.goto('/s#1.broken');
  await expect(page.getByRole('heading', { level: 1, name: 'This link does not open a trip' })).toBeVisible();
});

test('a visitor whose places cannot be checked still sees the trip', async ({ page, expectProblem }) => {
  // What a deployment with accounts answers a signed-out visitor.
  let asked = 0;
  await page.route('**/api/trips/verify', (route) => {
    asked += 1;
    return route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Sign in to check places.', retryable: false } },
    });
  });
  expectProblem(/status of 401/);

  // An upcoming trip nobody has verified, so opening it asks for a check.
  const trip = sampleItinerary();
  const soon = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const days = trip.days.map((day, i) => ({
    ...day,
    date: new Date(soon.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }));
  await page.goto(`/s#${encodeSharePayload({ ...trip, startDate: days[0]?.date, days })}`);

  await expect(page.getByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect.poll(() => stopTitles(page)).toEqual(['Duomo', 'Trattoria Mario', 'Uffizi']);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
