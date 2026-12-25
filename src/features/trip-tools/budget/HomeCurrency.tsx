/** The totals in the traveler's own currency, with the rate and its date. */

import { Button, Skeleton } from '../../../components/ui/index.ts';
import { useFx } from '../../../lib/api/queries.ts';
import { formatDate, isValidDate } from '../../../../shared/engine/time.ts';
import { formatMoney } from '../../../../shared/format.ts';

const SOURCES: Record<string, string> = { frankfurter: 'Frankfurter', mock: 'demo data' };

export function HomeCurrency({
  currency,
  home,
  total,
  budget,
}: {
  currency: string;
  home: string;
  total: number;
  budget: number;
}) {
  const query = useFx(currency, home);
  if (query.data) {
    const { rate, date, provider } = query.data;
    const money = (amount: number) => formatMoney(amount * rate, home);
    const value = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 }).format(rate);
    return (
      <div className="flex flex-col gap-0.5 rounded-lg bg-muted p-3">
        <p>
          About <span className="tabular font-semibold">{money(total)}</span> in {home}
          {budget > 0 ? `, of a budget of about ${money(budget)}` : ''}.
        </p>
        <p className="text-caption text-muted-foreground">
          1 {currency} = {value} {home}
          {isValidDate(date)
            ? `, rate of ${formatDate(date, undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
            : ''}{' '}
          ({SOURCES[provider] ?? provider}). Your bank will use its own rate.
        </p>
      </div>
    );
  }
  if (query.isError) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
        The exchange rate to {home} is not available right now.
        <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </p>
    );
  }
  if (query.fetchStatus === 'paused') {
    return <p className="text-muted-foreground">The amount in {home} needs a connection.</p>;
  }
  return <Skeleton className="h-16 w-full rounded-lg" aria-label={`Converting to ${home}`} />;
}
