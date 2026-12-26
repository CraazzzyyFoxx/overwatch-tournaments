import { createHash } from "node:crypto";

import { loadZoneMessages } from "./dictionary";
import type { Locale } from "./resolve-locale";
import type { Zone } from "./zones";

interface Bundle {
  body: string;
  /** Hash of the body: the address changes exactly when the texts do. */
  version: string;
}

const bundles = new Map<string, Promise<Bundle>>();

/** A zone's messages as the file the browser caches (`app/bff/messages`); built once per process. */
export function zoneBundle(locale: Locale, zone: Zone): Promise<Bundle> {
  const key = `${locale}/${zone}`;
  let bundle = bundles.get(key);
  if (!bundle) {
    bundle = loadZoneMessages(locale, zone).then((messages) => {
      const body = JSON.stringify(messages);
      return { body, version: createHash("sha256").update(body).digest("hex").slice(0, 12) };
    });
    bundles.set(key, bundle);
  }
  return bundle;
}
