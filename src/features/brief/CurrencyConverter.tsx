/** A small converter between the local and the home currency. The rate always carries its date. */

import { ArrowLeftRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { Button, Field, IconButton, Input, Skeleton } from '../../components/ui/index.ts';
import { useFx } from '../../lib/api/queries.ts';
import { parseLocalizedNumber } from '../../../shared/currency.ts';
import { formatDate, isValidDate } from '../../../shared/engine/time.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { DestinationBrief } from '../../../shared/schemas.ts';

type Currency = NonNullable<DestinationBrief['currency']>;

interface Rate {
  /** 1 home = `rate` local. */
  rate: number;
  date: string;
  provider: string | undefined;
}

const significant = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });

/** A round amount worth about ten units of the other money: 10 rupiah would convert to nothing. */
const roundAmount = (perUnit: number) => 10 ** Math.max(1, Math.round(Math.log10(10 * perUnit)));

export function CurrencyConverter({ currency, home }: { currency: Currency; home: string | undefined }) {
  const local = currency.code.toUpperCase();
  if (!home) {
    return (
      <p className="text-muted-foreground">
        <Link to="/profile" className="font-semibold text-primary underline">
          Set your home currency in your profile
        </Link>{' '}
        to convert prices.
      </p>
    );
  }
  if (home === local) {
    return <p className="text-muted-foreground">Prices there are in {home}, your home currency.</p>;
  }
  return <Converter currency={currency} local={local} home={home} />;
}

function Converter({ currency, local, home }: { currency: Currency; local: string; home: string }) {
  const query = useFx(home, local);
  const [fromHome, setFromHome] = useState(false);
  const [typed, setTyped] = useState<string>();

  const saved: Rate | undefined =
    currency.rate !== undefined && currency.rateDate && currency.homeCurrency?.toUpperCase() === home
      ? { rate: currency.rate, date: currency.rateDate, provider: undefined }
      : undefined;
  const live: Rate | undefined =
    query.data && isValidDate(query.data.date)
      ? { rate: query.data.rate, date: query.data.date, provider: query.data.provider }
      : undefined;
  const rate = live ?? saved;

  if (!rate) {
    if (query.isPending && query.fetchStatus === 'fetching') {
      return <Skeleton className="h-20 w-full" aria-label="Loading the exchange rate" />;
    }
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <p>
          No exchange rate between {home} and {local} right now.
        </p>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const [from, to] = fromHome ? [home, local] : [local, home];
  const text = typed ?? String(roundAmount(fromHome ? 1 / rate.rate : rate.rate));
  const amount = parseLocalizedNumber(text);
  const result = amount === null ? null : fromHome ? amount * rate.rate : amount / rate.rate;

  return (
    <div role="group" aria-label="Currency converter" className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <Field label={`Amount in ${from}`} className="w-32 shrink-0">
          <Input inputMode="decimal" value={text} onChange={(e) => setTyped(e.target.value)} />
        </Field>
        <IconButton
          label={`Convert from ${to} instead`}
          variant="outline"
          onClick={() => setFromHome(!fromHome)}
        >
          <ArrowLeftRight aria-hidden="true" />
        </IconButton>
        <output aria-live="polite" className="tabular min-w-0 flex-1 pb-2 text-right text-base font-semibold">
          {result === null ? (
            <span className="text-sm font-normal text-muted-foreground">Enter an amount</span>
          ) : (
            formatMoney(Math.round(result * 100) / 100, to)
          )}
        </output>
      </div>
      <p className="text-caption text-muted-foreground">
        1 {home} = {significant.format(rate.rate)} {local}. {rate.provider === 'mock' ? 'Demo rate' : 'Rate'}{' '}
        of {formatDate(rate.date, undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
        {rate.provider && rate.provider !== 'mock' ? ` from ${rate.provider}` : ''}
        {live ? '' : ', saved with the briefing'}. Cards and exchange desks charge more.
      </p>
    </div>
  );
}
