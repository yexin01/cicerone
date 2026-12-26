import { comingDay, flightTo, openView, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('asks for a destination before planning', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await expect(page.getByRole('alert')).toContainText('Say where you want to go.');
  await expect(page).toHaveURL(/\/plan$/);
});

test('plans the number of days that was asked for', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Lisbon');
  await page
    .getByRole('option', { name: /Lisbon/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Decrease days' }).click();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(stopList(page, 2)).toBeVisible();
  await expect(stopList(page, 3)).toHaveCount(0);
});

test('keeps a finished plan when the traveler has walked away', async ({ page }) => {
  // Hold the answer back long enough to leave before it arrives.
  await page.route('**/api/trips/generate', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('option', { name: /Rome/ }).first().click();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My trips' }).click();

  await expect(page.getByText('Your trip is ready')).toBeVisible();
  await expect(page).toHaveURL(/\/trips$/);
  await expect(page.getByRole('list', { name: 'Your trips' }).getByRole('listitem')).toHaveCount(1);
});

test('keeps what was typed through a reload', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Kyoto');
  await page.getByRole('textbox', { name: 'Budget for everyone' }).fill('1,200');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Kyoto');
  await expect(page.getByRole('textbox', { name: 'Budget for everyone' })).toHaveValue('1,200');
});

test('a start date can be typed', async ({ page }) => {
  const year = new Date().getFullYear() + 1;
  await page.goto('/plan');
  const date = page.getByLabel('Start date');
  await date.focus();
  // month, day, year: with a leading zero each part is briefly no date at all
  await page.keyboard.type(`0602${year}`, { delay: 20 });
  await expect(date).toHaveValue(`${year}-06-02`);
  await expect(page.getByText(new RegExp(`Jun 2 – .*Jun 4, ${year}`)).first()).toBeVisible();

  // changing only the month leaves the rest as it was
  await date.blur();
  await date.focus();
  await page.keyboard.type('09', { delay: 20 });
  await expect(date).toHaveValue(`${year}-09-02`);
});

test('a time that is only half typed is not left out in silence', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('button', { name: /Getting there and away/ }).click();
  const time = page.getByLabel('Arrival time');
  await time.focus();
  await page.keyboard.type('9');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await expect(time).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Plan your trip' })).toBeVisible();

  await page.keyboard.type('0905A');
  await expect(time).toHaveValue('09:05');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);
});

test('on a phone, what takes focus is not left behind the pinned button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/plan');
  await page.getByRole('button', { name: /^Must-sees/ }).click();
  await page.getByRole('combobox', { name: 'Destination' }).focus();
  let checked = 0;
  for (let press = 0; press < 60; press += 1) {
    await page.keyboard.press('Tab');
    // an expression, not a function: the end-to-end files are typed without the browser's globals
    const gap = await page.evaluate<number | null>(`(() => {
      const bar = document.querySelector('[data-pinned-button]');
      const element = document.activeElement;
      if (!element.closest('form') || bar.contains(element)) return null;
      return bar.getBoundingClientRect().top - element.getBoundingClientRect().bottom;
    })()`);
    if (gap === null) continue;
    checked += 1;
    expect(gap).toBeGreaterThanOrEqual(0);
  }
  expect(checked).toBeGreaterThan(20);
});

test('planning can be cancelled without losing anything', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/trips/generate', async (route) => {
    await held;
    await route.abort('aborted');
  });
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Planning Rome' })).toBeFocused();
  await expect(page.getByRole('list', { name: 'Planning steps' })).toBeVisible();

  await page.getByRole('button', { name: 'Cancel' }).click();
  release();
  await expect(page.getByText('Planning cancelled.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Rome');
});

test('a plan that fails can be tried again as it was', async ({ page }) => {
  const message = 'The model did not answer.';
  const failure = { type: 'error', code: 'upstream_error', message, retryable: true };
  await page.route(
    '**/api/trips/generate',
    (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(failure)}\n\n` }),
    { times: 1 },
  );
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await expect(page.getByRole('alert')).toContainText('The model did not answer.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(page.getByRole('region', { name: 'What Cicerone did' })).toBeVisible();
  await expect(stopList(page, 1)).toBeVisible();
});

test('what was saved for later can be put into the next plan', async ({ page }) => {
  await page.goto('/import');
  await page
    .getByRole('textbox', { name: 'Paste a link or some notes' })
    .fill('- Bar Luce: espresso at the counter\n- Forte Sconosciuto');
  await page.getByRole('button', { name: 'Read it' }).click();
  await page.getByRole('button', { name: 'Keep for later' }).click();
  await expect(page.getByRole('region', { name: 'Saved for later' })).toBeVisible();

  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('button', { name: /Must-sees and saved places/ }).click();
  const place = page.getByRole('checkbox', { name: 'Forte Sconosciuto' });
  await expect(place).toHaveAccessibleDescription('saved for later');
  await place.check();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);

  await openView(page, 'Inbox');
  const saved = page.getByRole('region', { name: 'Saved for this trip' });
  await expect(saved.getByRole('listitem')).toHaveCount(1);
  await expect(saved).toContainText('Forte Sconosciuto');
});

test('a booking fills in the journey before there is a trip', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('button', { name: /Getting there and away/ }).click();
  await page.getByRole('button', { name: 'Import a booking' }).click();
  await page.getByRole('textbox', { name: 'Confirmation text' }).fill(flightTo(comingDay(2, 100)));
  await page.getByRole('button', { name: 'Read booking' }).click();
  const review = page.getByRole('dialog', { name: 'Check what was found' });
  await review.getByRole('button', { name: 'Use these details' }).click();

  await expect(review).toBeHidden();
  await expect(page.getByLabel('Arrival time')).toHaveValue('08:05');
  await expect(page.getByRole('button', { name: 'Import a booking' })).toBeFocused();
});
