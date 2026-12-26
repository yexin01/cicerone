/** The steps most tests share, by role and accessible name only. */

import { expect, type Locator, type Page } from '@playwright/test';
import { addDays, dayOfWeek } from '../../shared/engine/index.ts';

/**
 * The first such weekday (0 is Sunday) at least so many days from today. A fixed date would be over
 * one day, and the default one falls on another weekday each time, with other places closed.
 */
export function comingDay(weekday: number, daysAway: number): string {
  const from = addDays(new Date().toISOString().slice(0, 10), daysAway);
  return addDays(from, (weekday - dayOfWeek(from) + 7) % 7);
}

/** A date in words: "April 5, 2027", or with other parts of it. */
export const inWords = (
  date: string,
  parts: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' },
): string => new Intl.DateTimeFormat('en-US', { ...parts, timeZone: 'UTC' }).format(new Date(date));

/** A confirmation of a night flight that lands in Rome at 08:05 on `date`. */
export const flightTo = (date: string): string =>
  `Flight AZ 611 JFK - FCO departs ${inWords(addDays(date, -1))} 18:00, arrives ${inWords(date)} 08:05.`;

/** Plans a trip through the form and waits for it to be on screen. */
export async function planTrip(
  page: Page,
  options: { destination?: string; startDate?: string; days?: number } = {},
): Promise<string> {
  const { destination = 'Rome', startDate, days } = options;
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill(destination);
  await page
    .getByRole('option', { name: new RegExp(destination) })
    .first()
    .click();
  if (startDate) await page.getByLabel('Start date').fill(startDate);
  if (days) {
    await page.getByRole('spinbutton', { name: 'Days' }).fill(String(days));
    await page.keyboard.press('Enter');
  }
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\/[^/]+$/);
  // not day 1: of a trip that has begun, the days that are over stay empty
  await expect(page.getByRole('list', { name: /^Day \d+ stops$/ }).first()).toBeVisible();
  return page.url();
}

/** Waits out entrance animations: contrast measured half-way through a fade is not the real one. */
export async function settled(page: Page): Promise<void> {
  // as text, so that these files need no browser types
  await page.evaluate(`Promise.all(
    document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => undefined)),
  )`);
}

export const stopList = (page: Page, day: number): Locator =>
  page.getByRole('list', { name: `Day ${day} stops` });

/** The titles of one day's stops, in order. */
export const stopTitles = (page: Page, day = 1): Promise<string[]> =>
  stopList(page, day).getByRole('heading', { level: 3 }).allInnerTexts();

export async function firstStop(page: Page): Promise<string> {
  const [title] = await stopTitles(page);
  expect(title).toBeTruthy();
  return title ?? '';
}

/**
 * The stop behind a day's first enabled button of a kind ("Move … down", "Lock …"). A plan may
 * start with an arrival or a locked stop, so tests pick a stop that allows what they need.
 */
export async function stopWith(page: Page, verb: 'Move' | 'Lock', day = 1): Promise<string> {
  const [before, after] = verb === 'Move' ? ['Move ', ' down'] : ['Lock ', ''];
  const button = stopList(page, day)
    .getByRole('button', { name: new RegExp(`^${before}.+${after}$`), disabled: false })
    .first();
  const label = (await button.getAttribute('aria-label')) ?? '';
  expect(label).toMatch(new RegExp(`^${before}.`));
  return label.slice(before.length, label.length - after.length);
}

/** The order after moving one stop down by one place. */
export function movedDown(titles: string[], title: string): string[] {
  const at = titles.indexOf(title);
  const next = [...titles];
  next.splice(at, 2, titles[at + 1] ?? '', title);
  return next;
}

/** A view of the trip screen: a side panel on larger screens, one of the bottom tabs on phones. */
export async function openView(page: Page, name: string): Promise<void> {
  const button = page
    .getByRole('navigation', { name: 'Trip views' })
    .getByRole('button', { name: new RegExp(`^${name}`) });
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

export async function ask(page: Page, text: string): Promise<void> {
  await openView(page, 'Chat');
  await page.getByRole('textbox', { name: 'Message Cicerone' }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

export const proposal = (page: Page): Locator => page.getByRole('article', { name: /^Suggested change:/ });

export async function shareLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share this trip' });
  const field = dialog.getByRole('textbox', { name: 'Share link' });
  await expect(field).toHaveValue(/#/);
  const link = await field.inputValue();
  await dialog.getByRole('button', { name: 'Close' }).click();
  return link;
}

/** Presses Tab (or Shift+Tab) until `target` has focus: proves it needs no pointer. */
export async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  const limit = 80;
  await expect(target).toBeVisible();
  const focused = target.and(page.locator(':focus'));
  for (let presses = 0; presses < limit; presses += 1) {
    await page.keyboard.press(key);
    if ((await focused.count()) > 0) return;
  }
  throw new Error(`Not reachable with ${key} within ${limit} presses`);
}
