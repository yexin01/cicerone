import { planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('the start page leads back to a planned trip', async ({ page }) => {
  const trip = await planTrip(page);
  const name = await page.getByRole('heading', { level: 1 }).innerText();
  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name }).click();
  await expect(page).toHaveURL(trip);
});

test('a described trip arrives in the planner, ready to plan', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'In your own words' }).fill('4 days in Lisbon, we love food');
  await page.getByRole('button', { name: 'Fill in my trip' }).click();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Lisbon');
  await expect(page.getByRole('button', { name: 'Food & Dining' })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(stopList(page, 4)).toBeVisible();
});

test('a destination idea opens the planner with it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Food and wine' }).click();
  await page.getByRole('button', { name: 'Show me ideas' }).click();
  const ideas = page.getByRole('list', { name: 'Destination ideas' }).getByRole('heading', { level: 3 });
  await expect(ideas.first()).toBeVisible();
  const seen = await ideas.allInnerTexts();

  await page.getByRole('button', { name: 'Show me different ones' }).click();
  await expect(ideas.first()).not.toHaveText(seen[0] ?? '');
  const chosen = await ideas.first().innerText();
  await page
    .getByRole('button', { name: /^Plan this trip:/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue(chosen);
});

test('the demo has a sample trip to look around in', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open a sample trip' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(page.getByRole('heading', { level: 1, name: /^Sample trip:/ })).toBeVisible();
  await expect(stopList(page, 1)).toBeVisible();
});

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true });

  test('the start page, the planner and the trips fit the screen', async ({ page }) => {
    for (const path of ['/', '/plan', '/trips']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // the page's own content: the header is the shell's
      const past = await page.evaluate<number>(`Math.max(0, ...[...document.querySelectorAll('main *')]
        .filter((e) => e instanceof HTMLElement && !e.closest('.sr-only'))
        .map((e) => Math.round(e.getBoundingClientRect().right) - document.documentElement.clientWidth))`);
      expect(past, path).toBe(0);
    }
  });
});
