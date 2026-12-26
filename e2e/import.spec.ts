import { deflateSync } from 'node:zlib';
import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { addDays } from '../shared/engine/index.ts';
import { comingDay, flightTo, inWords, openView, planTrip, settled, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const GUIDE = 'https://example.com/rome-guide';
const LANDING = comingDay(2, 100);

const box = (page: Page) => page.getByRole('textbox', { name: 'Paste a link or some notes' });
const found = (page: Page) => page.getByRole('region', { name: /^What was found/ });

async function read(page: Page, input: string): Promise<void> {
  await box(page).fill(input);
  await page.getByRole('button', { name: 'Read it' }).click();
  await expect(found(page)).toBeVisible();
}

test('places from a note can be saved to the trip', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Inbox');
  await read(page, '- Bar Luce: espresso at the counter\n- Forte Sconosciuto');
  await page.getByRole('button', { name: 'Save to wishlist' }).click();
  const saved = page.getByRole('region', { name: 'Saved for this trip' });
  await expect(saved.getByRole('listitem')).toHaveCount(2);

  // the one in the message, not the arrow in the trip's header
  await page.getByRole('button', { name: 'Undo', exact: true }).filter({ hasText: 'Undo' }).click();
  await expect(saved).toBeHidden();
  await expect(found(page)).toBeVisible();
});

test('a link is reviewed, a place matched by hand and put on a day', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Inbox');
  await read(page, GUIDE);
  const card = found(page);
  // what the plan already has is said, and left unticked
  await expect(card.getByText(/In your plan, day/).first()).toBeVisible();
  await expect(card.getByRole('link', { name: /Open the source/ })).toHaveAttribute('href', GUIDE);

  await card.getByRole('button', { name: 'Find on the map: Orange Garden' }).click();
  await card.getByRole('option', { name: /Orange Garden/ }).click();
  await expect(card.getByRole('button', { name: /^Find on the map/ })).toBeHidden();

  await card.getByRole('button', { name: 'Add to itinerary' }).click();
  await page.getByRole('menuitem', { name: /^Day 2/ }).click();
  await expect(stopList(page, 2).getByRole('heading', { name: 'Orange Garden' })).toBeVisible();
});

test('what is shared waits on the device until it is moved into a trip', async ({ page }) => {
  await page.goto(`/import?title=Rome&url=${encodeURIComponent(GUIDE)}`);
  await page.getByRole('button', { name: 'Find the places' }).click();
  await expect(found(page)).toBeVisible();
  await page.getByRole('button', { name: 'Keep for later' }).click();
  const later = page.getByRole('region', { name: 'Saved for later' });
  await expect(later.getByRole('listitem').first()).toBeVisible();

  // the address is cleared, so reloading does not read it a second time
  await expect(page).toHaveURL(/\/import$/);
  await page.reload();
  await expect(later.getByRole('listitem').first()).toBeVisible();
  await expect(found(page)).toBeHidden();

  await planTrip(page);
  await page.goto('/import');
  await later.getByRole('button', { name: /^Move to a trip/ }).click();
  await page.getByRole('menuitem').first().click();
  await expect(later).toBeHidden();
  await page.goBack();
  await openView(page, 'Inbox');
  await expect(page.getByRole('region', { name: 'Saved for this trip' }).getByRole('listitem')).toHaveCount(
    5,
  );
});

test('a booking is checked and then fills in the trip', async ({ page }) => {
  await planTrip(page, { startDate: LANDING });
  await openView(page, 'Inbox');
  await page.getByRole('button', { name: 'Add a booking' }).click();
  await page.getByRole('textbox', { name: 'Confirmation text' }).fill(flightTo(LANDING));
  await page.getByRole('button', { name: 'Read booking' }).click();
  const dialog = page.getByRole('dialog', { name: 'Check what was found' });
  await expect(dialog.getByRole('textbox', { name: 'Flight or train number' }).first()).toHaveValue('AZ 611');
  await dialog.getByRole('button', { name: 'Apply to trip' }).click();
  await expect(dialog).toBeHidden();
  await expect(stopList(page, 1).getByRole('heading', { name: /AZ 611 arrives/ })).toBeVisible();
});

test('a booking read before there is a trip fills in trip setup', async ({ page }) => {
  await page.goto('/import');
  await page.getByRole('button', { name: 'Add a booking' }).click();
  await page.getByRole('textbox', { name: 'Confirmation text' }).fill(flightTo(LANDING));
  await page.getByRole('button', { name: 'Read booking' }).click();
  await page.getByRole('link', { name: 'Plan a trip with this' }).click();

  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByLabel('Arrival time')).toHaveValue('08:05');
  await expect(page.getByLabel('Start date')).toHaveValue(LANDING);
});

/** Serious and critical WCAG violations on the page, one line each. */
async function violations(page: Page, where: string): Promise<string[]> {
  await settled(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme on a phone`, () => {
    test.use({ colorScheme, reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, hasTouch: true });

    test('reviewing places and a booking has no serious violations', async ({ page }) => {
      const all: string[] = [];
      await page.goto('/import');
      await read(page, GUIDE);
      all.push(...(await violations(page, 'review')));

      // the button that saves stays reachable above the tab bar while the list scrolls
      const keep = page.getByRole('button', { name: 'Keep for later' });
      await expect(keep).toBeInViewport({ ratio: 1 });
      await keep.click({ trial: true });

      await keep.click();
      await expect(page.getByRole('region', { name: 'Saved for later' })).toBeVisible();
      // at the end of the page: elsewhere the last link can lie behind the tab bar, which the
      // scanner counts as a target too small to touch
      await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
      all.push(...(await violations(page, 'saved')));

      await page.getByRole('button', { name: 'Add a booking' }).click();
      await page
        .getByRole('textbox', { name: 'Confirmation text' })
        .fill(
          `Hotel Aurora, Via Sistina 4, Rome. Check-in ${inWords(LANDING)}, check-out ${inWords(addDays(LANDING, 3))}`,
        );
      await page.getByRole('button', { name: 'Read booking' }).click();
      await expect(page.getByRole('dialog', { name: 'Check what was found' })).toBeVisible();
      all.push(...(await violations(page, 'booking')));
      expect(all).toEqual([]);
    });
  });
}

/** A PNG of one colour: tiny as a file, large as a picture. */
function png(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Width and height from a JPEG's frame header. */
function jpegSize(bytes: Buffer): [number, number] {
  for (let at = 2; at + 9 < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xc2) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
  }
  return [0, 0];
}

test('a large screenshot is shrunk in the browser before it is sent', async ({ page }) => {
  let sent: { imageBase64: string; mimeType: string } | undefined;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/import/image')) sent = request.postDataJSON() as typeof sent;
  });
  await page.goto('/import');
  await page
    .getByTestId('import-files')
    .setInputFiles({ name: 'rome-list.png', mimeType: 'image/png', buffer: png(5000, 3000) });
  await expect(found(page)).toBeVisible();
  expect(sent?.mimeType).toBe('image/jpeg');
  expect(jpegSize(Buffer.from(sent?.imageBase64 ?? '', 'base64'))).toEqual([2000, 1200]);
});
