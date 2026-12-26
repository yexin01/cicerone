import type { Page } from '@playwright/test';
import { comingDay, planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** The smallest phone the app is laid out for. */
test.use({ viewport: { width: 320, height: 640 } });

const DATE = comingDay(2, 120);
const LONG = 'Supercalifragilisticexpialidocious'.repeat(3);

const stop = (id: string, time: string, title: string) => ({
  id,
  time,
  title,
  description: '',
  location: LONG,
  type: 'culture',
  durationMinutes: 60,
  estimatedCost: 9_000_000,
  isLocked: false,
  feedback: 'neutral',
});

/** A trip whose names have nowhere to break and whose sums run to eight figures. */
const BACKUP = JSON.stringify([
  {
    id: 'narrow',
    destination: 'Florence',
    title: LONG,
    currency: 'EUR',
    totalBudget: 99_999_999,
    timeZone: 'UTC',
    logistics: {
      arrival: { type: 'flight', location: LONG, time: '08:00' },
      departure: { type: 'flight', location: '', time: '' },
      accommodation: { name: LONG, address: LONG },
    },
    days: [
      {
        date: DATE,
        dayNumber: 1,
        activities: [stop('a', '09:00', LONG), stop('b', '11:00', 'Duomo'), stop('c', '13:00', LONG)],
      },
    ],
  },
]);

const sideways = (page: Page) =>
  page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth');

/** Brings that trip in, on the day it takes place. */
async function restore(page: Page): Promise<void> {
  await page.clock.setFixedTime(new Date(`${DATE}T09:30:00Z`));
  await page.goto('/trips');
  await page
    .getByLabel('Backup file')
    .setInputFiles({ name: 'trips.json', mimeType: 'application/json', buffer: Buffer.from(BACKUP) });
  await expect(page.getByText('Restored 1 trip')).toBeVisible();
}

test('long names and large sums leave every control on the screen', async ({ page, expectProblem }) => {
  // opening hours of places the demo data does not know
  expectProblem(/status of 404/);
  await restore(page);
  expect(await sideways(page)).toBe(0);

  await page.goto('/trip/narrow');
  await expect(page.getByRole('button', { name: /^Trip health/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: /^Budget:/ })).toBeInViewport({ ratio: 1 });
  expect(await sideways(page)).toBe(0);

  await page.goto('/trip/narrow/today');
  const next = page.getByRole('region', { name: 'Next' });
  await expect(next.getByRole('button', { name: /^Details for/ })).toBeVisible();
  expect(await sideways(page)).toBe(0);
});

test('a phone held sideways leaves room to read the plan', async ({ page }) => {
  await planTrip(page);
  await page.setViewportSize({ width: 667, height: 375 });
  const days = page.getByRole('group', { name: 'Days shown' });
  await expect(days).toBeInViewport();
  // again if the list was still being put together
  await expect(async () => {
    await stopList(page, 1).getByRole('heading', { level: 3 }).last().scrollIntoViewIfNeeded();
    await expect(days).not.toBeInViewport({ timeout: 1000 });
  }).toPass();
});

test('text at twice its size leaves the actions of a trip on the screen', async ({ page, expectProblem }) => {
  expectProblem(/status of 404/);
  await page.setViewportSize({ width: 390, height: 844 });
  await restore(page);
  await page.goto('/trip/narrow');
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expect(page.getByRole('link', { name: 'Today', exact: true })).toBeInViewport({ ratio: 1 });
  for (const name of ['Share', 'Export']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
});
