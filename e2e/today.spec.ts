import type { Page } from '@playwright/test';
import { planTrip, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/**
 * A trip to Rome that starts today as far as the browser can tell, at 08:00 or 09:00 there, so
 * that the whole first day is still ahead whenever the test runs.
 */
async function tripStartingThisMorning(page: Page): Promise<{ url: string; titles: string[] }> {
  const date = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await page.clock.setFixedTime(new Date(`${date}T07:00:00Z`));
  const url = await planTrip(page, { startDate: date });
  const titles = await stopTitles(page);
  await page.getByRole('link', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  return { url, titles };
}

const todaysPlan = (page: Page) => page.getByRole('region', { name: "Today's plan" });

test('a trip under way has a Today page', async ({ page }) => {
  const { titles } = await tripStartingThisMorning(page);
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible();
  const next = page.getByRole('region', { name: 'Next' });
  await expect(next.getByRole('link', { name: /Directions/ })).toHaveAttribute('rel', /noopener/);
  for (const title of titles) await expect(todaysPlan(page).getByText(title).first()).toBeVisible();
});

test('a later trip counts down', async ({ page }) => {
  await planTrip(page);
  await page.goto(`${page.url()}/today`);
  await expect(page.getByText(/Your trip starts in \d+ days?/)).toBeVisible();
});

test('running late re-times the day, and can be undone', async ({ page }) => {
  await tripStartingThisMorning(page);
  const before = await todaysPlan(page).getByRole('listitem').allInnerTexts();

  await page.getByRole('button', { name: 'Running late or changed plans' }).click();
  const sheet = page.getByRole('dialog', { name: 'Change of plans' });
  // Late enough that the gaps of no plan absorb it, whatever is open on the day the test runs.
  await sheet.getByRole('spinbutton', { name: 'Minutes late' }).fill('240');
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('heading', { name: 'New times' })).toBeVisible();

  // Whatever no longer fits has to be decided before anything changes.
  const apply = sheet.getByRole('button', { name: 'Apply new times' });
  for (const group of await sheet.getByRole('radiogroup', { name: /^What to do with/ }).all()) {
    if ((await group.getByRole('radio', { checked: true }).count()) === 0) {
      await group.getByRole('radio').last().click();
    }
  }
  await expect(apply).not.toHaveAttribute('aria-disabled', 'true');
  await apply.click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => todaysPlan(page).getByRole('listitem').allInnerTexts()).not.toEqual(before);

  await page.getByRole('button', { name: 'Undo change' }).click();
  await expect.poll(() => todaysPlan(page).getByRole('listitem').allInnerTexts()).toEqual(before);
});

test('what is ticked off is still ticked after a reload, and the day reads offline', async ({
  page,
  expectProblem,
}) => {
  const { titles } = await tripStartingThisMorning(page);
  const first = todaysPlan(page).getByRole('button', { name: `Done: ${titles[0]}`, exact: true });
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(first).toHaveAttribute('aria-pressed', 'true');

  // Fonts not yet needed cannot be fetched once the connection is gone.
  expectProblem(/ERR_INTERNET_DISCONNECTED/);
  await page.context().setOffline(true);
  await expect(page.getByText(/^Offline: your plan/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Next' })).toBeVisible();
  await expect(todaysPlan(page).getByText(titles[1]!).first()).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a message leaves the buttons of a sheet free', async ({ page }) => {
    await tripStartingThisMorning(page);
    await todaysPlan(page)
      .getByRole('button', { name: /^Skip / })
      .last()
      .click();
    await page.getByRole('button', { name: "I'm done for today" }).click();
    const move = page.getByRole('dialog').getByRole('button', { name: /^Move/ });
    const message = page.getByRole('listitem').filter({ hasText: 'Skipped' });
    await expect
      .poll(async () => {
        const [box, button] = [await message.boundingBox(), await move.boundingBox()];
        return box !== null && button !== null && box.y + box.height <= button.y;
      })
      .toBe(true);
  });
});

test.describe('installed', () => {
  test.use({ serviceWorkers: 'allow' });

  test('Today opens from the device alone, with no connection at all', async ({ page, expectProblem }) => {
    const { titles } = await tripStartingThisMorning(page);
    const today = page.url();
    await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
    // The first visit is not yet controlled by the worker.
    await page.reload();
    await expect(page.getByRole('region', { name: 'Next' })).toBeVisible();

    expectProblem(/ERR_INTERNET_DISCONNECTED/);
    await page.context().setOffline(true);
    await page.goto(today);
    await expect(page.getByText(/^Offline: your plan/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Next' })).toBeVisible();
    for (const title of titles) await expect(todaysPlan(page).getByText(title).first()).toBeVisible();
  });
});
