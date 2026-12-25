/**
 * `Intl` formatters are costly to build and hold no state, so each shape is built once. The cache is
 * bounded: a locale can come from a request.
 */

const MAX_FORMATTERS = 200;

function memo<Options extends object, Formatter>(
  build: (locale: string | undefined, options: Options) => Formatter,
): (locale: string | undefined, options: Options) => Formatter {
  const made = new Map<string, Formatter>();
  return (locale, options) => {
    const key = `${locale ?? ''}|${JSON.stringify(options)}`;
    let formatter = made.get(key);
    if (formatter === undefined) {
      formatter = build(locale, options);
      if (made.size >= MAX_FORMATTERS) made.clear();
      made.set(key, formatter);
    }
    return formatter;
  };
}

export const dateTimeFormat = memo(
  (locale, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options),
);

export const numberFormat = memo(
  (locale, options: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options),
);
