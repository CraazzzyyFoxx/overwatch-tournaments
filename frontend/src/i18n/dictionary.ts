import { en as kitEn, ru as kitRu } from "@craazzzyyfoxx/admin-kit/messages";

import type { Locale } from "./resolve-locale";
import { zoneMessages, type MessageTree, type Zone } from "./zones";

/** Everything the app can say in one language: its own tree plus the kit's strings under `adminKit`. */
export async function loadDictionary(locale: Locale) {
  // Runtime-selected specifier: the locale comes from a cookie / Accept-Language,
  // so this cannot be a static import.
  const appMessages = (await import(`./messages/${locale}.json`)).default;
  return { ...appMessages, ...{ en: kitEn, ru: kitRu }[locale] };
}

/** The part of the dictionary a zone's file carries. */
export async function loadZoneMessages(locale: Locale, zone: Zone): Promise<MessageTree> {
  return zoneMessages(await loadDictionary(locale), zone);
}
