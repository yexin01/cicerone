/**
 * What visitors really use: a model key and open map data, no demo mode. The app's own providers run
 * here against a stand-in for the internet (live/internet.ts).
 */
import { rmSync, writeFileSync } from 'node:fs';
import { MODEL_CHAINS } from '../server/providers/llm/models.ts';
import { faultsFile } from './live/faults.ts';
import { ask, comingDay, planTrip, proposal, stopList, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

// one server, whose faults are switched on and off
test.describe.configure({ mode: 'serial' });

const breakThings = (faults: Record<string, 'down' | 'busy'>) =>
  writeFileSync(faultsFile, JSON.stringify(faults));
const repairEverything = () => rmSync(faultsFile, { force: true });
test.beforeEach(repairEverything);
test.afterAll(repairEverything);

test('plans a trip of real places and changes it in the chat', async ({ page }) => {
  // a Wednesday: with more closed than this, the stand-in model makes places up that no map has
  await planTrip(page, { destination: 'Lisbon', days: 2, startDate: comingDay(3, 14) });
  await expect(page.getByRole('button', { name: 'Demo mode' })).toBeHidden();
  await expect(page.getByText(/^(\d+) of \1 stops matched to real places\.$/)).toBeVisible();
  await expect(
    stopList(page, 1)
      .getByText(/^Verified/)
      .first(),
  ).toBeVisible();

  const before = await stopTitles(page);
  await ask(page, 'Make day 1 lighter');
  await proposal(page)
    .getByRole('button', { name: /^Apply/ })
    .click();
  await expect.poll(async () => (await stopTitles(page)).length).toBeLessThan(before.length);

  // a picture of the city, with the credit it may be shown under
  await page.goto('/trips');
  await expect(page.getByRole('link', { name: /^Wikimedia Commons/ })).toHaveAttribute(
    'href',
    'https://commons.wikimedia.org/wiki/File:Lisbon.jpg',
  );
  const loaded = page.locator('li img[src*="/960px-Lisbon.jpg"]');
  await expect(loaded).toBeVisible();
  await expect(loaded).toHaveJSProperty('complete', true);
});

test('turns to another model when the best one is overloaded', async ({ page }) => {
  breakThings({ [MODEL_CHAINS.smart[0] ?? '']: 'busy' });
  await planTrip(page, { destination: 'Porto', days: 1 });
});

test('hands over a plan that says it is unchecked when no map service answers', async ({
  page,
  expectProblem,
}) => {
  expectProblem(/\/api\/trips\/verify/); // the trip page tries again, and is told the same
  breakThings({
    'photon.komoot.io': 'down',
    'nominatim.openstreetmap.org': 'busy',
    'routing.openstreetmap.de': 'down',
  });
  await planTrip(page, { destination: 'Rome', days: 2 });
  await expect(page.getByText(/^0 of \d+ stops matched to real places\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Places not checked' })).toBeVisible();
});
