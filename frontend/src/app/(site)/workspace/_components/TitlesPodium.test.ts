// @vitest-environment happy-dom
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import { formatterFor } from "@/lib/datetime/formatter";
import type { UserProfile } from "@/types/user.types";
import { TitlesPodium } from "./TitlesPodium";

vi.mock("@/lib/datetime/server", () => ({
  getFormatter: async () => formatterFor("en", "UTC")
}));
const getUserProfile = vi.hoisted(() => vi.fn());
vi.mock("@/services/user.service", () => ({ default: { getUserProfile } }));

const CHAMPIONS = [
  { id: 1, name: "Askhay#21578", value: 4 },
  { id: 2, name: "ToR#22245", value: 3 },
  { id: 3, name: "Katan#21331", value: 3 },
  { id: 4, name: "MiniMe#2864", value: 2 },
  { id: 5, name: "Oikawa#21544", value: 1 }
];

/** Askhay's profile names a main character, ToR's none; Katan's cannot be read. */
const PROFILES = {
  1: {
    tournaments_count: 52,
    maps_total: 777,
    most_played_character: { id: 7, name: "Sombra", image_path: "/heroes/sombra.png" }
  },
  2: { tournaments_count: 12, maps_total: 140, most_played_character: null }
} as unknown as Record<number, UserProfile>;

it("stands the top three on the podium with their main character and career, and #4–5 under it", async () => {
  getUserProfile.mockImplementation(async (id: number) => {
    const found = PROFILES[id];
    if (!found) throw new Error("404");
    return found;
  });
  const { prelude } = await prerender(
    createElement(
      NextIntlClientProvider,
      { locale: "en", messages, timeZone: "UTC", now: new Date("2026-01-01T00:00:00Z") },
      await TitlesPodium({ players: CHAMPIONS, profileGame: "overwatch" })
    )
  );
  const root = document.createElement("div");
  root.innerHTML = await new Response(prelude).text();

  // Only the three on the podium show a career, so only theirs is read.
  expect(getUserProfile.mock.calls).toEqual([
    [1, "overwatch", "all"],
    [2, "overwatch", "all"],
    [3, "overwatch", "all"]
  ]);

  const [podium, rows] = root.querySelectorAll("ol");
  const places = Array.from(podium.children);
  expect(places.map((place) => place.querySelector("a")?.getAttribute("href"))).toEqual([
    "/users/Askhay-21578",
    "/users/ToR-22245",
    "/users/Katan-21331"
  ]);
  expect(places.map((place) => place.querySelector("[data-count]")?.textContent)).toEqual(["4", "3", "3"]);
  expect(places.map((place) => place.querySelector(".lucide-crown") !== null)).toEqual([true, false, false]);

  expect(places[0].querySelector("img")?.getAttribute("src")).toContain("sombra");
  expect(places[0].textContent).toContain("52 tournaments · 777 maps");
  // No main character: the initial, the career still read.
  expect(places[1].querySelector("img")).toBeNull();
  expect(places[1].querySelector('span[aria-hidden="true"]')?.textContent).toBe("T");
  expect(places[1].textContent).toContain("12 tournaments · 140 maps");
  // A profile that could not be read leaves the initial and no career.
  expect(places[2].querySelector('span[aria-hidden="true"]')?.textContent).toBe("K");
  expect(places[2].textContent).not.toContain("tournaments");

  expect(rows.getAttribute("start")).toBe("4");
  expect(Array.from(rows.querySelectorAll("a"), (link) => link.getAttribute("href"))).toEqual([
    "/users/MiniMe-2864",
    "/users/Oikawa-21544"
  ]);
  expect(rows.textContent).toContain("2×");
  // The bar is scaled to the leader's four titles.
  expect(rows.querySelector('[style*="width"]')?.getAttribute("style")).toContain("width:50%");
});
