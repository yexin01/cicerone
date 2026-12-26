import type { Page } from '@playwright/test';
import { addDays } from '../shared/engine/index.ts';
import { comingDay, inWords, openView, planTrip, stopList, stopTitles, stopWith } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** A Monday past any forecast, so that the demo's weather and times are the same on every run. */
const FAR = { startDate: comingDay(1, 120) };

const toastUndo = (page: Page) =>
  page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).last();

test('a new budget shows in the header', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('button', { name: /^Budget:/ }).click();
  await page.getByRole('textbox', { name: /^Trip budget/ }).fill('98765');
  await page.getByRole('button', { name: 'Save budget' }).click();
  await expect(page.getByRole('button', { name: /^Budget:/ })).toContainText('98,765');
});

test('dates, length, travel and stay of a planned trip can be changed', async ({ page }) => {
  await planTrip(page, FAR);
  const details = page.getByRole('button', { name: /^Trip details:/ });
  const stops = await stopTitles(page);
  const later = addDays(FAR.startDate, 7);
  const short = (date: string) => inWords(date, { month: 'short', day: 'numeric' });
  await details.click();
  const form = page.getByRole('dialog', { name: 'Trip details' });
  await form.getByRole('button', { name: 'Increase days' }).click();
  await form.getByLabel('Start date').fill(later);
  await form.getByLabel(/^Arrival time/).fill('23:10');
  await form.getByRole('combobox', { name: /^Hotel/ }).fill('Pantheon');
  await page
    .getByRole('option', { name: /^Pantheon/ })
    .first()
    .click();
  await expect(form.getByText('Day 4 will be added at the end, empty.')).toBeVisible();
  await form.getByRole('button', { name: 'Save details' }).click();

  await expect(details).toContainText(short(later));
  await expect(details).toContainText(short(addDays(later, 3)));
  await expect(stopList(page, 1)).toBeVisible();
  expect(await stopTitles(page)).toEqual(stops);
  const added = inWords(addDays(later, 3), { weekday: 'long', month: 'long', day: 'numeric' });
  await expect(page.getByRole('heading', { name: added })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Your stay: Pantheon/ })).toBeVisible();
  await expect(page.getByText(/you arrive by flight at 23:10/).first()).toBeVisible();

  await toastUndo(page).click();
  await expect(details).toContainText(short(FAR.startDate));
  await expect(details).toContainText(short(addDays(FAR.startDate, 2)));
});

test('what was paid takes the place of the estimate', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Budget');
  const totals = page.getByRole('region', { name: 'Totals' });
  await expect(totals).toContainText('Estimated cost');
  await page
    .getByRole('button', { name: /^Add paid amount for / })
    .first()
    .click();
  const paid = page.getByRole('textbox', { name: /^Paid for / });
  await paid.fill('4321');
  await paid.press('Enter');
  await expect(totals).toContainText('Paid and still expected');
  await expect(totals).toContainText('over budget');
  await toastUndo(page).click();
  await expect(totals).toContainText('Estimated cost');
});

test('health says what was checked, and checks again', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Health');
  await expect(page.getByText(/\d+ of \d+ stops matched to a sample place/)).toBeVisible();
  await page.getByRole('button', { name: 'Re-check now' }).click();
  await expect(page.getByText('Nothing changed since the previous check.')).toBeVisible();
});

test('a clash is fixed from the health panel and can be undone', async ({ page }) => {
  await planTrip(page, FAR);
  const [first = '', second = ''] = await stopTitles(page);
  // A long first visit runs into a stop that is locked in place.
  await page.getByRole('button', { name: `Lock ${second}`, exact: true }).click();
  await page.getByRole('button', { name: `Edit ${first}` }).click();
  const editor = page.getByRole('form', { name: `Edit ${first}` });
  await editor.getByLabel('Length').selectOption('240');
  await editor.getByRole('button', { name: 'Save' }).click();

  await openView(page, 'Health');
  const problems = page.getByRole('region', { name: 'To fix and check' });
  await expect(problems).toContainText(second);
  await problems.getByRole('button', { name: /^End .+ at \d\d:\d\d/ }).click();
  await expect(problems).toHaveCount(0);
  // The button is gone, so the keyboard is put on the new verdict.
  await expect(page.getByRole('region', { name: 'Summary' })).toBeFocused();
  await toastUndo(page).click();
  await expect(problems).toContainText(second);
});

test('a stop is swapped for an alternative and swapped back', async ({ page }) => {
  await planTrip(page, FAR);
  const before = await stopTitles(page);
  const target = await stopWith(page, 'Lock');
  await page.getByRole('button', { name: `More actions for ${target}` }).click();
  await page.getByRole('menuitem', { name: 'Find alternatives' }).click();
  const dialog = page.getByRole('dialog', { name: `Alternatives for ${target}` });
  await dialog
    .getByRole('button', { name: /^Swap in / })
    .first()
    .click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => stopTitles(page)).not.toContain(target);
  await toastUndo(page).click();
  await expect.poll(() => stopTitles(page)).toEqual(before);
});

test('a day in a poor order is reordered as previewed', async ({ page }) => {
  await planTrip(page, FAR);
  // Put a far stop early, so that there is something to gain.
  const stops = stopList(page, 1);
  await stops.getByRole('button', { name: 'Move Roman Forum up', exact: true }).click();
  await stops.getByRole('button', { name: 'Move Roman Forum up', exact: true }).click();
  const shuffled = await stopTitles(page);

  await page.getByRole('button', { name: 'Optimize day 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Optimize day 1' });
  await expect(dialog.getByText(/This order saves about .+ of walking\./)).toBeVisible();
  await expect(dialog.getByText('It would also cause problems')).toHaveCount(0);
  const suggested = await dialog
    .getByRole('list', { name: 'Suggested' })
    .getByRole('listitem')
    .allInnerTexts();
  await dialog.getByRole('button', { name: 'Apply new order' }).click();
  await expect(dialog).toHaveCount(0);

  // The plan now reads in the previewed order.
  await expect
    .poll(async () => (await stopTitles(page)).every((title, i) => suggested[i]?.includes(title) ?? false))
    .toBe(true);
  await toastUndo(page).click();
  await expect.poll(() => stopTitles(page)).toEqual(shuffled);
});

test('weather far ahead is labelled as typical, not as a forecast', async ({ page }) => {
  await planTrip(page, FAR);
  await page
    .getByRole('button', { name: /^Day 1 weather\. .*typical$/ })
    .first()
    .click();
  const card = page.getByRole('dialog', { name: 'Weather for day 1' });
  await expect(card).toContainText('Not a forecast');
});

test('a day can be re-planned, and the re-plan undone', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await page.getByRole('button', { name: 'Re-plan day 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Re-plan day 1' });
  await dialog.getByRole('textbox', { name: 'What should change?' }).fill('Slower pace, fewer stops');
  await dialog.getByRole('button', { name: 'Re-plan', exact: true }).click();
  await expect(dialog.getByText('Plan updated')).toBeVisible();
  await expect.poll(() => stopTitles(page)).not.toEqual(before);
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await expect(dialog.getByText('Undone. Your plan is as it was before.')).toBeVisible();
  await expect.poll(() => stopTitles(page)).toEqual(before);
});
