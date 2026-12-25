import { ask, firstStop, openView, planTrip, proposal, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a dismissed suggestion changes nothing', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await ask(page, `Remove ${await firstStop(page)}`);
  await proposal(page)
    .getByRole('button', { name: /^Dismiss/ })
    .click();
  await expect(proposal(page)).toContainText('Dismissed');
  expect(await stopTitles(page)).toEqual(before);
});

test('a stop can be handed to the assistant, and the talk is not stored', async ({ page }) => {
  await planTrip(page);
  const title = await firstStop(page);
  await page.getByRole('button', { name: `More actions for ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Ask Cicerone' }).click();
  const box = page.getByRole('textbox', { name: 'Message Cicerone' });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(`About ${title}: `);

  await box.fill('Please find coffee, this sentence is private');
  await box.press('Enter');
  await expect(page.getByRole('listitem', { name: 'Cicerone' }).getByRole('article').first()).toBeVisible();
  const stored = await page.evaluate<string>('JSON.stringify(window.localStorage)');
  expect(stored).not.toContain('this sentence is private');

  await openView(page, 'Budget');
  await openView(page, 'Chat');
  await expect(page.getByRole('listitem', { name: 'You' })).toBeVisible();
});
