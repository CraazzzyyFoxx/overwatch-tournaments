import type { ReactNode } from "react";
import { preload } from "react-dom";
import { getLocale, getNow, getTimeZone } from "next-intl/server";

import { zoneBundle } from "./bundle";
import type { Locale } from "./resolve-locale";
import { ZoneMessages } from "./ZoneMessages";
import type { Zone } from "./zones";

/**
 * The client messages of one zone, mounted by that zone's layout.
 *
 * Nesting is deliberate: the root layout mounts `zone="root"` for the chrome it
 * renders outside `{children}` (auth modal, account settings, cookie notice,
 * toaster), and each zone layout mounts its own inside, which adds what the root
 * file does not hold.
 *
 * Only the file's address goes into the page. Given `messages`,
 * `NextIntlClientProvider` would serialise them into every RSC payload: ~120 kB
 * gzipped with each page, most of its weight. The browser keeps the file until
 * the texts change.
 */
export default async function ZoneIntlProvider({ zone, children }: Readonly<{ zone: Zone; children: ReactNode }>) {
  const [locale, now, timeZone] = await Promise.all([getLocale() as Promise<Locale>, getNow(), getTimeZone()]);
  const { version } = await zoneBundle(locale, zone);
  const href = `/bff/messages/${locale}/${zone}?v=${version}`;
  // Alongside the scripts, not after them: the page comes alive when both are here.
  preload(href, { as: "fetch", crossOrigin: "anonymous" });
  return (
    <ZoneMessages zone={zone} href={href} locale={locale} now={now} timeZone={timeZone}>
      {children}
    </ZoneMessages>
  );
}
