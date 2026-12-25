/**
 * Thin planned and paid bars on one scale. The figures are written next to them, so the bars are
 * hidden from screen readers and never the only way to read a value.
 */

const width = (value: number, max: number) => `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%`;

export function AmountBars({
  planned,
  paid,
  showPaid,
  max,
  marker,
}: {
  planned: number;
  paid: number;
  showPaid: boolean;
  max: number;
  /** A reference line, e.g. the daily share of the budget. */
  marker?: number | null | undefined;
}) {
  return (
    <div aria-hidden="true" className="relative flex flex-col gap-0.5 py-0.5">
      <div className="h-1.5 bg-muted">
        <div className="h-full rounded-r-sm bg-input" style={{ width: width(planned, max) }} />
      </div>
      {showPaid ? (
        <div className="h-1.5 bg-muted">
          <div className="h-full rounded-r-sm bg-primary" style={{ width: width(paid, max) }} />
        </div>
      ) : null}
      {marker ? (
        <span
          className="absolute inset-y-0 border-l-2 border-dashed border-foreground/60"
          style={{ left: width(marker, max) }}
        />
      ) : null}
    </div>
  );
}

/** A key, where there is more than one thing to tell apart. */
export function Legend({ paid, marker }: { paid: boolean; marker?: string | undefined }) {
  if (!paid && !marker) return null;
  const item = 'flex items-center gap-1.5';
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
      <span className={item}>
        <span aria-hidden="true" className="h-1.5 w-4 rounded-r-sm bg-input" />
        Planned
      </span>
      {paid ? (
        <span className={item}>
          <span aria-hidden="true" className="h-1.5 w-4 rounded-r-sm bg-primary" />
          Paid
        </span>
      ) : null}
      {marker ? (
        <span className={item}>
          <span aria-hidden="true" className="h-3.5 border-l-2 border-dashed border-foreground/60" />
          {marker}
        </span>
      ) : null}
    </p>
  );
}
