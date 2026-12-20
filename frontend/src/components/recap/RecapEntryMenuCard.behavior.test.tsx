// @vitest-environment happy-dom
//
// The account menu's recap card: only inside the campaign, gone at Feb 1 00:00
// Moscow time even while the menu stays open, closes the menu on selection,
// and keeps a tasteful fallback when the hero portrait is missing or broken.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Popover } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { RecapCatalog, RecapSeason } from "@/types/recap.types";

import { recapEntryCatalogKey } from "./RecapEntryCatalog";
import { RecapEntryMenuCard } from "./RecapEntryMenuCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({ href, prefetch: _prefetch, ...props }: { href: string; prefetch?: boolean }) => (
    <a href={href} {...props} />
  )
}));
vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({ status: "authenticated", user: { id: 1 } })
}));
vi.mock("@/lib/api/fetch", () => ({
  apiFetch: () => Promise.reject(new Error("the catalog is seeded, never fetched"))
}));

const season = (patch: Partial<RecapSeason> = {}): RecapSeason => ({
  year: 2026,
  asOf: "2026-12-25",
  phase: "open",
  personal: true,
  scopes: [],
  heroImage: "https://cdn.example/heroes/ana.png",
  ...patch
});

let root: Root;
let container: HTMLDivElement;
const onOpenChange = vi.fn();

async function mount(catalog: RecapCatalog) {
  const client = new QueryClient();
  client.setQueryData(recapEntryCatalogKey(1), catalog);
  const tree: ReactNode = (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={en}>
        <Popover open onOpenChange={onOpenChange}>
          <RecapEntryMenuCard />
        </Popover>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  await act(async () => root.render(tree));
}

const card = () => container.querySelector("a");
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onOpenChange.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("RecapEntryMenuCard", () => {
  it("shows the wordmark for the dynamic year and opens the viewer's own story, closing the menu", async () => {
    vi.setSystemTime(Date.parse("2026-12-26T12:00:00Z"));
    await mount({ years: [season()], authenticated: true, admin: false });

    expect(card()?.getAttribute("href")).toBe("/recap/2026");
    expect(card()?.textContent).toContain("My 2026");
    expect(card()?.textContent).toContain("Your year in review");
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example/heroes/ana.png"
    );

    await act(async () => card()?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("is absent before Dec 25 Moscow time and appears at that instant", async () => {
    vi.setSystemTime(Date.parse("2026-12-24T20:59:00Z"));
    await mount({ years: [season()], authenticated: true, admin: false });
    expect(card()).toBeNull();

    await tick(60_000);
    expect(card()).not.toBeNull();
  });

  it("disappears at Feb 1 00:00 Moscow time while the menu stays open", async () => {
    vi.setSystemTime(Date.parse("2027-01-31T20:59:00Z"));
    await mount({ years: [season({ phase: "frozen" })], authenticated: true, admin: false });
    expect(card()).not.toBeNull();

    await tick(59_000);
    expect(card()).not.toBeNull();
    await tick(1_000);
    expect(card()).toBeNull();
  });

  it("is absent for a viewer without a story of their own", async () => {
    vi.setSystemTime(Date.parse("2026-12-26T12:00:00Z"));
    await mount({ years: [season({ personal: false })], authenticated: true, admin: false });
    expect(card()).toBeNull();
  });

  it("hides a preview from regular players even after Dec 25", async () => {
    vi.setSystemTime(Date.parse("2026-12-26T12:00:00Z"));
    await mount({ years: [season({ phase: "preview" })], authenticated: true, admin: false });
    expect(card()).toBeNull();
  });

  it("allows an admin to see a preview before launch", async () => {
    vi.setSystemTime(Date.parse("2026-12-13T12:00:00Z"));
    await mount({ years: [season({ phase: "preview" })], authenticated: true, admin: true });
    expect(card()?.textContent).toContain("Preview");
  });

  it("falls back to a decorative mark when the portrait is absent", async () => {
    vi.setSystemTime(Date.parse("2026-12-26T12:00:00Z"));
    await mount({ years: [season({ heroImage: null })], authenticated: true, admin: false });
    expect(card()).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("keeps the card available if the portrait fails to load", async () => {
    vi.setSystemTime(Date.parse("2026-12-26T12:00:00Z"));
    await mount({ years: [season()], authenticated: true, admin: false });
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    await act(async () => void img?.dispatchEvent(new Event("error")));
    expect(container.querySelector("img")).toBeNull();
    expect(card()).not.toBeNull();
  });
});
