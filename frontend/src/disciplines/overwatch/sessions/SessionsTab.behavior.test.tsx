// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/i18n/messages/ru.json";

import { ApiError } from "@/lib/api/error";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import SessionsTab from "./SessionsTab";
import normal from "./__fixtures__/play-days.2026-11-20.json";
import ordinary from "./__fixtures__/play-days.2026-12-06.json";
import spread from "./__fixtures__/play-days.2026-12-19.json";
import record from "./__fixtures__/play-days.2026-12-04.json";
import rankOnly from "./__fixtures__/play-days.rank-only.json";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ getPlayDays: vi.fn(), refreshPlayDays: vi.fn() }));
vi.mock("@/services/user.service", () => ({ default: api }));
let viewer: number | null;
let day: string | null;
const setParams = vi.fn();
vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({
    status: viewer === null ? "anonymous" : "authenticated",
    user: viewer === null ? null : { primaryLinkedPlayer: { playerId: viewer } }
  })
}));
vi.mock("@/hooks/useQueryParams", () => ({
  useQueryParams: () => ({ searchParams: new URLSearchParams(day ? { day } : {}), setParams })
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  usePathname: () => "/users/example",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/components/workspace/scope-pill-store", () => ({ useGameBoundParams: vi.fn() }));
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
async function mount(node: ReactNode = <SessionsTab userId={normal.user_id} />) {
  await act(async () =>
    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <NextIntlClientProvider locale="ru" timeZone="Europe/Moscow" messages={messages}>
            {node}
          </NextIntlClientProvider>
        </QueryClientProvider>
      </StrictMode>
    )
  );
  await tick(8);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  viewer = null;
  day = normal.day;
  api.getPlayDays.mockReset().mockResolvedValue(normal);
  api.refreshPlayDays.mockReset().mockResolvedValue({ enqueued: 1 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.useRealTimers();
});

describe("sessions", () => {
  it("shows the day’s actual sides, score, ties and hero comparison", async () => {
    await mount();
    const text = container.textContent;
    for (const fact of [
      "7–6",
      "1 ничья",
      "Круто",
      "Не очень",
      "Genji: смертей на 29% меньше",
      "5,1 за 10 минут, обычно 7,3",
      "Заходы",
      "Герои"
    ])
      expect(text).toContain(fact);
    const more = [...container.querySelectorAll("button")].find((el) =>
      el.textContent?.startsWith("Ещё")
    )!;
    expect(container.textContent).not.toContain("Tracer");
    await act(async () => more.click());
    expect(container.textContent).toContain("Tracer");
    const mark = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!;
    await act(async () => mark.click());
    expect(setParams).toHaveBeenCalledWith({ day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(api.refreshPlayDays).not.toHaveBeenCalled();
  });
  it("does not turn a missing day into a score or an ordinary day", async () => {
    api.getPlayDays.mockResolvedValue({ ...normal, selected: null });
    await mount();
    expect(container.textContent).toContain("За этот день игр не видно");
    expect(container.textContent).not.toMatch(/0–0|0 игр|Ровный день/);
  });
  it("explains spread games and the hidden ruleset", async () => {
    api.getPlayDays.mockResolvedValue(spread);
    await mount();
    expect(container.textContent).toContain("Это игры за несколько дней, с 15 декабря");
    expect(container.textContent).toContain("только рейтинг 6v6");
    expect(container.querySelector("button[data-spread]")?.getAttribute("aria-label")).toContain(
      "несколько дней"
    );
  });
  it("lets readers select a rank-only day without inventing games", async () => {
    day = rankOnly.day;
    api.getPlayDays.mockResolvedValue(rankOnly);
    await mount();
    expect(
      container.querySelector('button[aria-pressed="true"]')?.getAttribute("aria-label")
    ).toContain("ранг изменился, игр не видно");
    expect(container.textContent).toContain("Игр не видно");
    expect(container.textContent).toContain("Emerald 3 → Emerald 5");
    expect(container.textContent).not.toMatch(/0–0|0%|Слишком мало игр|Ровный день/);
  });
  it("shows ordinary and season records only when supported", async () => {
    api.getPlayDays.mockResolvedValue(ordinary);
    await mount();
    expect(container.textContent).toContain("Ровный день: ничего не выбилось из обычного.");
    api.getPlayDays.mockResolvedValue(record);
    await act(async () => {
      await client.invalidateQueries();
    });
    await tick(8);
    expect(container.textContent).toContain("Рекорды сезона");
    expect(container.textContent).toContain("убийств за игру: 56");
  });
  it.each([true, false])(
    "refreshes the owner once, then stops (timestamp moves: %s)",
    async (moves) => {
      viewer = normal.user_id;
      await mount();
      expect(api.refreshPlayDays).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("Обновляем данные");
      if (moves)
        api.getPlayDays.mockResolvedValue({
          ...normal,
          accounts: normal.accounts.map((a) => ({ ...a, fetched_at: "2026-12-24T11:00:00Z" }))
        });
      for (let i = 0; i < (moves ? 1 : 16); i++) await tick(3050);
      expect(container.textContent).not.toContain("Обновляем данные");
      const calls = api.getPlayDays.mock.calls.length;
      expect(calls).toBeGreaterThan(1);
      await tick(9100);
      expect(api.getPlayDays).toHaveBeenCalledTimes(calls);
      expect(api.refreshPlayDays).toHaveBeenCalledTimes(1);
      expect(api.getPlayDays.mock.calls.every((args) => args[3] === normal.day)).toBe(true);
    }
  );
  it("waits for all enqueued accounts instead of stopping at the first new timestamp", async () => {
    viewer = normal.user_id;
    api.refreshPlayDays.mockResolvedValue({ enqueued: 2 });
    const first = normal.accounts[0];
    const second = { ...first, social_account_id: first.social_account_id + 1 };
    const newer = "2026-12-24T11:00:00Z";
    api.getPlayDays.mockResolvedValue({ ...normal, accounts: [first, second] });
    await mount();
    api.getPlayDays.mockResolvedValue({
      ...normal,
      accounts: [{ ...first, fetched_at: newer }, second]
    });
    await tick(3050);
    expect(container.textContent).toContain("Обновляем данные");
    api.getPlayDays.mockResolvedValue({
      ...normal,
      accounts: [first, second].map((a) => ({ ...a, fetched_at: newer }))
    });
    await tick(3050);
    expect(container.textContent).not.toContain("Обновляем данные");
    const calls = api.getPlayDays.mock.calls.length;
    await tick(6100);
    expect(api.getPlayDays).toHaveBeenCalledTimes(calls);
  });
  it("does not mistake an open unranked account for a closed career", async () => {
    day = null;
    api.getPlayDays.mockResolvedValue({
      ...normal,
      day: null,
      days: [],
      earlier: null,
      later: null,
      selected: null,
      accounts: [{ ...normal.accounts[0], status: "private", is_public: true }]
    });
    await mount();
    expect(container.textContent).toContain("Сессий пока не видно");
    expect(container.textContent).not.toContain("Профиль карьеры закрыт");
  });
  it("keeps the previous day and keyboard focus while loading another", async () => {
    await mount();
    const next = normal.days.find((d) => d.day !== normal.day)!;
    const mark =
      container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[
        normal.days.indexOf(next)
      ];
    day = next.day;
    mark.focus();
    api.getPlayDays.mockImplementation(() => new Promise(() => {}));
    await mount();
    expect(mark.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(mark);
    expect(container.querySelector('[aria-busy="true"] article')?.textContent).toContain("Genji");
  });
  it("keeps an observed rank move on a day with only one visible game", async () => {
    api.getPlayDays.mockResolvedValue({
      ...normal,
      selected: { ...normal.selected, games: 1, good: [normal.selected.good[0]], bad: [] }
    });
    await mount();
    expect(container.textContent).toContain("Emerald 3 → Emerald 2");
    expect(container.textContent).not.toContain("Слишком мало игр");
  });
  it("adds up the two seasons of a day one of them ended on", async () => {
    const [ranked, quick] = normal.selected.queues;
    const queues = [
      { ...ranked, won: 3, games: 5 },
      { ...ranked, won: 2, lost: 0, tied: 0, games: 2, season: 26 },
      quick
    ];
    api.getPlayDays.mockResolvedValue({ ...normal, selected: { ...normal.selected, queues } });
    await mount();
    const figures = [...container.querySelectorAll("dl > div")].map((el) => el.textContent);
    expect(figures.filter((text) => text?.startsWith("Рейтинг"))).toEqual([
      "Рейтинг5–17 игр, 1 ничья"
    ]);
  });
  it("lists the heroes of a day on which nobody was played for ten minutes", async () => {
    const characters = normal.selected.characters.slice(-3);
    const selected = { ...normal.selected, characters, good: [], bad: [] };
    api.getPlayDays.mockResolvedValue({ ...normal, selected });
    await mount();
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(container.textContent).not.toContain("Ещё");
  });
  it("does not tell a visitor that a closed profile is not linked", async () => {
    day = null;
    api.getPlayDays.mockResolvedValue({
      ...normal,
      is_visible: true,
      day: null,
      days: [],
      earlier: null,
      selected: null,
      accounts: []
    });
    await mount();
    expect(container.textContent).toContain("игровой профиль закрыт или игр ещё не было");
    viewer = normal.user_id;
    await mount();
    expect(container.textContent).toContain("Нет привязанного аккаунта Overwatch");
  });
  it.each([
    [true, "Сессии видны всем"],
    [false, "Сессии видны только вам"]
  ])("tells the owner who sees the sessions and opens the switch (shown: %s)", async (is_visible, note) => {
    viewer = normal.user_id;
    useAccountSettingsModalStore.getState().close();
    api.getPlayDays.mockResolvedValue({ ...normal, is_visible });
    await mount();
    expect(container.textContent).toContain(note);
    const link = [...container.querySelectorAll("button")].find((el) => el.textContent === "Настройки приватности")!;
    await act(async () => link.click());
    expect(useAccountSettingsModalStore.getState()).toMatchObject({ isOpen: true, activeTab: "privacy" });
  });
  it("explains a private direct link to a stranger", async () => {
    viewer = 9999;
    api.getPlayDays.mockRejectedValue(
      new ApiError(403, [{ code: "forbidden", msg: "sessions_private" }])
    );
    await mount();
    expect(container.textContent).toContain("Игрок не показывает свои сессии");
    expect(api.refreshPlayDays).not.toHaveBeenCalled();
  });
});
