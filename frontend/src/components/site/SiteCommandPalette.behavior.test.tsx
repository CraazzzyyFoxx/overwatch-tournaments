// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChartColumn } from "lucide-react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { FoundPlayer, SiteSearch } from "@/types/search.types";

import { useSitePaletteOpen } from "./shell-store";
import { SiteCommandPalette } from "./SiteCommandPalette";

const push = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => vi.fn());
const tournaments = vi.hoisted(() => ({ getActive: vi.fn(), listTournaments: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({
    prefetch: _prefetch,
    ...rest
  }: ComponentProps<"a"> & { prefetch?: boolean | null }) => <a {...rest} />
}));
vi.mock("@/services/search.service", () => ({ default: { search } }));
vi.mock("@/services/tournament.service", () => ({ default: tournaments }));
vi.mock("@/components/ui/sidebar", () => ({ useSidebar: () => ({ isMobile: false }) }));
vi.mock("@/components/site/SiteSidebar", () => ({
  useSiteNavGroups: () => [
    [{ key: "analytics", href: "/tournaments/analytics", icon: ChartColumn }]
  ]
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const NOTHING = { rank: 0, total: 0, results: [] };
const player = (id: number, name: string, over: Partial<FoundPlayer> = {}): FoundPlayer => ({
  id,
  name,
  parts: [name],
  avatar_url: null,
  tournaments_count: 0,
  account: null,
  ...over
});
const answer = (over: Partial<SiteSearch> = {}): SiteSearch => ({
  similar: false,
  players: NOTHING,
  tournaments: NOTHING,
  teams: NOTHING,
  workspaces: NOTHING,
  ...over
});
const players = (...results: FoundPlayer[]) => ({ rank: 10, total: results.length, results });

let root: Root;

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  search.mockReset().mockResolvedValue(answer());
  push.mockReset();
  tournaments.getActive.mockResolvedValue({ results: [] });
  tournaments.listTournaments.mockResolvedValue({ results: [] });
  useWorkspaceStore.setState({ hostLockedWorkspaceId: null, statsScope: "all", workspaces: [] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  useSitePaletteOpen.setState({ open: false });
  document.body.replaceChildren();
  vi.useRealTimers();
});

/** The debounce, then the request it starts and the notice of its answer: each waits for the render before it. */
async function settle() {
  for (const ms of [200, 1, 1]) await act(async () => vi.advanceTimersByTimeAsync(ms));
}

async function mount({ open = true } = {}) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
          <SiteCommandPalette />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  if (open) await act(async () => useSitePaletteOpen.setState({ open: true }));
  await settle();
}

const field = () => document.querySelector<HTMLInputElement>("[cmdk-input]")!;
const rows = () => [...document.querySelectorAll<HTMLAnchorElement>("[cmdk-item]")];
/** A row as it is read out: its picture's initials are not. */
const spoken = (row: Element) => {
  const copy = row.cloneNode(true) as Element;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return copy.textContent;
};
const names = () => rows().map(spoken);
const headings = () =>
  [...document.querySelectorAll("[cmdk-group-heading]")].map((node) => node.textContent);

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = (target: EventTarget, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
    );
  });

