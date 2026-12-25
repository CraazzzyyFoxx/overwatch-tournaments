// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { PlayersPagination } from "./PlayersControls";
import { SeasonRow } from "./SeasonRow";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: () => undefined, prefetch: () => undefined, refresh: () => undefined }),
  usePathname: () => "/statistics",
  useSearchParams: () => new URLSearchParams("q=zed&page=3&season_q=fox")
}));

let root: Root;
let container: HTMLDivElement;

const mount = (node: ReactNode) =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {node}
      </NextIntlClientProvider>
    )
  );

beforeEach(() => {
  replace.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("opens and closes the tournaments a player's points came from", async () => {
  await mount(
    <table>
      <tbody>
        <SeasonRow
          row={{
            rank: 4,
            id: 1,
            display: { name: "Fox", tag: "#2130", canonical: "Fox#2130", snapshot: null },
            points: 150,
            tournaments: 7,
            titles: 1,
            podiums: 1,
            counted: [
              {
                tournament_id: 84,
                tournament_name: "Winter Cup",
                tournament_slug: "winter-cup",
                placement: 1,
                field_size: 20,
                points: 150
              }
            ]
          }}
        />
      </tbody>
    </table>
  );
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Counted tournaments: Fox"]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("ul")).toBeNull();

  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const item = container.querySelector("li")!;
  expect(item.querySelector('a[href="/tournaments/winter-cup"]')?.textContent).toBe("Winter Cup");
  expect(item.textContent).toContain("1st of 20");
  expect(item.textContent).toContain("150 points");

  await act(async () => toggle.click());
  expect(container.querySelector("ul")).toBeNull();
});

it("pages the season without moving the all-time table", async () => {
  await mount(<PlayersPagination page={1} totalPages={3} summary="30 players" prefix="season_" />);
  const second = [...container.querySelectorAll("button")].find((button) => button.textContent === "2")!;
  await act(async () => second.click());
  expect(replace).toHaveBeenCalledWith("/statistics?q=zed&page=3&season_q=fox&season_page=2", { scroll: false });
});
