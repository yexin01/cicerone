// Accounts. Without them the app says where trips are kept. With them (the demo server, told that it
// has a Supabase project, and a stand-in for that project answering in the browser) signing in,
// syncing and signing out are run for real, under the real security headers.
import { AxeBuilder } from '@axe-core/playwright';
import type { Page, Route } from '@playwright/test';
import { ask, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const PROJECT = 'https://cicerone-e2e.supabase.co';
const EMAIL = 'ann@example.com';
const CODE = '123456';

type Row = Record<string, unknown>;

/** Just enough of Supabase's auth and data APIs for one account, in every tab. */
async function fakeProject(page: Page) {
  const travels: Row[] = [];
  const profiles: Row[] = [];
  const emails: { redirectTo: string | null }[] = [];
  const signOuts: string[] = [];
  let writes = 0;
  const stamp = () => new Date(Date.now() + ++writes).toISOString();

  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const session = () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const user = {
      id: '5b3e1f0a-7c2d-4a6b-9e81-0d4f2c8a1b35',
      aud: 'authenticated',
      email: EMAIL,
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    };
    return {
      access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, exp: expiresAt })}.sig`,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      refresh_token: 'refresh',
      user,
    };
  };

  const answer = (route: Route, json: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({
      status,
      json,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': '*',
        'access-control-expose-headers': 'content-range',
        ...headers,
      },
    });

  const table = (route: Route, rows: Row[], url: URL) => {
    const request = route.request();
    const matching = rows.filter((row) =>
      [...url.searchParams].every(([key, value]) => {
        if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
        if (value.startsWith('in.')) return value.slice(4, -1).split(',').includes(String(row[key]));
        return true;
      }),
    );
    switch (request.method()) {
      case 'GET':
        return answer(route, matching, 200, { 'content-range': `0-0/${matching.length}` });
      case 'POST': {
        const row = { updated_at: stamp(), ...(request.postDataJSON() as Row) };
        rows.push(row);
        return answer(route, [row], 201);
      }
      case 'PATCH': {
        const patch = request.postDataJSON() as Row;
        for (const row of matching) {
          Object.assign(row, patch, { updated_at: stamp() });
        }
        return answer(route, matching);
      }
      default:
        return answer(route, [], 200);
    }
  };

  await page.context().route(`${PROJECT}/**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') return answer(route, {});
    switch (url.pathname) {
      case '/auth/v1/settings':
        return answer(route, { external: { google: true, email: true } });
      case '/auth/v1/otp':
        emails.push({ redirectTo: url.searchParams.get('redirect_to') });
        return answer(route, {});
      case '/auth/v1/verify': {
        const { token } = request.postDataJSON() as { token: string };
        if (token === CODE) return answer(route, session());
        return answer(route, { code: 'otp_expired', msg: 'Token has expired or is invalid' }, 403, {
          'x-supabase-api-version': '2024-01-01',
        });
      }
      case '/auth/v1/token':
        return answer(route, session());
      case '/auth/v1/logout':
        signOuts.push(url.searchParams.get('scope') ?? '');
        return answer(route, {});
      case '/rest/v1/travels':
        return table(route, travels, url);
      case '/rest/v1/traveler_profiles':
        return table(route, profiles, url);
      default:
        return answer(route, { message: `not faked: ${url.pathname}` }, 404);
    }
  });

  return { travels, emails, signOuts };
}

/** The demo server's own answer, plus a Supabase project, in every tab. */
const withAccounts = (page: Page, { authRequired = false } = {}) =>
  page.context().route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = (await response.json()) as { features: Record<string, unknown> };
    await route.fulfill({
      json: {
        ...config,
        features: { ...config.features, supabase: true, authRequired },
        supabase: { url: PROJECT, anonKey: 'sb_publishable_e2e' },
      },
    });
  });

const accountMenu = async (page: Page) => {
  await page.getByRole('button', { name: /^Account/ }).click();
  return page.getByRole('dialog', { name: 'Account' });
};

