import { describe, expect, it } from "vitest";

import type { RecapCatalog, RecapSeason } from "@/types/recap.types";

import { archiveSeasons, communityEntry, menuSeason, nextCampaignChange } from "./RecapEntryModel";

const season = (patch: Partial<RecapSeason> & Pick<RecapSeason, "year">): RecapSeason => ({
  asOf: `${patch.year}-12-25`,
  phase: "open",
  personal: true,
  scopes: [{ id: "all", name: "Все сообщества", personal: false }],
  ...patch
});
const catalog = (years: RecapSeason[], patch: Partial<RecapCatalog> = {}): RecapCatalog => ({
  years,
  authenticated: true,
  admin: false,
  ...patch
});

const at = (iso: string) => Date.parse(iso);

describe("menuSeason", () => {
  it("is empty without a catalog, with no years, or when the viewer has no story of their own", () => {
    const now = at("2026-12-26T12:00:00Z");
    expect(menuSeason(undefined, now)).toBeNull();
    expect(menuSeason(catalog([]), now)).toBeNull();
    expect(menuSeason(catalog([season({ year: 2026, personal: false })]), now)).toBeNull();
  });

  it("opens on Dec 25 00:00 Moscow time, not a moment before", () => {
    const open = season({ year: 2026 });
    expect(menuSeason(catalog([open]), at("2026-12-24T20:59:59Z"))).toBeNull();
    expect(menuSeason(catalog([open]), at("2026-12-24T21:00:00Z"))).toBe(open);
  });

  it("runs through Jan 31 Moscow time inclusive and is gone at Feb 1 00:00 MSK", () => {
    const frozen = season({ year: 2026, phase: "frozen" });
    expect(menuSeason(catalog([frozen]), at("2027-01-31T20:59:59Z"))).toBe(frozen);
    expect(menuSeason(catalog([frozen]), at("2027-01-31T21:00:00Z"))).toBeNull();
  });

  it("takes the year from the catalog, so a later year needs no code change", () => {
    const next = season({ year: 2031, phase: "frozen" });
    expect(menuSeason(catalog([next]), at("2032-01-15T00:00:00Z"))).toBe(next);
  });

  it("hides a preview from anyone but an admin, and an admin's preview needs no start date but still ends", () => {
    const preview = season({ year: 2026, phase: "preview" });
    expect(menuSeason(catalog([preview]), at("2026-11-01T00:00:00Z"))).toBeNull();
    expect(menuSeason(catalog([preview], { admin: true }), at("2026-11-01T00:00:00Z"))).toBe(
      preview
    );
    expect(menuSeason(catalog([preview], { admin: true }), at("2027-01-31T21:00:00Z"))).toBeNull();
  });

  it("falls through to the previous year while it is still inside its January", () => {
    const previous = season({ year: 2025, phase: "frozen" });
    const current = season({ year: 2026 });
    expect(menuSeason(catalog([current, previous]), at("2026-01-10T00:00:00Z"))).toBe(previous);
    expect(menuSeason(catalog([current, previous]), at("2026-12-26T00:00:00Z"))).toBe(current);
  });
});

describe("nextCampaignChange", () => {
  it("names the next start, then the end, so an open menu can retire the card on time", () => {
    const years = [season({ year: 2026 })];
    const start = at("2026-12-24T21:00:00Z");
    const end = at("2027-01-31T21:00:00Z");
    expect(nextCampaignChange(catalog(years), at("2026-12-01T00:00:00Z"))).toBe(start);
    expect(nextCampaignChange(catalog(years), start)).toBe(end);
    expect(nextCampaignChange(catalog(years), end)).toBeNull();
  });

  it("ignores years the viewer cannot see or has no story for", () => {
    const now = at("2026-12-01T00:00:00Z");
    expect(nextCampaignChange(undefined, now)).toBeNull();
    expect(nextCampaignChange(catalog([season({ year: 2026, phase: "preview" })]), now)).toBeNull();
    expect(nextCampaignChange(catalog([season({ year: 2026, personal: false })]), now)).toBeNull();
  });
});

describe("archiveSeasons", () => {
  it("lists every opened personal year and leaves a preview to the account menu, even for an admin", () => {
    const years = [
      season({ year: 2026, phase: "preview" }),
      season({ year: 2025, phase: "frozen" }),
      season({ year: 2024, phase: "frozen", personal: false }),
      season({ year: 2023, phase: "frozen" })
    ];
    expect(archiveSeasons(catalog(years)).map((s) => s.year)).toEqual([2025, 2023]);
    expect(archiveSeasons(catalog(years, { admin: true })).map((s) => s.year)).toEqual([
      2025, 2023
    ]);
    expect(archiveSeasons(undefined)).toEqual([]);
  });
});

describe("communityEntry", () => {
  it("finds the newest recap that covers the workspace and links its scoped community page", () => {
    const scoped = (year: number, id: string) =>
      season({ year, scopes: [{ id, name: "x", personal: false }] });
    const entry = communityEntry(
      catalog([scoped(2026, "9"), scoped(2025, "3"), scoped(2024, "3")]),
      3
    );
    expect(entry?.season.year).toBe(2025);
    expect(entry?.href).toBe("/recap/2025?scope=3&community=1");
  });

  it("skips a preview year for everyone and falls back to the last opened one", () => {
    const scoped = (year: number, phase: "preview" | "frozen") =>
      season({ year, phase, scopes: [{ id: "3", name: "x", personal: false }] });
    const years = [scoped(2026, "preview"), scoped(2025, "frozen")];
    expect(communityEntry(catalog(years, { admin: true }), 3)?.season.year).toBe(2025);
    expect(communityEntry(catalog([scoped(2026, "preview")], { admin: true }), 3)).toBeNull();
  });

  it("does not match a workspace id as a substring of another scope", () => {
    const years = [season({ year: 2026, scopes: [{ id: "13", name: "x", personal: false }] })];
    expect(communityEntry(catalog(years), 3)).toBeNull();
    expect(communityEntry(undefined, 3)).toBeNull();
  });
});
