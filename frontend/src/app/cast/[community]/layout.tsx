import type { Metadata } from "next";
import type { ReactNode } from "react";

import ZoneIntlProvider from "@/i18n/ZoneIntlProvider";

/** A community's broadcast: tools for a caster and pictures for OBS, nothing to find in a search. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Paints nothing: under it are the caster's panel and the scenes, which lie see-through over the game. */
export default function CastLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <ZoneIntlProvider zone="cast">{children}</ZoneIntlProvider>;
}
