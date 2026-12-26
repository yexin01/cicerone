import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ask, planTrip, shareLink } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a preference is remembered only after a yes', async ({ page }) => {
  await planTrip(page);
  await ask(page, 'I am vegetarian');
  const remember = page.getByRole('button', { name: /^Remember: .*vegetarian/i });
  await expect(remember).toBeVisible();
  await remember.click();
  await expect(remember).toHaveCount(0);

  await page.goto('/profile');
  await expect(page.getByRole('button', { name: /^Forget: .*vegetarian/i })).toBeVisible();
});

test.describe('on a first visit', () => {
  test.use({ firstVisit: true });

  const welcome = (page: Page) => page.getByRole('dialog', { name: 'Welcome to Cicerone' });

  const serious = async (page: Page) =>
    (await new AxeBuilder({ page }).include('dialog').analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`);

  test('a few choices become a profile the first plan uses', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(welcome(page)).toBeVisible();
    expect(await serious(page)).toEqual([]);
    // the keyboard is already on the way forward
    await expect(page.getByRole('button', { name: 'Start' })).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Your travel taste' });
    for (let question = 1; question <= 8; question += 1) {
      await expect(dialog.getByText(`Question ${question} of 11`)).toBeVisible();
      await dialog.locator('button[aria-pressed]').first().click();
    }
    expect(await serious(page)).toEqual([]);
    await dialog.getByRole('radio', { name: 'Relaxed' }).check();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('button', { name: 'Vegetarian' }).click();
    expect(await serious(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Save and finish' }).click();
    await expect(dialog.getByRole('heading', { name: 'Here is how Cicerone sees you' })).toBeVisible();
    await expect(dialog.getByText('Relaxed pace')).toBeVisible();
    await dialog.getByRole('button', { name: 'Plan my first trip' }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Plan your trip' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Relaxed' })).toBeChecked();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Escape skips it, and it does not come back', async ({ page }) => {
    await page.goto('/');
    await expect(welcome(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(welcome(page)).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('on a phone its last message does not cover the button that plans', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await welcome(page).getByRole('button', { name: 'Skip for now' }).click();
    await page.getByRole('link', { name: 'Plan a trip' }).click();
    const message = page.getByRole('listitem').filter({ hasText: /^Setup skipped/ });
    const plan = page.getByRole('button', { name: 'Plan my trip' });
    await expect(message).toBeVisible();
    await expect(plan).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [above, below] = await Promise.all([message.boundingBox(), plan.boundingBox()]);
        return !!above && !!below && above.y + above.height <= below.y;
      })
      .toBe(true);
  });

  test('a shared trip opens without being interrupted', async ({ page, newTraveler }) => {
    await planTrip(page);
    const link = await shareLink(page);

    const friend = await newTraveler();
    await friend.goto(link);
    await expect(friend.getByRole('button', { name: 'Save a copy to my trips' })).toBeVisible();
    await expect(friend.getByRole('dialog')).toHaveCount(0);
  });
});
