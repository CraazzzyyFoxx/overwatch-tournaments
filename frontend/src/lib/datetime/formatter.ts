import { createFormatter, type Locale } from "next-intl";

import type { Formatter } from ".";

// One formatter (and its Intl constructor cache) per locale × zone, shared by
// every component: a table of 500 dated rows must not build 500 of them.
const formatters = new Map<string, Formatter>();

/**
 * One spelling of a date range in every runtime. CLDR changes its glyphs from
 * version to version: thin spaces around the dash in 47, a long dash in Russian
 * in 49. The server and the viewer's browser ship different versions, and React
 * answers a text that differs by one glyph by throwing the server's page away.
 */
const plainRange = (range: string) =>
  range.replace(/[\u2009\u202f]/g, " ").replace(/\u2014/g, "\u2013");

/** The formatter behind both `useFormatter` and `getFormatter`. */
export function formatterFor(locale: string, timeZone: string | undefined): Formatter {
  const key = `${locale}|${timeZone ?? ""}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    // `Locale` is typed as the UI languages ("en" | "ru"); the regional
    // variant is still one of them as far as messages are concerned.
    const intl = createFormatter({ locale: locale as Locale, timeZone });
    const dateTimeRange = (...args: Parameters<Formatter["dateTimeRange"]>) =>
      plainRange(intl.dateTimeRange(...args));
    formatter = { ...intl, dateTimeRange: dateTimeRange as Formatter["dateTimeRange"] };
    formatters.set(key, formatter);
  }
  return formatter;
}
