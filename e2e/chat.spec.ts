import type { Page } from '@playwright/test';
import {
  ask,
  firstStop,
  openView,
  planTrip,
  proposal,
  stopList,
  stopTitles,
  stopWith,
} from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Cicerone' });
const lastReply = (page: Page) => page.getByRole('listitem', { name: 'Cicerone' }).last();

interface StoredChat {
  conversations: Record<string, { messages: Record<string, unknown>[] }>;
}

/** What the chat wrote to this browser. */
const storedMessages = (page: Page) =>
  page
    .evaluate<string>(`window.localStorage.getItem('cicerone.chat.v1') ?? '{"conversations":{}}'`)
    .then((raw) => Object.values((JSON.parse(raw) as StoredChat).conversations).flatMap((c) => c.messages));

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

test('a suggestion changes the plan only when applied, and can be undone', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await ask(page, 'Make day 1 less packed');
  const card = proposal(page);
  await expect(card).toContainText('Not applied yet');
  // the end of the reply moves the conversation up, and a click on the way can miss
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0);
  await card.getByRole('button', { name: 'See the new schedule' }).click();
  await expect(card.getByRole('list', { name: 'Day 1 after the change' })).toContainText('Removed');
  expect(await stopTitles(page)).toEqual(before);

  await card.getByRole('button', { name: /^Apply/ }).click();
  await expect(card).toContainText('Applied');
  await expect.poll(async () => (await stopTitles(page)).length).toBe(before.length - 1);

  await card.getByRole('button', { name: /^Undo/ }).click();
  await expect.poll(() => stopTitles(page)).toEqual(before);
  await expect(card.getByRole('button', { name: /^Apply/ })).toBeEnabled();
});

test('a locked stop is left alone, and the traveler is told why', async ({ page }) => {
  await planTrip(page);
  const title = await stopWith(page, 'Lock');
  await stopList(page, 1)
    .getByRole('button', { name: `Lock ${title}`, exact: true })
    .click();
  const before = await stopTitles(page);

  await ask(page, `Remove ${title}`);
  await expect(lastReply(page)).toContainText('A change was refused');
  await expect(lastReply(page)).toContainText('locked');
  await expect(proposal(page)).toHaveCount(0);
  expect(await stopTitles(page)).toEqual(before);
});

test('stopping a reply does not send what is being typed', async ({ page }) => {
  await planTrip(page);
  let requests = 0;
  // never answered, so the reply stays on its way
  await page.route('**/api/chat', () => {
    requests += 1;
  });
  await ask(page, 'Tell me about Rome');
  await box(page).fill('and then');
  await page.getByRole('button', { name: 'Stop reply' }).click();
  await expect(lastReply(page)).toContainText('Stopped.');
  await expect(box(page)).toHaveValue('and then');
  await expect(page.getByRole('listitem', { name: 'You' })).toHaveCount(1);
  expect(requests).toBe(1);
});

test('a stop can be handed to the assistant; only the words are kept', async ({ page }) => {
  await planTrip(page);
  const title = await firstStop(page);
  await page.getByRole('button', { name: `More actions for ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Ask Cicerone' }).click();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue(`About ${title}: `);

  await box(page).fill('Please find coffee');
  await box(page).press('Shift+Enter');
  await box(page).pressSequentially('near the hotel');
  await box(page).press('Enter');
  await expect(lastReply(page).getByRole('article').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0);

  const messages = await storedMessages(page);
  expect(messages.map((m) => m.role)).toEqual(['user', 'model']);
  expect(messages[0]?.text).toBe('Please find coffee\nnear the hotel');
  expect(messages[1]?.dropped).toContain('places');
  for (const message of messages) {
    expect(['createdAt', 'dropped', 'id', 'role', 'text']).toEqual(
      expect.arrayContaining(Object.keys(message)),
    );
  }

  await openView(page, 'Budget');
  await openView(page, 'Chat');
  await expect(page.getByRole('listitem', { name: 'You' })).toBeVisible();

  await page.reload();
  await openView(page, 'Chat');
  await expect(page.getByRole('listitem', { name: 'You' })).toContainText('Please find coffee');
  await expect(lastReply(page)).toContainText('Live results are not saved');
  await expect(lastReply(page).getByRole('article')).toHaveCount(0);

  await page.getByRole('button', { name: 'Clear conversation' }).click();
  await expect(page.getByRole('listitem', { name: 'You' })).toHaveCount(0);
  expect(await storedMessages(page)).toEqual([]);
});

test('a web answer stands apart with its sources, is not saved, and the demo says so', async ({
  page,
  expectProblem,
}) => {
  // A tracer (CI records one on a retry) tries to run inside the sandboxed frame.
  expectProblem(/Blocked script execution in 'about:srcdoc'/);
  await planTrip(page);
  await ask(page, 'Are there any strikes this week?');
  const answer = page.getByRole('region', { name: 'Demo web answer' });
  await expect(answer).toContainText('nothing unusual is reported');
  await expect(answer).toContainText('not from the web');
  await expect(lastReply(page)).toContainText('nothing was looked up');
  await expect(answer.getByRole('list', { name: 'Sources' }).getByRole('link').first()).toHaveAttribute(
    'target',
    '_blank',
  );
  // rendered in its sandbox, under the real security headers
  await expect(
    page.frameLocator('iframe[title="Google Search Suggestions"]').getByRole('link'),
  ).toBeVisible();
  expect(JSON.stringify(await storedMessages(page))).not.toContain('nothing unusual');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the box stays put under a long conversation', async ({ page }) => {
    await planTrip(page);
    await openView(page, 'Chat');
    for (const question of ['Find coffee', 'Make day 1 less packed', 'Find dinner']) {
      await box(page).fill(question);
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0);
    }
    await proposal(page)
      .getByRole('button', { name: /^Dismiss/ })
      .click();
    // nothing around the conversation may scroll, or focusing a card would push the box away
    const scrollers = await page.evaluate<number>(`(() => {
      let count = 0;
      for (let el = document.querySelector('[aria-label="Conversation"]').parentElement; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1) count += 1;
      }
      return count;
    })()`);
    expect(scrollers).toBe(0);
    const tabs = await page.getByRole('navigation', { name: 'Trip views' }).boundingBox();
    const field = await box(page).boundingBox();
    expect((tabs?.y ?? 0) - ((field?.y ?? 0) + (field?.height ?? 0))).toBeLessThan(30);
    const sideways = await page.evaluate<boolean>(
      'document.documentElement.scrollWidth > document.documentElement.clientWidth',
    );
    expect(sideways).toBe(false);
  });
});
