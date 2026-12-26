"use client";

import { createContext, use, useMemo, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";

import type { Locale } from "./resolve-locale";
import type { MessageTree, Zone } from "./zones";

const bundles = new Map<string, Promise<MessageTree>>();

/**
 * Never gives up: without its texts the page cannot come alive, and until they arrive the server's HTML stands, with
 * working links.
 */
async function download(href: string): Promise<MessageTree> {
  for (let wait = 1_000; ; wait = Math.min(wait * 2, 30_000)) {
    try {
      const response = await fetch(href);
      if (response.ok) return await response.json();
    } catch {
      // Offline or cut short: the next attempt.
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** One promise per file for the life of the tab: `use` needs the same one on every render. */
function loadBundle(href: string, locale: Locale, zone: Zone): Promise<MessageTree> {
  let bundle = bundles.get(href);
  if (!bundle) {
    // The server renders from the dictionary it already holds. Not a static import: that would ship both languages to
    // the browser, whose build drops this branch.
    bundle =
      typeof window === "undefined"
        ? import("./dictionary").then(({ loadZoneMessages }) => loadZoneMessages(locale, zone))
        : download(href);
    bundles.set(href, bundle);
  }
  return bundle;
}

/** `own` laid over `above`, key by key: a split namespace comes in parts from both files. */
export function mergeMessages(above: MessageTree, own: MessageTree): MessageTree {
  const merged = { ...above };
  for (const [key, value] of Object.entries(own)) {
    const base = merged[key];
    merged[key] = typeof base === "object" && typeof value === "object" ? mergeMessages(base, value) : value;
  }
  return merged;
}

/** What the providers above have loaded: `use-intl` replaces `messages` instead of merging them with its parent's. */
const LoadedMessages = createContext<MessageTree | null>(null);

/** The client half of `ZoneIntlProvider`: loads the zone's file and serves it on top of the root one. */
export function ZoneMessages({
  zone,
  href,
  locale,
  now,
  timeZone,
  children
}: Readonly<{
  zone: Zone;
  href: string;
  locale: Locale;
  now: Date;
  timeZone: string;
  children: ReactNode;
}>) {
  const above = use(LoadedMessages);
  const own = use(loadBundle(href, locale, zone));
  const messages = useMemo(() => (above ? mergeMessages(above, own) : own), [above, own]);
  return (
    <LoadedMessages value={messages}>
      <NextIntlClientProvider locale={locale} now={now} timeZone={timeZone} messages={messages}>
        {children}
      </NextIntlClientProvider>
    </LoadedMessages>
  );
}
