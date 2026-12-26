/** Display formatting shared by the server (messages) and the browser (UI). */

import { currencyFromSymbol } from './currency.ts';
import { numberFormat } from './intl.ts';

function formatterFor(locale: string | undefined, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return numberFormat(locale, options);
  } catch (error) {
    if (locale === undefined) throw error;
    return numberFormat(undefined, options);
  }
}

/**
 * Money with the currency's own symbol. Accepts ISO 4217 codes and the symbols v1 stored.
 * Whole amounts are shown without decimals.
 */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  // Less than half a cent either way is nothing, and never "-€0".
  const value = Number.isFinite(amount) && Math.abs(amount) >= 0.005 ? amount : 0;
  const whole = Math.abs(value - Math.round(value)) < 0.005;
  const digits: Intl.NumberFormatOptions = whole
    ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
    : {};
  const code = currencyFromSymbol(currency) ?? currency.trim().toUpperCase();
  try {
    return formatterFor(locale, { style: 'currency', currency: code, ...digits }).format(value);
  } catch {
    const plain = formatterFor(locale, { maximumFractionDigits: whole ? 0 : 2 }).format(value);
    return currency.trim() ? `${plain} ${currency.trim()}` : plain;
  }
}

/** "45 min", "2 h", "1 h 20 min". */
export function formatDuration(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const METERS_PER_FOOT = 0.3048;
const METERS_PER_MILE = 1609.344;

function oneDecimal(value: number): string {
  // Above ten units the decimal is noise.
  return value < 9.95 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
}

/** "350 m" / "1.2 km", or "500 ft" / "0.8 mi" for imperial units. */
export function formatDistance(meters: number, units: 'metric' | 'imperial' = 'metric'): string {
  const value = Number.isFinite(meters) ? Math.max(0, meters) : 0;
  if (units === 'imperial') {
    const feet = value / METERS_PER_FOOT;
    if (feet < 995) return `${feet < 100 ? Math.round(feet) : Math.round(feet / 10) * 10} ft`;
    return `${oneDecimal(value / METERS_PER_MILE)} mi`;
  }
  if (value < 995) return `${value < 100 ? Math.round(value) : Math.round(value / 10) * 10} m`;
  return `${oneDecimal(value / 1000)} km`;
}

/** "1 traveler", "3 travelers". */
export function countLabel(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
