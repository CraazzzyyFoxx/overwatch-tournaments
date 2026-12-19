// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import { apiFetch } from "@/lib/api/fetch";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import type { RecapCatalog, RecapCommunityStory, RecapStory } from "@/types/recap.types";

import Experience from "./RecapExperience";
import { catalog, communityStory, richPlayer, stats, story } from "./fixtures";

vi.mock("@/lib/api/fetch", () => ({ apiFetch: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: Record<string, unknown> & { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));
vi.mock("@/components/recap/RecapCards", () => ({
  default: ({ canPublish, children }: { canPublish: boolean; children: React.ReactNode }) => (
    <div data-testid="cards" data-can-publish={String(canPublish)}>
      {children}
    </div>
  )
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Routes = {
  catalog?: RecapCatalog | ApiError;
  story?: RecapStory | ApiError;
  community?: RecapCommunityStory | ApiError;
};

const fetchMock = vi.mocked(apiFetch);
let container: HTMLDivElement;
let root: Root;

function serve(routes: Routes) {
  fetchMock.mockImplementation(async (path: string) => {
    const body = path.endsWith("/story")
      ? routes.story
      : path.endsWith("/community")
        ? routes.community
        : routes.catalog;
    if (body instanceof ApiError) throw body;
    return new Response(JSON.stringify(body ?? {}), { status: 200 });
  });
}

const refusal = (status: number) => new ApiError(status, [{ msg: "no", code: "no" }]);

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

function RecapExperience(props: ComponentProps<typeof Experience>) {
  return (
    <NextIntlClientProvider locale="ru" timeZone="Europe/Moscow" messages={{}}>
      <Experience {...props} />
    </NextIntlClientProvider>
  );
}

async function show(
  props: { scope?: string | null; community?: boolean; playerId?: string | null } = {}
) {
  await act(async () => {
    root.render(
      <RecapExperience
        year={2026}
        initial={{ scope: null, community: false, playerId: null, ...props }}
      />
    );
  });
  await settle();
}

const key = (name: string) =>
  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
const text = () => (container.textContent ?? "").replaceAll("\u00a0", " ");
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label
  );
const click = (label: string) => act(() => void button(label)?.click());
const position = () => /Слайд (\d+) из (\d+)/.exec(text())?.slice(1).map(Number);

beforeEach(() => {
  // Reduced motion makes counters land immediately, so a test sees the settled slide.
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  window.history.replaceState(null, "", "/recap/2026");
  useAuthModalStore.setState({ isOpen: false, nextPath: "/" });
  fetchMock.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RecapExperience", () => {
  it("draws a skeleton while loading, then opens on the player's own intro", async () => {
    serve({ story: story(richPlayer()) });
    const first = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(first.promise);
    await act(async () => {
      root.render(
        <RecapExperience year={2026} initial={{ scope: null, community: false, playerId: null }} />
      );
    });
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    await act(async () => first.resolve(Response.json(catalog())));
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    expect(text()).toContain("Тестовый Игрок");
    expect(position()).toEqual([1, 9]);
    expect(text()).toContain("Опора команды");
    click("Открыть историю");
    expect(text()).toContain("Лечил больше всех");
  });

  it("moves with the arrow keys and stops at the ends", async () => {
    serve({ catalog: catalog(), story: story(richPlayer()) });
    await show();
    key("ArrowLeft");
    expect(position()?.[0]).toBe(1);
    key("ArrowRight");
    key("ArrowRight");
    expect(position()?.[0]).toBe(3);
    expect(text()).toContain("Подряд");
    click("Соперник");
    expect(text()).toContain("Встречи в финале");
    key("End");
    expect(position()?.[0]).toBe(9);
    key("ArrowRight");
    expect(position()?.[0]).toBe(9);
  });

  it("starts manually without reduced motion and permits play, pause and replay", async () => {
    window.matchMedia = (query) =>
      ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }) as unknown as MediaQueryList;
    serve({ catalog: catalog(), story: story(richPlayer()) });
    await show();
    click("Открыть историю");
    expect(button("Автопоказ")).toBeDefined();
    expect(button("Остановить показ")).toBeUndefined();
    click("Автопоказ");
    expect(button("Остановить показ")).toBeDefined();
    click("Остановить показ");
    expect(button("Автопоказ")).toBeDefined();
    key("End");
    click("Смотреть сначала");
    expect(position()?.[0]).toBe(1);
    expect(button("Автопоказ")).toBeDefined();
  });

  it("times explicit playback independently of reduced motion, pausing for the user and a sealed award", async () => {
    serve({ catalog: catalog(), story: story(richPlayer()) });
    await show();
    vi.useFakeTimers();
    const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    try {
      advance(30000);
      expect(position()?.[0]).toBe(1);
      click("Автопоказ");
      advance(5000);
      click("Остановить показ");
      advance(30000);
      expect(position()?.[0]).toBe(1);
      click("Автопоказ");
      advance(3100);
      expect(position()?.[0]).toBe(2);
      click("Шаг 4: Номинации");
      advance(30000);
      expect(position()?.[0]).toBe(4);
      click("Нажмите, чтобы открыть награду");
      advance(9000);
      expect(position()?.[0]).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the best match reachable inside the facts alongside ordinary highlights", async () => {
    serve({
      catalog: catalog(),
      story: story({
        ...richPlayer(),
        bestMatch: {
          id: "31",
          arena: "Ilios",
          metric: "Лечение",
          value: "12 000",
          detail: "В финале"
        }
      })
    });
    await show();
    click("Шаг 3: Факты");
    click("Матч года");
    expect(container.querySelector('a[href="/matches/31"]')?.textContent).toContain("Открыть матч");
    expect(text()).toContain("В финале");
    click("Ночь");
    expect(text()).toContain("Без перерыва");
  });

  it("opens the whole score sheet directly, including rounds and time below the hour", async () => {
    serve({
      catalog: catalog(),
      story: story({
        stats: stats({ tournaments: 1, series: 2, mixes: 3, maps: 4, rounds: 5, seconds: 900 })
      })
    });
    await show();
    click("Шаг 3: Цифры");
    expect(text()).toContain("Год в цифрах");
    expect(text()).toContain("5раундов в миксах");
    click("Шаг 4: Бой");
    expect(text()).toContain("Год в бою");
    expect(text()).toContain("15 мин");
  });

  it("keeps a 0% win rate for a winless tournament and a winless mix", async () => {
    serve({
      catalog: catalog(),
      story: story({ stats: stats({ tournaments: 1, series: 3, losses: 3, mixes: 1, rounds: 4 }) })
    });
    await show();
    click("Шаг 3: Цифры");
    expect(text()).toContain("Побед в сериях0%");
    expect(text()).toContain("Побед в раундах0%");
  });

  it("omits the win rates when no series or rounds were played", async () => {
    serve({ catalog: catalog(), story: story({ stats: stats({ tournaments: 1 }) }) });
    await show();
    click("Шаг 3: Цифры");
    expect(text()).not.toContain("Побед в сериях");
    expect(text()).not.toContain("Побед в раундах");
  });

  it("leads the community numbers with four big stats and does not repeat them below", async () => {
    serve({
      catalog: catalog(),
      community: communityStory({
        series: 924,
        rounds: 126,
        seconds: 10_503_114,
        heroes: 54,
        mvp: 603
      })
    });
    await show({ community: true });
    click("Шаг 2: Цифры");
    expect(text()).toMatch(/2\s918 ч/);
    expect(text()).toContain("Раундов126");
    // Players lead the big row, so the sections must not list them again.
    expect(text().match(/игроков/g)).toHaveLength(1);
  });

  it("shows a leader-only community snapshot without inventing shares or counts", async () => {
    serve({ catalog: catalog(), community: communityStory() });
    await show({ community: true });
    click("Шаг 3: Герои");
    expect(text()).toContain("Лусио");
    expect(text()).not.toContain("%");
    expect(text()).not.toMatch(/\d+ геро(й|я|ев) в матчах/);
  });

  it("distinguishes fractional rates that would round to the same whole number", async () => {
    const comparison = {
      metric: "Соло-убийства",
      role: "урон",
      player: 1.21,
      average: 0.98,
      peers: 65
    };
    serve({ catalog: catalog(), story: story({ ...richPlayer(), comparison }) });
    await show();
    const total = position()![1]!;
    for (let i = 1; i < total && !text().includes(comparison.metric); i++) key("ArrowRight");
    expect(text()).toContain("1,21");
    expect(text()).toContain("0,98");
  });

  it("hides a rare award until it is opened", async () => {
    serve({ catalog: catalog(), story: story(richPlayer()) });
    await show();
    click("Шаг 4: Номинации");
    expect(text()).not.toContain("Золотой щит");
    expect(text()).toContain("Нажмите, чтобы открыть награду");
    expect(text()).not.toContain("Эту награду получили 3 игрока");
    click("Нажмите, чтобы открыть награду");
    expect(text()).toContain("Легендарная");
    expect(text()).toContain("Эту награду получили 3 игрока");
  });

  it("hands the finale to the cards and lets the owner publish them", async () => {
    serve({ catalog: catalog(), story: story(richPlayer()) });
    await show();
    key("End");
    expect(container.querySelector("[data-testid='cards']")?.getAttribute("data-can-publish")).toBe(
      "true"
    );
    const link = container.querySelector<HTMLInputElement>("input[readonly]");
    expect(link?.value).toBe(`${window.location.origin}/recap/2026?community=1`);
  });

  it("sends a signed-out visitor to the login gate with a same-site way back", async () => {
    serve({ catalog: catalog({ authenticated: false }) });
    await show({ scope: "1" });
    expect(text()).toContain("Войдите, чтобы увидеть свои итоги");
    expect(fetchMock.mock.calls.some(([path]) => String(path).includes("/story"))).toBe(false);
    click("Войти");
    expect(useAuthModalStore.getState()).toMatchObject({
      isOpen: true,
      nextPath: "/recap/2026?scope=1"
    });
  });

  it("shows the public community story to a visitor who is signed out and keeps the URL shareable", async () => {
    serve({ catalog: catalog({ authenticated: false }), community: communityStory() });
    await show({ community: true });
    expect(text()).toContain("Все сообщества");
    expect(fetchMock.mock.calls.map(([path]) => String(path))).not.toContain(
      "/api/v1/recap/2026/story"
    );
    key("End");
    const link = container.querySelector<HTMLInputElement>("input[readonly]");
    expect(link?.value).toBe(`${window.location.origin}/recap/2026?community=1`);
  });

  it("explains an account with no history instead of an empty story, and offers the community", async () => {
    serve({
      catalog: catalog({ years: [{ ...catalog().years[0]!, personal: false }] }),
      community: communityStory()
    });
    await show();
    expect(text()).toContain("Личных итогов за этот год нет");
    click("Итоги сообщества");
    await settle();
    expect(window.location.search).toBe("?community=1");
    expect(text()).toContain("Все сообщества");
  });

  it("ignores a player id from anyone but a superuser", async () => {
    serve({ catalog: catalog({ admin: false }), story: story(richPlayer()) });
    await show({ playerId: "599" });
    const storyCall = fetchMock.mock.calls.find(([path]) => String(path).endsWith("/story"));
    expect(storyCall?.[1]?.query).toEqual({ scope: "all", player_id: undefined });
  });

  it("lets a superuser preview a player, but never publish or share it", async () => {
    const preview = { ...story(richPlayer()), phase: "preview" as const };
    const season = { ...catalog().years[0]!, phase: "preview" as const };
    serve({ catalog: catalog({ admin: true, years: [season] }), story: preview });
    await show({ playerId: "599" });
    const storyCall = fetchMock.mock.calls.find(([path]) => String(path).endsWith("/story"));
    expect(storyCall?.[1]?.query).toMatchObject({ player_id: "599" });
    key("End");
    expect(container.querySelector("[data-testid='cards']")?.getAttribute("data-can-publish")).toBe(
      "false"
    );
    expect(container.querySelector("input[readonly]")).toBeNull();
    expect(text()).toContain("Поделиться можно после открытия итогов");
  });

  it("keeps the player id in the address when the scope changes", async () => {
    const season = catalog().years[0]!;
    serve({ catalog: catalog({ admin: true, years: [season] }), story: story(richPlayer()) });
    await show({ playerId: "599" });
    click("Настройки итогов");
    click("Anak");
    await settle();
    expect(window.location.search).toBe("?scope=1&player_id=599");
  });

  it("says so when the year does not exist, and offers the newest one", async () => {
    serve({ catalog: catalog() });
    await act(async () => {
      root.render(
        <RecapExperience year={2031} initial={{ scope: null, community: false, playerId: null }} />
      );
    });
    await settle();
    expect(text()).toContain("Итогов за 2031 год нет");
    expect(button("Открыть итоги 2026")).toBeDefined();
  });

  it("turns a refused story into the matching screen and retries a failure", async () => {
    serve({ catalog: catalog(), story: refusal(403) });
    await show();
    expect(text()).toContain("Эти итоги вам недоступны");

    act(() => root.unmount());
    root = createRoot(container);
    serve({ catalog: catalog(), story: refusal(500) });
    await show();
    expect(text()).toContain("Не удалось загрузить итоги");
    serve({ catalog: catalog(), story: story(richPlayer()) });
    click("Повторить");
    await settle();
    expect(text()).toContain("Тестовый Игрок");
  });
});
