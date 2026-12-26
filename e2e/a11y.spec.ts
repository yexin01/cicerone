import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  firstStop,
  movedDown,
  openView,
  planTrip,
  settled,
  shareLink,
  stopTitles,
  stopWith,
  tabTo,
} from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

/** Serious and critical violations of WCAG 2.2 A and AA, one line each. */
async function violations(page: Page, where: string): Promise<string[]> {
  await settled(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({
      id: v.id,
      // A pin sits where its place is, so pins may crowd each other: the "essential" exception of
      // WCAG 2.5.8. Every pin's action is also on the stop list.
      nodes: v.id === 'target-size' ? v.nodes.filter((n) => !n.html.includes('trip-pin')) : v.nodes,
    }))
    .filter((v) => v.nodes.length > 0)
    .map(
      (v) =>
        `${where}: ${v.id} ${v.nodes.map((n) => n.html.replace(/ class="[^"]*"/g, '').slice(0, 200)).join(' | ')}`,
    );
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme, reducedMotion: 'reduce' });

    test('pages without a trip have no serious violations', async ({ page }) => {
      const found: string[] = [];
      for (const path of ['/', '/plan', '/trips', '/profile', '/import', '/trip/none', '/s#1.broken']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        found.push(...(await violations(page, path)));
      }
      expect(found).toEqual([]);
    });

    test('the trip and its pages have no serious violations', async ({ page, expectProblem }) => {
      test.slow();
      // The scanner itself tries to run inside the sandboxed frame of the live updates.
      expectProblem(/Blocked script execution in 'about:srcdoc'/);
      const trip = await planTrip(page);
      const found = await violations(page, 'trip');
      await page.getByRole('button', { name: /^Trip details:/ }).click();
      await expect(page.getByRole('dialog', { name: 'Trip details' })).toBeVisible();
      found.push(...(await violations(page, 'trip details')));
      await page.keyboard.press('Escape');
      for (const view of ['Chat', 'Brief', 'Health', 'Budget', 'Explore', 'Inbox']) {
        await openView(page, view);
        await expect(page.getByRole('complementary', { name: view })).toBeVisible();
        if (view === 'Brief') await expect(page.getByRole('region', { name: 'Live updates' })).toBeVisible();
        found.push(...(await violations(page, view)));
      }
      const link = await shareLink(page);
      for (const [path, where] of [
        [link, 'shared'],
        [`${trip}/print`, 'print'],
        [`${trip}/today`, 'today'],
        ['/trips', 'trips with one'],
      ] as const) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        found.push(...(await violations(page, where)));
      }
      expect(found).toEqual([]);
    });
  });
}

test('on a phone, what takes focus is not left behind the tab bar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/profile');
  // the footer is there before the page itself, which then pushes it down
  await expect(page.getByRole('heading', { level: 2, name: 'Data sources' })).toBeVisible();
  const link = page.getByRole('contentinfo').getByRole('link', { name: 'Data sources' });
  // where the bar covers it: a browser counts that as on screen and would not scroll to it
  await page.evaluate(`window.scrollBy(0,
    document.querySelector('footer a').getBoundingClientRect().top - (window.innerHeight - 40))`);
  await link.focus();
  const bar = (await page.getByRole('navigation', { name: 'Primary' }).boundingBox())!;
  const box = (await link.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y + 1);
});

test('in an import review, what takes focus is not left behind the pinned actions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/import');
  const names = Array.from({ length: 8 }, (_, i) => `- Trattoria ${i + 1}: lunch`);
  await page.getByRole('textbox', { name: 'Paste a link or some notes' }).fill(names.join('\n'));
  await page.getByRole('button', { name: 'Read it' }).click();
  const review = page.getByRole('region', { name: /^What was found/ });
  await review.getByRole('button', { name: 'Dismiss' }).focus();

  let checked = 0;
  for (let press = 0; press < 30; press += 1) {
    await page.keyboard.press('Tab');
    // an expression, not a function: the end-to-end files are typed without the browser's globals
    const gap = await page.evaluate<number | null>(`(() => {
      const element = document.activeElement;
      const card = element.closest('ul')?.closest('section');
      if (!card) return null;
      const actions = [...card.children].find((c) => getComputedStyle(c).position === 'sticky');
      return actions.getBoundingClientRect().top - element.getBoundingClientRect().bottom;
    })()`);
    if (gap === null) continue;
    checked += 1;
    expect(gap).toBeGreaterThanOrEqual(-1);
  }
  expect(checked).toBeGreaterThan(10);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('focus can move into a view the moment it opens', async ({ page }) => {
    await planTrip(page);
    const title = await firstStop(page);
    // The chat has been opened before and is now behind another view.
    await openView(page, 'Chat');
    await openView(page, 'Budget');
    await page.getByRole('button', { name: `More actions for ${title}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Ask Cicerone' }).click();
    await expect(page.getByRole('textbox', { name: 'Message Cicerone' })).toBeFocused();
  });
});

test('plan, reorder and undo with the keyboard alone', async ({ page }) => {
  await page.goto('/');
  await tabTo(page, page.getByRole('main').getByRole('link', { name: 'Plan a trip' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Plan your trip' })).toBeFocused();

  await tabTo(page, page.getByRole('combobox', { name: 'Destination' }));
  await page.keyboard.type('Rome');
  await expect(page.getByRole('option', { name: /Rome/ }).first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('button', { name: 'Plan my trip' }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/trip\//);

  await expect(page.getByRole('list', { name: 'Day 1 stops' })).toBeVisible();
  const before = await stopTitles(page);
  const title = await stopWith(page, 'Move');
  const moveDown = page.getByRole('button', { name: `Move ${title} down`, exact: true });
  await tabTo(page, moveDown);
  await page.keyboard.press('Enter');
  await expect.poll(() => stopTitles(page)).toEqual(movedDown(before, title));
  // Focus stays with the stop that moved.
  await expect(moveDown).toBeFocused();

  // Undo sits above the plan.
  await tabTo(page, page.getByRole('button', { name: 'Undo', exact: true }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => stopTitles(page)).toEqual(before);
});