async function signIn(page: Page) {
  const menu = await accountMenu(page);
  await menu.getByRole('button', { name: 'Sign in' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Cicerone' });
  await dialog.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await dialog.getByRole('button', { name: 'Email me a sign-in link' }).click();
  const check = page.getByRole('dialog', { name: 'Check your email' });
  await check.getByRole('textbox', { name: 'Code from the email' }).fill(CODE);
  await check.getByRole('button', { name: 'Sign in' }).click();
  await expect(check).toBeHidden();
}

test('the account menu says where trips are kept', async ({ page }) => {
  const scripts: Promise<string>[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() === 'script') scripts.push(response.text());
  });
  await page.goto('/');
  const menu = await accountMenu(page);
  await expect(menu.getByText('Trips are saved in this browser')).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await menu.getByRole('link', { name: 'Your travel profile' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your travel profile' })).toBeVisible();
  // Without accounts the Supabase library is not downloaded.
  const bodies = await Promise.all(scripts);
  expect(bodies.length).toBeGreaterThan(0);
  expect(bodies.filter((body) => body.includes('GoTrueClient'))).toEqual([]);
});

test('sign in with an emailed code, sync and sign out', async ({ page }) => {
  const project = await fakeProject(page);
  await withAccounts(page);
  const tripUrl = await planTrip(page);

  await signIn(page);
  await expect(page.getByText('Signed in', { exact: true })).toBeVisible();
  await expect.poll(() => project.travels.length).toBe(1);
  expect(project.travels[0]).toMatchObject({ destination: 'Rome', schema_version: 2 });
  let menu = await accountMenu(page);
  await expect(menu.getByText('All changes saved')).toBeVisible();
  await expect(menu.getByText(EMAIL)).toBeVisible();
  await page.keyboard.press('Escape');

  // A reload restores the session without asking again.
  await page.goto(tripUrl);
  await expect(page.getByRole('button', { name: 'Account' }).getByText('A')).toBeVisible();

  menu = await accountMenu(page);
  await menu.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('Your trips stay in this browser.')).toBeVisible();
  expect(project.signOuts).toEqual(['local']);
  await page.goto('/trips');
  await expect(page.getByRole('link', { name: /Rome/ }).first()).toBeVisible();
});

test('signing out can leave nothing of the traveler in the browser', async ({ page }) => {
  const project = await fakeProject(page);
  await withAccounts(page);
  await planTrip(page);
  await page.goto('/');
  await page.getByRole('textbox', { name: /In your own words/ }).fill('Ten days in Lisbon with my sister');
  await signIn(page);
  await expect.poll(() => project.travels.length).toBe(1);

  const menu = await accountMenu(page);
  await menu.getByRole('button', { name: 'Sign out and clear this browser…' }).click();
  await page.getByRole('button', { name: 'Sign out and clear', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /In your own words/ })).toHaveValue('');
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(kept).not.toMatch(/Rome|Lisbon|ann@example/);

  await signIn(page);
  await expect(page.getByText('Added a trip from your account')).toBeVisible();
  await expect(page.getByText(/is back/)).toHaveCount(0);
});

test('clearing the browser reaches a trip and a conversation open in another tab', async ({ page }) => {
  const project = await fakeProject(page);
  await withAccounts(page);
  const tripUrl = await planTrip(page);
  await signIn(page);
  await expect.poll(() => project.travels.length).toBe(1);

  const other = await page.context().newPage();
  await other.goto(tripUrl);
  await ask(other, 'Tell me about Trastevere');
  await expect(other.getByRole('button', { name: 'Stop reply' })).toHaveCount(0);
  const stored = () => page.evaluate(() => JSON.stringify({ ...localStorage }));
  await expect.poll(stored).toMatch(/Trastevere/);

  const menu = await accountMenu(page);
  await menu.getByRole('button', { name: 'Sign out and clear this browser…' }).click();
  await page.getByRole('button', { name: 'Sign out and clear', exact: true }).click();
  await page.waitForURL('/');
  await expect(other.getByRole('heading', { name: 'We could not find that trip' })).toBeVisible();
  await other.goto('/trips');
  // Offered once a tab knows that the server has accounts, so both have finished loading, too.
  for (const tab of [page, other]) {
    await expect((await accountMenu(tab)).getByRole('button', { name: 'Sign in' })).toBeVisible();
  }
  expect(await stored()).not.toMatch(/Rome|Trastevere|ann@example/);
  expect(project.travels).toMatchObject([{ destination: 'Rome', deleted_at: null }]);
});

test('the emailed link signs in on whatever page it opens, leaving no code behind', async ({ page }) => {
  const project = await fakeProject(page);
  await withAccounts(page);
  await page.goto('/trips');
  const menu = await accountMenu(page);
  await menu.getByRole('button', { name: 'Sign in' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Cicerone' });
  await expect(dialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await dialog.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('dialog', { name: 'Check your email' })).toBeVisible();

  const back = new URL(project.emails[0]!.redirectTo!);
  expect(back.pathname).toBe('/trips');
  back.searchParams.set('code', 'one-time-code');
  await page.goto(back.href);
  await expect(page.getByText('Signed in', { exact: true })).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});

test('a server that requires sign-in offers it where planning starts', async ({ page }) => {
  await fakeProject(page);
  await withAccounts(page, { authRequired: true });
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Cicerone' });
  await expect(dialog).toContainText('asks you to sign in before it plans');
  await dialog.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await dialog.getByRole('button', { name: 'Email me a sign-in link' }).click();
  const check = page.getByRole('dialog', { name: 'Check your email' });
  await check.getByRole('textbox', { name: 'Code from the email' }).fill(CODE);
  await check.getByRole('button', { name: 'Sign in' }).click();
  await expect(check).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme, reducedMotion: 'reduce' });

    test('sign-in and the account menu have no serious violations', async ({ page }) => {
      await fakeProject(page);
      await withAccounts(page);
      await page.goto('/');
      const violations = async () =>
        (
          await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()
        ).violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${v.id} ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`);

      let menu = await accountMenu(page);
      await menu.getByRole('button', { name: 'Sign in' }).click();
      const dialog = page.getByRole('dialog', { name: 'Sign in to Cicerone' });
      await expect(dialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
      expect(await violations()).toEqual([]);
      await page.keyboard.press('Escape');

      await signIn(page);
      menu = await accountMenu(page);
      await expect(menu.getByText('All changes saved')).toBeVisible();
      expect(await violations()).toEqual([]);
      await menu.getByRole('button', { name: 'Delete cloud data…' }).click();
      await expect(page.getByRole('dialog', { name: 'Delete cloud data?' })).toBeVisible();
      expect(await violations()).toEqual([]);
    });
  });
}
