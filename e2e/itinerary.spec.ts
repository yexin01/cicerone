import type { Page } from '@playwright/test';
import {
  ask,
  movedDown,
  planTrip,
  proposal,
  shareLink,
  stopList,
  stopTitles,
  stopWith,
} from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** What the drag and drop layer has just said to a screen reader. */
const dragAnnouncement = (page: Page) => page.locator('[id^="DndLiveRegion"]');

const handleOf = (page: Page, title: string) =>
  page.getByRole('button', { name: `Drag ${title} to reorder`, exact: true });

test('edits are saved and can be taken back', async ({ page }) => {
  await planTrip(page);
  const title = await stopWith(page, 'Lock');

  await page.getByRole('button', { name: `Lock ${title}`, exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: `Unlock ${title}`, exact: true })).toBeVisible();

  const before = await stopTitles(page);
  await page.getByRole('button', { name: `Remove ${title}`, exact: true }).click();
  await expect.poll(() => stopTitles(page)).toEqual(before.filter((other) => other !== title));
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => stopTitles(page)).toEqual(before);
});

test('one day can be shown on its own', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('button', { name: 'Day 2', exact: true }).click();
  await expect(stopList(page, 2)).toBeVisible();
  await expect(stopList(page, 1)).toHaveCount(0);
});

test('a stop can be dragged with the keyboard, spoken step by step', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  const title = await stopWith(page, 'Move');
  const handle = handleOf(page, title);

  await handle.focus();
  await page.keyboard.press('Space');
  await expect(dragAnnouncement(page)).toContainText(`${title}:`);
  await page.keyboard.press('ArrowDown');
  await expect(dragAnnouncement(page)).not.toContainText('where it is now');
  await page.keyboard.press('Space');

  await expect(dragAnnouncement(page)).toContainText(`${title} dropped: day 1`);
  await expect.poll(() => stopTitles(page)).toEqual(movedDown(before, title));
  await expect(handle).toBeFocused();

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stopTitles(page)).toEqual(before);
});

test('cancelling a drag leaves everything where it was', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  const title = await stopWith(page, 'Move');

  await handleOf(page, title).focus();
  await page.keyboard.press('Space');
  await expect(dragAnnouncement(page)).toContainText(`${title}:`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');

  await expect(dragAnnouncement(page)).toContainText(`${title} did not move`);
  expect(await stopTitles(page)).toEqual(before);
  await expect(handleOf(page, title)).toBeFocused();
});

test('a stop can be dragged to another day, with the keyboard or the pointer', async ({ page }) => {
  await planTrip(page);
  const title = await stopWith(page, 'Move');

  await handleOf(page, title).focus();
  await page.keyboard.press('Space');
  await expect(dragAnnouncement(page)).toContainText(`${title}:`);
  await page.keyboard.press('ArrowRight');
  await expect(dragAnnouncement(page)).toContainText('day 2');
  await page.keyboard.press('Space');
  await expect.poll(() => stopTitles(page, 2)).toContain(title);
  expect(await stopTitles(page, 1)).not.toContain(title);

  // Back again, dropped on the day strip.
  const from = (await handleOf(page, title).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 4 });
  const pill = (await page.getByRole('button', { name: 'Day 1', exact: true }).boundingBox())!;
  await page.mouse.move(pill.x + pill.width / 2, pill.y + pill.height / 2, { steps: 12 });
  await expect(dragAnnouncement(page)).toContainText('day 1');
  await page.mouse.up();
  await expect.poll(() => stopTitles(page, 1)).toContain(title);
  expect(await stopTitles(page, 2)).not.toContain(title);
});

test('something of your own can be added between two stops', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  const first = before[0] ?? '';

  await page.getByRole('button', { name: `Add a stop after ${first}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a stop' });
  await dialog.getByRole('combobox', { name: 'Place or activity' }).fill('Picnic by the river');
  // Escape closes the suggestions, not the dialog.
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Add stop' }).click();

  await expect.poll(() => stopTitles(page)).toEqual([first, 'Picnic by the river', ...before.slice(1)]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stopTitles(page)).toEqual(before);
});

test('a stop can still be added when the connection drops', async ({ page, context, expectProblem }) => {
  expectProblem(/ERR_INTERNET_DISCONNECTED/);
  // The dialogs are fetched shortly after the plan opens.
  const fetched = page.waitForResponse(/\/assets\/AddStopDialog-/);
  await planTrip(page);
  await fetched;
  const before = await stopTitles(page);

  await context.setOffline(true);
  await page.getByRole('button', { name: `Add a stop after ${before[0]}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a stop' });
  await dialog.getByRole('combobox', { name: 'Place or activity' }).fill('Coffee break');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Add stop' }).click();
  await expect.poll(() => stopTitles(page)).toContain('Coffee break');
});

test('a suggested change can be looked at in the plan before it is applied', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  const title = await stopWith(page, 'Move');

  await ask(page, `Replace ${title} with a coffee place`);
  await expect(proposal(page)).toBeVisible();

  const bar = page.getByRole('region', { name: 'Suggested change' });
  await bar.getByRole('button', { name: 'Preview' }).click();
  await expect(stopList(page, 1).getByText(`Replaces ${title}`)).toBeVisible();
  // While looking, the plan cannot be edited.
  await expect(stopList(page, 1).getByRole('button', { name: /^(Remove|Lock|Drag) / })).toHaveCount(0);

  await bar.getByRole('button', { name: /^Apply/ }).click();
  await expect.poll(() => stopTitles(page)).not.toContain(title);
  expect(await stopTitles(page)).toHaveLength(before.length);
});

test('a shared plan offers nothing to edit', async ({ page, newTraveler }) => {
  await planTrip(page);
  const titles = await stopTitles(page);
  const link = await shareLink(page);

  const friend = await newTraveler();
  await friend.goto(link);
  await expect.poll(() => stopTitles(friend)).toEqual(titles);
  await expect(
    friend
      .getByRole('main')
      .getByRole('button', { name: /^(Drag|Edit|Add|Remove|Move|Lock|Undo|Change|More actions)/ }),
  ).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('has undo in the plan itself', async ({ page }) => {
    await planTrip(page);
    const before = await stopTitles(page);
    const title = await stopWith(page, 'Move');
    await page.getByRole('button', { name: `Move ${title} down`, exact: true }).click();
    await expect.poll(() => stopTitles(page)).toEqual(movedDown(before, title));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => stopTitles(page)).toEqual(before);
  });
});

test.describe('on the narrowest screens', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });

  test('does not scroll sideways, even while editing', async ({ page }) => {
    await planTrip(page);
    const title = await stopWith(page, 'Move');
    await page.getByRole('button', { name: `Edit ${title}`, exact: true }).click();
    await expect(page.getByRole('form', { name: `Edit ${title}` })).toBeVisible();

    // Only the day strip is meant to scroll sideways. (A string: these tests have no DOM types.)
    const spilling = await page.evaluate<string[]>(`
      [...document.querySelectorAll('ol[aria-label="Day 1 stops"] *')]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .map((el) => el.getAttribute('aria-label') ?? el.textContent.slice(0, 40))
    `);
    expect(spilling).toEqual([]);
  });
});