describe("the site search", () => {
  it("opens by the K key on any layout, but not over another text field", async () => {
    await mount({ open: false });
    const elsewhere = document.body.appendChild(document.createElement("input"));

    await press(elsewhere, { key: "л", code: "KeyK", ctrlKey: true });
    expect(field()).toBeNull();
    await press(document.body, { key: "л", code: "KeyK", ctrlKey: true });
    expect(field()).not.toBeNull();
    await press(field(), { key: "л", code: "KeyK", ctrlKey: true });
    expect(field()).toBeNull();
  });

  it.each([
    ["nothing was found yet", []],
    ["the answer to a shorter word is shown", ["an"]]
  ])(
    "opens by Enter the first row of the answer to what was typed, while %s",
    async (_, before) => {
      await mount();
      for (const text of before) {
        search.mockResolvedValueOnce(answer({ players: players(player(1, "Ana#1")) }));
        await type(text);
        await settle();
        expect(names()).toEqual(["Ana#1"]);
      }

      search.mockResolvedValueOnce(answer({ players: players(player(2, "Anak#2")) }));
      await type("anak");
      await press(field(), { key: "Enter" });
      expect(push).not.toHaveBeenCalled();
      await settle();

      expect(push.mock.calls).toEqual([["/users/Anak-2"]]);
      expect(field()).toBeNull();
    }
  );

  it("puts the closest kind first and says by which account a player was found", async () => {
    search.mockResolvedValue(
      answer({
        players: {
          rank: 20,
          total: 1,
          results: [
            player(1, "Chinx#1", {
              tournaments_count: 3,
              account: { provider: "twitch", handle: "nikolay365" },
              parts: ["", "nik", "olay365"]
            })
          ]
        },
        workspaces: {
          rank: 0,
          total: 1,
          results: [
            {
              id: 5,
              name: "Nik",
              slug: "nik",
              icon_url: null,
              tournaments_count: 0,
              parts: ["", "Nik", ""]
            }
          ]
        }
      })
    );
    await mount();
    await type("nik");
    await settle();

    expect(headings()).toEqual(["Сообщества", "Игроки"]);
    expect(names()[1]).toBe("Chinx#1nikolay365 в Twitch3 турнира");
    expect(rows()[1].querySelector("mark")?.textContent).toBe("nik");
  });

  it("finds a section on either layout, and then offers no look-alike players", async () => {
    search.mockResolvedValue(
      answer({ similar: true, players: { ...players(player(1, "Anal#1")), rank: 40 } })
    );
    await mount();
    await type("fyfkbn");
    await settle();
    expect(headings()).toEqual(["Разделы"]);
    expect(rows()[0].getAttribute("href")).toBe("/tournaments/analytics");
    expect(rows()[0].querySelector("mark")?.textContent).toBe("Аналит");

    await type("anall");
    await settle();
    expect(headings()).toEqual(["Точных совпадений нет, похожие игроки"]);
  });

  it("says that the search failed and repeats it", async () => {
    search.mockRejectedValueOnce(new Error("offline"));
    await mount();
    await type("nik");
    await settle();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Не удалось выполнить поиск");

    search.mockResolvedValueOnce(answer({ players: players(player(1, "Nik#1")) }));
    // By the keyboard: the list must leave Enter to a button in focus.
    await press(alert.querySelector("button")!, { key: "Enter" });
    await settle();
    expect(names()).toEqual(["Nik#1"]);
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps what was opened, players saved by the old search included, until it is cleared", async () => {
    localStorage.setItem("player-search-history", JSON.stringify([{ id: 7, name: "Old#7" }]));
    search.mockResolvedValue(answer({ players: players(player(1, "Nik#1")) }));
    await mount();
    expect(names()).toEqual(["Old#7"]);
    await type("n");
    await press(field(), { key: "Enter" });
    await settle();
    expect(push).not.toHaveBeenCalled(); // one letter found nothing, the rows under it are not its answer
    await type("nik");
    await settle();
    await act(async () => rows()[0].click());
    await settle();
    expect(push).toHaveBeenCalledWith("/users/Nik-1");

    await act(async () => useSitePaletteOpen.setState({ open: true }));
    await settle();
    expect(rows().map((row) => row.getAttribute("href"))).toEqual(["/users/Nik-1", "/users/Old-7"]);

    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Очистить")!
        .click()
    );
    expect(rows()).toEqual([]);
    expect(JSON.parse(localStorage.getItem("player-search-history")!)).toEqual([]);
  });

  it("leaves a modified click to the browser and stays open", async () => {
    search.mockResolvedValue(answer({ players: players(player(1, "Nik#1")) }));
    await mount();
    await type("nik");
    await settle();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    await act(async () => rows()[0].dispatchEvent(click));
    await settle();
    expect(click.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(field()).not.toBeNull();
  });

  it.each([
    ["a click", "click", 0, [["/users?query=nik"]]],
    ["a middle click, which opens a tab", "auxclick", 1, []]
  ])(
    "opens the full list over every community, as the search looked, by %s",
    async (_, kind, button, pushed) => {
      useWorkspaceStore.setState({ statsScope: "workspace", currentWorkspaceId: 3 });
      search.mockResolvedValue(
        answer({ players: { rank: 10, total: 26, results: [player(1, "Nik#1")] } })
      );
      await mount();
      await type("nik");
      await settle();
      expect(search).toHaveBeenCalledWith("nik", "all", expect.anything());
      expect(names()).toEqual(["Nik#1", "Все 26 игроков"]);

      const press = new MouseEvent(kind, { bubbles: true, cancelable: true, button });
      await act(async () => rows()[1].dispatchEvent(press));
      await settle();
      expect(useWorkspaceStore.getState().statsScope).toBe("all");
      expect(push.mock.calls).toEqual(pushed);
      expect(press.defaultPrevented).toBe(pushed.length > 0);
    }
  );

  it("searches a community's own site only", async () => {
    useWorkspaceStore.setState({ hostLockedWorkspaceId: 9 });
    await mount();
    await type("nik");
    await settle();
    expect(search).toHaveBeenCalledWith("nik", 9, expect.anything());
    expect(tournaments.listTournaments).toHaveBeenCalledWith({ workspaceId: 9, perPage: 3 });
  });
});
