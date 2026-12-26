/**
 * Country facts from the bundled dataset (see `scripts/build-country-data.ts`), public holidays from
 * the Nager.Date v4 API and exchange rates from the Frankfurter v2 API.
 */
import { z } from 'zod';
import { diffDays, isValidDate } from '../../../shared/engine/time.ts';
import { AppError } from '../../lib/errors.ts';
import type { CountryFacts, FactsProvider, FxRate, PublicHoliday } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { plainText } from '../knowledge/text.ts';
import { cachedLookup } from '../knowledge/upstream.ts';
import data from './countries.json' with { type: 'json' };
import { eidDays } from './eid.ts';
import { countryCodeFor } from './names.ts';

const HOLIDAYS_URL = 'https://nagerholidays.com/api/v4/Holidays';
const FX_URL = 'https://api.frankfurter.dev/v2/rate';

const HOLIDAY_TTL = 30 * 86_400;
const FX_TTL = 12 * 3_600;
const FAILURE_TTL = 600;
/** A trip can cross New Year; nobody needs holidays for longer ranges than this. */
const MAX_YEARS = 3;
/** Reference rates are daily; an older one belongs to a currency that is no longer quoted. */
const MAX_RATE_AGE_DAYS = 30;

const countries = new Map((data.countries as CountryFacts[]).map((c) => [c.code, c]));

const Holidays = z.array(
  z.object({
    date: z.string(),
    name: z.string(),
    localName: z.string().nullish(),
    nationalHoliday: z.boolean(),
    /** ISO 3166-2 codes of the regions that keep the holiday; none when the whole country does. */
    subdivisionCodes: z.array(z.string()).nullish(),
    holidayTypes: z.array(z.string()),
  }),
);
type SourceHoliday = z.infer<typeof Holidays>[number];

const NATIONS: Record<string, string> = {
  'GB-ENG': 'England',
  'GB-NIR': 'Northern Ireland',
  'GB-SCT': 'Scotland',
  'GB-WLS': 'Wales',
};

/** Whom a regional holiday concerns: Epiphany is none in Berlin, the summer bank holiday in Scotland. */
function whereKept({ nationalHoliday, subdivisionCodes }: SourceHoliday): string {
  if (nationalHoliday) return '';
  const nations = (subdivisionCodes ?? []).flatMap((code) => NATIONS[code] ?? []);
  if (nations.length === Object.keys(NATIONS).length) return '';
  return ` (${nations.length > 0 ? new Intl.ListFormat('en').format(nations) : 'not in every region'})`;
}

const Rate = z.object({
  date: z.string(),
  base: z.string(),
  quote: z.string(),
  rate: z.number().positive(),
});

function parseUpstream<T>(schema: z.ZodType<T>, body: unknown, service: string): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new AppError('upstream_error', `${service} answered in an unexpected shape.`, {
    cause: parsed.error,
  });
}

export function createOpenFacts(ctx: ProviderContext): FactsProvider {
  const find = (code: string | null): Promise<CountryFacts | null> => {
    const facts = countries.get(code?.trim().toUpperCase() ?? '');
    return Promise.resolve(facts ? structuredClone(facts) : null);
  };

  /** Public holidays of one year, or `null` when they are not to be had for the country. */
  const holidayYear = (countryCode: string, year: number, signal: AbortSignal | undefined) =>
    cachedLookup<PublicHoliday[] | null>(
      ctx,
      {
        key: `facts:holidays:v2:${countryCode}:${year}`,
        ttlSeconds: HOLIDAY_TTL,
        failureTtlSeconds: FAILURE_TTL,
        fallback: null,
        label: 'holidays',
        signal,
      },
      async () => {
        const res = await ctx.http.fetchRaw(`${HOLIDAYS_URL}/${countryCode}/${year}`, {
          signal,
          timeoutMs: 8_000,
          retries: 1,
          okStatuses: [404],
          label: 'nager.holidays',
        });
        const text = res.status === 404 ? '' : await res.text();
        // countries it does not cover (Turkey, Thailand, India) are answered with 404 or an empty body
        if (!text.trim()) return null;
        return parseUpstream(Holidays, JSON.parse(text) as unknown, 'The holiday service')
          .filter((h) => h.holidayTypes.includes('Public') && isValidDate(h.date))
          .map((h) => ({
            date: h.date,
            name: `${plainText(h.name, 120)}${whereKept(h)}`,
            localName: plainText(h.localName, 120) || undefined,
          }));
      },
    );

  async function holidays(q: Parameters<FactsProvider['holidays']>[0]): Promise<PublicHoliday[] | null> {
    const code = q.countryCode.trim().toUpperCase();
    const { start, end, signal } = q;
    if (!/^[A-Z]{2}$/.test(code) || !isValidDate(start) || !isValidDate(end) || start > end) return null;

    const first = Number(start.slice(0, 4));
    const count = Math.min(MAX_YEARS, Number(end.slice(0, 4)) - first + 1);
    const years = await Promise.all(
      Array.from({ length: count }, (_, i) => holidayYear(code, first + i, signal)),
    );
    // half a list would read as "no holidays then"
    const covered = !years.includes(null);
    const inRange = (covered ? years.flatMap((year) => year ?? []) : [])
      // plain string comparison: dates as text cannot shift with a time zone
      .filter((h) => h.date >= start && h.date <= end);
    inRange.push(...eidDays(code, start, end, inRange));
    if (!covered && inRange.length === 0) return null;
    return [...new Map(inRange.map((h) => [`${h.date} ${h.name}`, h])).values()].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
  }

  function fx(q: Parameters<FactsProvider['fx']>[0]): Promise<FxRate | null> {
    const base = q.base.trim().toUpperCase();
    const quote = q.quote.trim().toUpperCase();
    const { signal } = q;
    if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote)) return Promise.resolve(null);
    const today = ctx.now().toISOString().slice(0, 10);
    if (base === quote) {
      return Promise.resolve({ base, quote, rate: 1, date: today, provider: 'identity' });
    }
    return cachedLookup<FxRate | null>(
      ctx,
      {
        key: `facts:fx:${base}:${quote}`,
        ttlSeconds: FX_TTL,
        failureTtlSeconds: FAILURE_TTL,
        fallback: null,
        label: 'fx',
        signal,
      },
      async () => {
        const res = await ctx.http.fetchRaw(`${FX_URL}/${base}/${quote}`, {
          signal,
          timeoutMs: 8_000,
          retries: 1,
          // an unknown currency is an answer, not a failure
          okStatuses: [404, 422],
          label: 'frankfurter.rate',
        });
        if (!res.ok) return null;
        const rate = parseUpstream(Rate, await res.json(), 'The exchange rate service');
        const current =
          rate.base === base &&
          rate.quote === quote &&
          isValidDate(rate.date) &&
          diffDays(rate.date, today) <= MAX_RATE_AGE_DAYS;
        return current ? { base, quote, rate: rate.rate, date: rate.date, provider: 'Frankfurter' } : null;
      },
    );
  }

  return {
    country: find,
    findCountry: (name) => find(countryCodeFor(name)),
    holidays,
    fx,
  };
}
