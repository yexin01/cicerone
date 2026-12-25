import type { Page } from '@playwright/test';
import { planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** Plans a trip and goes to the list; resolves with the trip's name. */
async function plannedTrip(page: Page, options: { startDate?: string } = {}): Promise<string> {
  await planTrip(page, options);
  const name = await page.getByRole('heading', { level: 1 }).innerText();
  await page.goto('/trips');
  return name;
}

async function act(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

test('a deleted trip can be brought back', async ({ page }) => {
  const name = await plannedTrip(page);
  await act(page, name, 'Delete');
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name, exact: true })).toBeFocused();

  await page.reload();
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
});

test('a trip can be renamed and duplicated', async ({ page }) => {
  const name = await plannedTrip(page);
  await act(page, name, 'Rename');
  await page.getByRole('textbox', { name: 'Trip name' }).fill('Honeymoon');
  await page.getByRole('button', { name: 'Save name' }).click();
  await act(page, 'Honeymoon', 'Duplicate');
  await expect(page.getByRole('link', { name: 'Honeymoon (copy)', exact: true })).toBeFocused();

  await page.reload();
  await expect(page.getByRole('link', { name: /^Honeymoon/ })).toHaveCount(2);
});

test('a backup file brings trips back', async ({ page }) => {
  const name = await plannedTrip(page);
  await page.getByRole('button', { name: 'Backup', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download a backup' }).click();
  const file = await (await download).path();

  await act(page, name, 'Delete');
  await expect(page.getByText('No trips yet')).toBeVisible();
  await page.getByLabel('Backup file').setInputFiles(file);
  await expect(page.getByText('Restored 1 trip')).toBeVisible();

  await page.getByRole('link', { name, exact: true }).click();
  await expect(stopList(page, 1)).toBeVisible();
});

test('a trip under way leads to its Today view', async ({ page }) => {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const name = await plannedTrip(page, { startDate: yesterday });
  await expect(page.getByRole('list', { name: 'Your trips, happening now' })).toBeVisible();
  await page.getByRole('link', { name: `Today on ${name}` }).click();
  await expect(page).toHaveURL(/\/trip\/[^/]+\/today$/);
});

test('a phone says demo mode on the trip itself, in full', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await planTrip(page);
  const facts = page.getByText(/· Demo mode$/);
  await expect(facts).toBeVisible();
  // an expression, not a function: the end-to-end files are typed without the browser's globals
  const clipped = await page.evaluate<boolean>(`(() => {
    const line = [...document.querySelectorAll('p')].find((p) => p.textContent.endsWith('Demo mode'));
    return line.scrollWidth > line.clientWidth;
  })()`);
  expect(clipped).toBe(false);
});

test('an unknown trip has a way forward', async ({ page }) => {
  await page.goto('/trip/no-such-trip');
  await expect(page.getByRole('heading', { level: 1, name: 'We could not find that trip' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'My trips' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My trips' })).toBeVisible();
});

// Toasts move into an open dialog; a transform left on it by its entrance would trap them there.
test('a notice keeps to its corner while a dialog is open', async ({ page }) => {
  const name = await plannedTrip(page);
  await act(page, name, 'Duplicate');
  await act(page, `${name} (copy)`, 'Delete');
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await act(page, name, 'Rename');
  await expect(page.getByRole('dialog')).toBeVisible();

  const width = page.viewportSize()?.width ?? 0;
  await expect
    .poll(async () => {
      const box = await undo.boundingBox();
      return box ? width - (box.x + box.width) : width;
    })
    .toBeLessThan(120);
});
