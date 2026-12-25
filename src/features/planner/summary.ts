/** The request read back in plain words, and one-line summaries of the folded-away sections. */

import { formatMoney } from '../../../shared/format.ts';
import { paceSettings } from '../../../shared/personalization.ts';
import { AVOID_OPTIONS, DIETARY_OPTIONS, INTEREST_OPTIONS } from '../../../shared/profile.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { parseAmount } from './amount.ts';
import { formatMonth, formatStay } from './dates.ts';
import { MOBILITY_OPTIONS, MODE_OPTIONS, TRANSFER_OPTIONS } from './options.ts';
import type { DraftTransfer, Effective, PlannerDraft } from './model.ts';

type Labelled = readonly { id: string; label: string }[];

const labels = (ids: readonly string[] | undefined, options: Labelled): string[] =>
  (ids ?? []).map((id) => options.find((option) => option.id === id)?.label ?? id.replaceAll('_', ' '));

function list(items: string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function requestSentence(draft: PlannerDraft, value: Effective, locale?: string): string {
  const where = draft.destination.name.trim();
  const budget = draft.budget.trim() ? parseAmount(draft.budget) : null;
  const when = value.startDate ? formatStay(value.startDate, draft.days, locale) : 'dates still to be picked';
  const flexible =
    draft.dateMode === 'month' && draft.month ? ` (flexible: ${formatMonth(draft.month, locale)})` : '';
  const interests = labels(value.interests, INTEREST_OPTIONS).map((label) => label.toLowerCase());
  return [
    `${countLabel(draft.days, 'day')}${where ? ` in ${where}` : ''} for ${countLabel(value.travelers, 'traveler')}, ${when}${flexible}.`,
    `${paceSettings(value.preferences.pace).label} pace.`,
    budget === null
      ? `Cicerone suggests a budget in ${value.currency}.`
      : `Budget: ${formatMoney(budget, value.currency, locale)} for everyone.`,
    interests.length > 0 ? `Focus on ${list(interests)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function needsSummary(value: Effective): string {
  const { preferences } = value;
  const mobility = preferences.mobility && preferences.mobility !== 'none';
  return [
    ...labels(preferences.dietary, DIETARY_OPTIONS),
    ...(mobility ? [MOBILITY_OPTIONS.find((o) => o.value === preferences.mobility)!.label] : []),
    ...labels(preferences.avoid, AVOID_OPTIONS).map((label) => `no ${label.toLowerCase()}`),
    ...labels(preferences.transportModes, MODE_OPTIONS),
    `${value.dayStart}–${value.dayEnd}`,
  ].join(' · ');
}

function transferSummary(verb: string, transfer: DraftTransfer): string {
  if (!transfer.time && !transfer.location.trim()) return '';
  const by = TRANSFER_OPTIONS.find((o) => o.value === transfer.type)!.label.toLowerCase();
  return [`${verb} by ${by}`, transfer.location.trim(), transfer.time].filter(Boolean).join(' ');
}

export function travelSummary(draft: PlannerDraft): string {
  return [transferSummary('Arrive', draft.arrival), transferSummary('leave', draft.departure)]
    .filter(Boolean)
    .join(', ');
}

export const staySummary = (draft: PlannerDraft): string =>
  draft.stay.booked ? draft.stay.name.trim() : 'Not booked yet';

export function placesSummary(draft: PlannerDraft, savedCount: number): string {
  const must = draft.mustSee.split(/[\n,;]/).filter((part) => part.trim()).length;
  return [
    must > 0 ? countLabel(must, 'must-see') : '',
    savedCount > 0 ? countLabel(savedCount, 'saved place') : '',
  ]
    .filter(Boolean)
    .join(', ');
}
