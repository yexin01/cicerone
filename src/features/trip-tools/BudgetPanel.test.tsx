import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { computeBudget } from '../../../shared/engine/budget.ts';
import { formatMoney } from '../../../shared/format.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { breakdownOf } from './budget/breakdown.ts';
import { BudgetPanel } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});

const trip = () => useTripsStore.getState().trips['trip-florence']!;
const panel = (id = 'trip-florence') =>
  render(<BudgetPanel tripId={id} />, { wrapper: createQueryWrapper() });
const eur = (value: number) => formatMoney(value, 'EUR');
const totals = () => screen.getByRole('region', { name: 'Totals' });
const field = () => screen.getByRole('textbox', { name: /^Trip budget/ });

describe('breakdownOf', () => {
  it('splits the engine’s figures by day and kind without losing any', () => {
    const paid = sampleItinerary();
    paid.days[0]!.activities[0]!.actualCost = 25;
    const { summary, days, types, dailyShare } = breakdownOf(paid);
    expect(summary).toEqual(computeBudget(paid));
    expect(days.reduce((sum, d) => sum + d.expected, 0)).toBeCloseTo(summary.total, 2);
    expect(days.reduce((sum, d) => sum + d.planned, 0)).toBeCloseTo(summary.planned, 2);
    expect(types.reduce((sum, t) => sum + t.expected, 0)).toBeCloseTo(summary.total - summary.transport, 2);
    expect(types.find((t) => t.type === 'culture')).toMatchObject({ planned: 20, expected: 35, paid: 25 });
    expect(dailyShare).toBe(200);
    expect(days.map((d) => d.overShare)).toEqual([false, false]);
  });
});

describe('BudgetPanel', () => {
  it('shows the figures the engine computes, with per-person and remaining', () => {
    const budget = computeBudget(trip());
    panel();
    expect(totals()).toHaveTextContent('Estimated cost');
    expect(totals()).toHaveTextContent(eur(budget.total));
    expect(totals()).toHaveTextContent(`For 2 travelers, ${eur(budget.perPerson)} each`);
    expect(totals()).toHaveTextContent(`${eur(budget.remaining)} left`);
    expect(screen.getByText(/Prices are estimates made while planning/)).toBeVisible();
  });

  it('does not take a price nobody knows for a free visit', () => {
    const base = sampleItinerary({ id: 'gaps' });
    const [duomo, lunch] = base.days[0]!.activities;
    duomo!.estimatedCost = 0;
    lunch!.estimatedCost = 0;
    lunch!.priceDetail = { category: 'free' };
    useTripsStore.getState().createTrip(base);
    panel('gaps');
    expect(totals()).toHaveTextContent('1 stop without a price is not included.');
    const row = (title: string) => screen.getByText(title).closest('li');
    expect(row('Duomo')).toHaveTextContent('No estimate');
    expect(row('Trattoria Mario')).toHaveTextContent('Estimated as free');
  });

  it('says how far over budget the plan is', () => {
    useTripsStore.getState().applyOps('trip-florence', [{ op: 'update_trip', patch: { totalBudget: 30 } }], {
      source: 'user',
    });
    panel();
    expect(totals()).toHaveTextContent(`${eur(computeBudget(trip()).total - 30)} over budget`);
  });

  it('saves a new budget as one undo step', async () => {
    panel();
    await userEvent.clear(field());
    await userEvent.type(field(), '1.650,50');
    await userEvent.click(screen.getByRole('button', { name: 'Save budget' }));
    expect(trip().totalBudget).toBe(1650.5);
    expect(useTripsStore.getState().lastUndoLabel('trip-florence')).toBe('Change budget');
    expect(field()).toHaveFocus();
    // the field follows the trip when the change is taken back
    act(() => void useTripsStore.getState().undo('trip-florence'));
    expect(field()).toHaveValue('400');
  });

  it('refuses something that is not a number', async () => {
    panel();
    await userEvent.clear(field());
    await userEvent.type(field(), 'plenty');
    expect(screen.getByText('Enter a number, such as 1500.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save budget' })).toBeDisabled();
  });

  it('changes the currency without converting, and says so first', async () => {
    panel();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Currency' }), 'GBP');
    expect(screen.getByText(/Amounts are not converted/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save budget' }));
    expect(trip()).toMatchObject({ currency: 'GBP', totalBudget: 400 });
    expect(trip().days[0]?.activities[0]?.estimatedCost).toBe(10);
  });

  it('gives the total in the home currency with the date of the rate', async () => {
    useProfileStore.getState().updateProfile({ homeCurrency: 'USD' });
    panel();
    const line = await screen.findByText(/in USD/);
    expect(line).toHaveTextContent(formatMoney(computeBudget(trip()).total * 1.1, 'USD'));
    expect(screen.getByText(/1 EUR = 1.1 USD, rate of/)).toHaveTextContent(/2026/);
  });

  it('keeps going without an exchange rate', async () => {
    server.use(
      http.get(url(API_PATHS.fx), () =>
        HttpResponse.json({ error: { code: 'provider_error', message: 'No rates.' } }, { status: 502 }),
      ),
    );
    useProfileStore.getState().updateProfile({ homeCurrency: 'USD' });
    panel();
    expect(await screen.findByText(/exchange rate to USD is not available/)).toBeVisible();
    expect(totals()).toHaveTextContent(eur(computeBudget(trip()).total));
  });

  it('records what was paid and keeps the estimate apart', async () => {
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Add paid amount for Duomo' }));
    const input = screen.getByRole('textbox', { name: 'Paid for Duomo (EUR)' });
    expect(input).toHaveValue('10');
    await userEvent.clear(input);
    await userEvent.type(input, '18{Enter}');
    expect(trip().days[0]?.activities[0]).toMatchObject({ estimatedCost: 10, actualCost: 18 });
    expect(totals()).toHaveTextContent('Paid and still expected');
    expect(totals()).toHaveTextContent(eur(computeBudget(trip()).total));
    expect(screen.getByRole('button', { name: 'Change what you paid for Duomo' })).toHaveFocus();
    useTripsStore.getState().undo('trip-florence');
    expect(trip().days[0]?.activities[0]?.actualCost).toBeUndefined();
  });

  it('removes a recorded amount when the field is emptied', async () => {
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Add paid amount for Duomo' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Paid for Duomo (EUR)' }));
    await userEvent.keyboard('18{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Change what you paid for Duomo' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Paid for Duomo (EUR)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(trip().days[0]?.activities[0]).not.toHaveProperty('actualCost');
    expect(screen.getByRole('button', { name: 'Add paid amount for Duomo' })).toBeVisible();
  });

  it('closes a payment field with Escape and changes nothing', async () => {
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Add paid amount for Duomo' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: /^Paid for/ })).not.toBeInTheDocument();
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(false);
  });

  it('lists every day with its own total', () => {
    panel();
    const days = screen.getByRole('region', { name: 'By day' });
    const rows = within(days).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(`Day 1`);
    expect(rows[0]).toHaveTextContent(eur(breakdownOf(trip()).days[0]!.expected));
  });

  it('cannot be changed on a shared trip', () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary({ id: 'other' }));
    panel(id);
    expect(screen.queryByRole('button', { name: 'Save budget' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /what you paid/ })).not.toBeInTheDocument();
    expect(totals()).toBeVisible();
  });
});
