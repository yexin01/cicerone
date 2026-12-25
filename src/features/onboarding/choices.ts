/** The one-of-a-few answers, worded once for the setup and the profile page. */

import type { BudgetStyle, Mobility, Pace } from '../../../shared/schemas.ts';

export const PACE_OPTIONS = [
  { value: 'relaxed', label: 'Relaxed' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'packed', label: 'Packed' },
] satisfies ReadonlyArray<{ value: Pace; label: string }>;

export const BUDGET_OPTIONS = [
  { value: 'budget', label: 'Budget', description: 'Good value first' },
  { value: 'mid', label: 'Mid-range', description: 'Comfort without splurging' },
  { value: 'premium', label: 'Premium', description: 'Worth paying more for quality' },
  { value: 'luxury', label: 'Luxury', description: 'The best available' },
] satisfies ReadonlyArray<{ value: BudgetStyle; label: string; description: string }>;

export const MOBILITY_OPTIONS = [
  { value: 'none', label: 'No particular needs' },
  { value: 'limited_walking', label: 'Limited walking', description: 'Short distances, places to sit' },
  { value: 'wheelchair', label: 'Wheelchair access', description: 'Step-free places and routes' },
  { value: 'stroller', label: 'With a stroller', description: 'Few stairs, room to manoeuvre' },
] satisfies ReadonlyArray<{ value: Mobility; label: string; description?: string }>;
