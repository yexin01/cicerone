/*
 * Plan, rearrange, ask for a change, share, open as someone else, save a copy.
 *
 * Accessible names this path relies on (keep them, or change this file with them):
 * - heading 1 "Plan a trip you can actually take"; link "Plan a trip" in main
 * - combobox "Destination" and its options; button "Plan my trip"
 * - list "Day N stops" whose items hold a level 3 heading with the stop title
 * - buttons "Move <title> down", "Undo", "Share", "Save a copy to my trips"
 * - navigation "Trip views" with buttons starting "Chat"
 * - textbox "Message Cicerone"; button "Send message"
 * - article "Suggested change: <summary>" with buttons starting "Apply" and "Dismiss"
 * - dialog "Share this trip" with textbox "Share link" and button "Close"
 * - the trip name as heading 1 of the trip and of the shared page, and as its link in "My trips"
 */

import { ask, movedDown, proposal, shareLink, stopList, stopTitles, stopWith } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('plan, rearrange, ask for a change, share and save a copy', async ({ page, newTraveler }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Plan a trip you can actually take' }),
  ).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Plan a trip' }).click();

  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('option', { name: /Rome/ }).first().click();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(stopList(page, 1)).toBeVisible();
  await expect(stopList(page, 2)).toBeVisible();

  const planned = await stopTitles(page);
  expect(planned.length).toBeGreaterThan(1);
  const target = await stopWith(page, 'Move');

  await page.getByRole('button', { name: `Move ${target} down`, exact: true }).click();
  await expect.poll(() => stopTitles(page)).toEqual(movedDown(planned, target));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => stopTitles(page)).toEqual(planned);

  await ask(page, `Replace ${target} with a coffee place`);
  await expect(proposal(page)).toBeVisible();
  // Nothing changes until it is applied.
  expect(await stopTitles(page)).toEqual(planned);
  await proposal(page)
    .getByRole('button', { name: /^Apply/ })
    .click();
  await expect.poll(() => stopTitles(page)).not.toContain(target);
  const changed = await stopTitles(page);

  const tripName = await page.getByRole('heading', { level: 1 }).innerText();
  const link = await shareLink(page);

  const friend = await newTraveler();
  await friend.goto(link);
  await expect(friend.getByRole('heading', { level: 1, name: tripName })).toBeVisible();
  await expect.poll(() => stopTitles(friend)).toEqual(changed);
  await expect(friend.getByRole('button', { name: /^(Remove|Move|Lock) / })).toHaveCount(0);

  await friend.getByRole('button', { name: 'Save a copy to my trips' }).click();
  await friend.waitForURL(/\/trip\//);
  await expect(friend.getByRole('button', { name: `Move ${changed[0]} down`, exact: true })).toBeEnabled();
  await friend.goto('/trips');
  await expect(friend.getByRole('link', { name: tripName, exact: true })).toBeVisible();
});
