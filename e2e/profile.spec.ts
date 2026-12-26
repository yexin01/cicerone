import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('travel style is kept and used for the next plan', async ({ page }) => {
  await page.goto('/profile');
  await page.getByRole('radio', { name: 'Relaxed' }).click();
  await page.getByRole('button', { name: 'Art & Museums' }).click();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Relaxed' })).toBeChecked();

  await page.goto('/plan');
  await expect(page.getByRole('radio', { name: 'Relaxed' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Art & Museums' })).toHaveAttribute('aria-pressed', 'true');
});

async function download(page: Page, name: string): Promise<string> {
  const started = page.waitForEvent('download');
  await page.getByRole('button', { name }).click();
  return readFile(await (await started).path(), 'utf8');
}

test('what Cicerone knows can be seen, downloaded, deleted and brought back', async ({ page }) => {
  await page.goto('/profile');
  await page.getByRole('textbox', { name: 'Your name' }).fill('Sam');
  await page.getByRole('combobox', { name: 'Home city' }).fill('Lisb');
  await page
    .getByRole('option', { name: /Lisbon/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Vegetarian' }).click();
  await page.getByRole('textbox', { name: 'Add something to remember' }).fill('Loves a long lunch outdoors');
  await page.getByRole('button', { name: 'Add memory' }).click();
  await expect(page.getByText('All changes saved on this device')).toBeVisible();

  await page.getByRole('button', { name: 'What the planner is told' }).click();
  const told = page.getByLabel('Text sent about you');
  await expect(told).toContainText('vegetarian');
  await expect(told).toContainText('Loves a long lunch outdoors');

  const file: unknown = JSON.parse(await download(page, 'JSON file'));
  expect(file).toMatchObject({ profile: { displayName: 'Sam', preferences: { dietary: ['vegetarian'] } } });
  expect(await download(page, 'Readable document')).toContain('Loves a long lunch outdoors');

  await page.getByRole('button', { name: 'Delete everything Cicerone knows about me' }).click();
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: 'Home city' })).toHaveValue('');
  await expect(page.getByRole('button', { name: /^Forget:/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo delete' }).click();
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Sam');
  await expect(page.getByRole('combobox', { name: 'Home city' })).toHaveValue(/Lisbon/);
  await expect(page.getByRole('button', { name: 'Forget: Loves a long lunch outdoors' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Sam');
});

test('the credits are one link away from any page', async ({ page }) => {
  await page.goto('/trips');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Data sources' }).click();
  const sources = page.getByRole('region', { name: 'Data sources' });
  await expect(sources).toBeFocused();
  await expect(sources.getByRole('heading', { name: 'Data sources' })).toBeInViewport();
  await expect(sources.getByRole('link', { name: /OpenStreetMap/ })).toBeVisible();
});

test('likes add up to a suggestion, shown quietly on the trip', async ({ page }) => {
  test.slow();
  await planTrip(page);
  for (const day of [1, 2]) {
    for (const like of await stopList(page, day)
      .getByRole('button', { name: /^Like / })
      .all())
      await like.click();
  }

  // the learner waits for the likes to settle before it sends them
  await expect(page.getByRole('button', { name: 'Review' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^Cicerone noticed .+ about how you travel$/).first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Review' }).click();
  const remember = page.getByRole('button', { name: /^Remember: / }).first();
  const text = ((await remember.getAttribute('aria-label')) ?? '').replace('Remember: ', '');
  await remember.click();

  await page.goto('/profile');
  await expect(page.getByRole('button', { name: `Forget: ${text}` })).toBeVisible();
});
