// @vitest-environment happy-dom
//
// The year-in-review row in the real inbox panel: a personal "recap.ready"
// reads as a headline, a count-aware sentence in correct Russian plurals and a
// CTA; clicking it marks it read and goes to /recap/{year}; a payload whose year
// cannot be a route renders a plain, unlinked row.
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { UseNotificationsResult } from "@/hooks/useNotifications";
import type { NotificationItem } from "@/types/notification.types";

import NotificationPanel from "./NotificationPanel";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/link", () => ({
  default: ({
    href,
    onClick,
    children,
    ...rest
  }: {
    href: string;
    onClick?: () => void;
    children: ReactNode;
  }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onClick?.();
        navigated.push(href);
      }}
      {...rest}
    >
      {children}
    </a>
  )
}));
vi.mock("@/hooks/useMinuteClock", () => ({ useMinuteClock: () => null }));
vi.mock("@/components/ui/image", () => ({ default: () => null }));
vi.mock("@/components/notifications/NotificationActions", () => ({
  NotificationActions: () => null
}));
vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (select: (state: unknown) => unknown) =>
    select({ workspaces: [], fetchWorkspaces: () => {}, hostLockedWorkspaceId: null })
}));

const navigated: string[] = [];
const mounted: Root[] = [];

const recap = (payload: Record<string, unknown>, is_read = false): NotificationItem => ({
  id: 7,
  audience: "user",
  kind: "recap.ready",
  payload,
  workspace_id: null,
  published_at: "2026-12-31T09:00:00Z",
  expires_at: null,
  is_read
});

async function render(locale: "en" | "ru", item: NotificationItem, markOneRead = vi.fn()) {
  const inbox = {
    items: [item],
    unreadCount: item.is_read ? 0 : 1,
    isLoading: false,
    hasData: true,
    isError: false,
    isFetching: false,
    retry: () => {},
    markAllRead: () => {},
    markOneRead,
    isMarkingRead: false,
    markingId: null,
    markReadStatus: "idle",
    retryMarkRead: () => {},
    hasMore: false,
    loadMore: () => {},
    isLoadingMore: false,
    isLoadMoreError: false,
    deleteOne: () => {},
    clearRead: () => {},
    isDeleting: false,
    deletingId: null,
    deleteStatus: "idle",
    retryDelete: () => {}
  } satisfies UseNotificationsResult;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push(root);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === "ru" ? ru : en} timeZone="UTC">
        <NotificationPanel inbox={inbox} isPhone={false} onClose={() => {}} />
      </NextIntlClientProvider>
    );
  });
  return container;
}

beforeEach(() => {
  navigated.length = 0;
});

afterEach(async () => {
  await act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

describe("mix.soon in the bell", () => {
  it("names the mix and when it starts", async () => {
    const text = await render("ru", {
      ...recap({
        custom_game_id: 12,
        mix_name: "Пятница",
        scheduled_at: "2026-12-11T16:00:00Z"
      }),
      kind: "mix.soon"
    });

    expect(text.querySelector("ol a")?.textContent).toContain("Микс Пятница скоро начнётся: 11 дек");
  });
});

describe("recap.ready in the bell", () => {
  it("greets by year with the personal counts, and opens the recap marked read", async () => {
    const markOneRead = vi.fn();
    const text = await render(
      "ru",
      recap({ year: 2026, tournaments: 14, series: 73, mixes: 2, rounds: 9 }),
      markOneRead
    );
    const link = text.querySelector<HTMLAnchorElement>('a[href="/recap/2026"]');

    expect(link?.textContent).toContain("Ваши итоги 2026 года готовы!");
    expect(link?.textContent).toContain(
      "14 турниров, 73 серии и целый год воспоминаний. Узнайте, какой титул вы получили."
    );
    expect(link?.textContent).toContain("Открыть Recap");

    await act(async () => link?.click());
    expect(markOneRead).toHaveBeenCalledWith(7);
    expect(navigated).toEqual(["/recap/2026"]);
  });

  it("declines Russian counts by the number, not as a fixed plural", async () => {
    const body = async (tournaments: number, series: number) =>
      (await render("ru", recap({ year: 2026, tournaments, series }))).querySelector("ol a")
        ?.textContent ?? "";

    expect(await body(1, 21)).toContain("1 турнир, 21 серия и");
    expect(await body(2, 3)).toContain("2 турнира, 3 серии и");
    expect(await body(5, 11)).toContain("5 турниров, 11 серий и");
  });

  it("speaks English with the same stats", async () => {
    const link = (
      await render("en", recap({ year: 2026, tournaments: 1, series: 73 }))
    ).querySelector("ol a");

    expect(link?.textContent).toContain("Your 2026 Recap is ready!");
    expect(link?.textContent).toContain("1 tournament, 73 series and a whole year of memories.");
    expect(link?.textContent).toContain("Open Recap");
  });

  it("talks about mixes for a mix-only player and stays gentle when there is almost nothing", async () => {
    const mixOnly = (
      await render("ru", recap({ year: 2026, tournaments: 0, series: 0, mixes: 4, rounds: 31 }))
    ).querySelector("ol a");
    expect(mixOnly?.textContent).toContain("4 микса, 31 раунд и целый год воспоминаний.");
    expect(mixOnly?.textContent).not.toMatch(/\b0 турнир/);

    const quiet = (await render("ru", recap({ year: 2026 }))).querySelectorAll("ol a");
    expect(quiet[quiet.length - 1]?.textContent).toContain(
      "Год выдался тихим, но ваш Recap уже готов."
    );
  });

  it("renders an unlinked generic row when the year is not a valid route", async () => {
    const container = await render("en", recap({ year: "../admin", tournaments: 3 }));

    expect(container.querySelector('a[href*="recap"]')).toBeNull();
    expect(container.querySelector("ol a")).toBeNull();
    expect(container.textContent).toContain(en.notifications.unknownKind);
  });
});

describe("reminders and favourite players in the bell", () => {
  const text = async (locale: "en" | "ru", kind: string, payload: Record<string, unknown>) => {
    const item = { ...recap({ tournament_id: 42, tournament_name: "Cup", ...payload }, true), kind };
    return (await render(locale, item)).querySelector("li a")?.textContent;
  };
  const players = (names: string[], count = names.length) => ({ player_names: names, count });

  it("lists names the reader's way, counts the unlisted ones and agrees the verb", async () => {
    expect(await text("ru", "favorite.registered", players(["Ann#1234"]))).toBe("Ann участвует в турнире Cup");
    expect(await text("ru", "favorite.live", players(["Ann#1", "Bob#2"], 21))).toBe(
      "Ann, Bob и ещё 19 ведут стрим с турнира Cup"
    );
    expect(await text("en", "favorite.playing", players(["Ann#1"]))).toBe("Ann is about to play in Cup");
    expect(await text("en", "favorite.registered", players(["Ann#1", "Bob#2"], 7))).toBe(
      "Ann, Bob, and 5 more are playing in Cup"
    );
  });

  it("names the community of an opened registration, and reads well for an old row without one", async () => {
    const link = async (locale: "en" | "ru", kind: string, payload: Record<string, unknown>) => {
      const item = { ...recap({ tournament_id: 42, tournament_name: "Cup", ...payload }, true), kind };
      return (await render(locale, item)).querySelector('li a[href="/tournaments/42"]');
    };
    const names = (row: Element | null) => [...(row?.querySelectorAll("b") ?? [])].map((name) => name.textContent);
    const full = { workspace_id: 5, workspace_name: "Rivals", node_name: "Solo", closes_at: "2026-12-31T18:00:00Z" };
    // The backend sends `null`, not an absent key, for what it does not know.
    const bare = { workspace_id: 5, workspace_name: "Rivals", node_name: null, closes_at: null };

    for (const locale of ["ru", "en"] as const) {
      const old = await link(locale, "registration.opened", {});
      expect(names(old)).toEqual(["Cup"]);
      expect(old?.textContent).not.toMatch(/none|null|undefined|[{}]/);

      for (const kind of ["registration.opened", "registration.invite"]) {
        const known = await link(locale, kind, full);
        expect(names(known).sort()).toEqual(["Cup", "Rivals"]);
        expect(known?.textContent).toContain("(Solo)");
        expect(known?.textContent).toContain("2026");

        const unknown = await link(locale, kind, bare);
        expect(names(unknown).sort()).toEqual(["Cup", "Rivals"]);
        expect(unknown?.textContent).not.toMatch(/\d|none|null|[(){}]/);
      }

      const asked = await link(locale, "registration.invite", { ...full, asked: true });
      expect(names(asked).sort()).toEqual(["Cup", "Rivals"]);
      expect(asked?.textContent).not.toMatch(/играли|played/);
    }
  });

  it("puts each place beside its player", async () => {
    const placed = { ...players(["Ann#1", "Bob#2"]), places: [1, 3] };
    expect(await text("ru", "favorite.placed", placed)).toBe("Итоги турнира Cup: Ann (1-е место) и Bob (3-е место)");
    expect(await text("en", "favorite.placed", placed)).toBe("Cup results: Ann (1st place) and Bob (3rd place)");
  });

  it("words the reminders, a late match included", async () => {
    const soon = { encounter_id: 87, scheduled_at: "2026-12-31T18:00:00Z", team_names: ["A", "B"] };
    expect(await text("ru", "tournament.tomorrow", {})).toBe("Cup начинается завтра");
    expect(await text("ru", "encounter.soon", soon)).toContain("Матч A — B на Cup скоро начнётся: 31 дек.");
    expect(await text("ru", "encounter.soon", { ...soon, delayed: true })).toContain("Ваш следующий матч A — B");
    expect(await text("en", "check_in.closing", { closes_at: "2026-12-31T18:00:00Z" })).toContain(
      "Check-in for Cup closes soon (Dec 31, 2026"
    );
  });
});

describe("encounter.logs_missing in the bell", () => {
  const text = async (locale: "en" | "ru", payload: Record<string, unknown>) => {
    const match = { encounter_id: 87, tournament_id: 42, tournament_name: "Cup", team_names: ["Nova", "Void"] };
    const item = { ...recap({ ...match, ...payload }), kind: "encounter.logs_missing" };
    return (await render(locale, item)).querySelector('a[href="/tournaments/42/pregame/87"]')?.textContent;
  };

  it("names the maps it knows, counts the rest and says where the files go", async () => {
    const maps = ["King's Row", "Ilios"];
    expect(await text("ru", { missing: 2, maps, log_channel_id: "987654321098765432" })).toContain(
      "Матч Nova — Void на Cup: нет логов карт King's Row, Ilios. Отправьте файлы в Discord-канал для логов или загрузите в комнате матча"
    );
    expect(await text("ru", { missing: 4, maps })).toContain(
      "нет логов карт King's Row, Ilios и ещё 2. Загрузите файлы в комнате матча"
    );
    // The backend sends `null`, not an absent key, for a tournament without a channel.
    expect(await text("ru", { missing: 3, maps: [], log_channel_id: null })).toContain(
      "нет логов 3 карт. Загрузите файлы в комнате матча"
    );
    expect(await text("en", { missing: 1, maps: [] })).toContain("no log for 1 map. Upload the files in the match room");
  });
});

describe("encounter.on_air in the bell", () => {
  it("names both teams and leads to their pre-game room", async () => {
    const item = {
      ...recap({ year: 2026 }),
      kind: "encounter.on_air",
      payload: { encounter_id: 87, tournament_id: 42, tournament_name: "Зимний кубок", team_names: ["Nova", "Void"] }
    };
    const link = (await render("ru", item)).querySelector('a[href="/tournaments/42/pregame/87"]');

    expect(link?.textContent).toContain(
      "Ваш матч Nova — Void на Зимний кубок покажут в эфире. Дождитесь кастера в лобби, потом начинайте карту"
    );
  });
});

describe("an entry's decision in the bell", () => {
  it.each([
    ["registration.incomplete", "Your registration for Cup is missing something. Reason: Add your rank"],
    ["registration.rejected", "Your registration for Cup was rejected. Reason: Add your rank"]
  ])("ends %s with the organizer's reason, when there is one", async (kind, sentence) => {
    const text = async (payload: Record<string, unknown>) =>
      (await render("en", { ...recap({ tournament_id: 3, tournament_name: "Cup", ...payload }), kind })).querySelector(
        'a[href="/tournaments/3/participants"]'
      )?.textContent;
    expect(await text({ reason: "Add your rank" })).toContain(sentence);
    // Rows from before the reason, and an organizer who gave none.
    expect(await text({})).not.toContain("Reason");
  });
});

describe("a duplicate profile in the bell", () => {
  const row = async (locale: "en" | "ru", kind: string, payload: Record<string, unknown>) =>
    (await render(locale, { ...recap(payload, true), kind })).querySelector("li");

  it("asks with the tournaments counted and dated, the date being a UTC day", async () => {
    const text = async (locale: "en" | "ru", tournaments: number, last_played: string | null) => {
      const payload = { player_id: 9, player_name: "Nova", battle_tag: "Nova#2145", tournaments, last_played };
      return (await row(locale, "profile.duplicate", payload))?.querySelector("p")?.innerHTML;
    };
    const warning = "Отвечайте «да», только если профиль ваш: вход станет общим.";
    const title = '<b class="block">Nova#2145 уже есть в другом профиле</b>';

    expect(await text("ru", 24, "2025-03-01")).toBe(
      `${title}Профиль Nova: 24 турнира, последний 1 марта 2025. Это тоже вы? ${warning}`
    );
    expect(await text("ru", 1, "2025-03-01")).toBe(`${title}Профиль Nova: 1 турнир, 1 марта 2025. Это тоже вы? ${warning}`);
    // The backend sends `null`, not an absent key, for tournaments without dates.
    expect(await text("ru", 5, null)).toBe(`${title}Профиль Nova: 5 турниров. Это тоже вы? ${warning}`);
    expect(await text("en", 24, "2025-03-01")).toContain(
      "Profile Nova: 24 tournaments, the last one on March 1, 2025. Is this you too? Say yes only if that profile is yours"
    );
    expect(await text("en", 1, null)).toContain("Profile Nova: 1 tournament. Is this you too?");
  });

  it("asks the other sign-in to agree, and says what a yes gives", async () => {
    const asked = await row("ru", "profile.merge_confirm", { player_id: 5, player_name: "Nova", battle_tag: "Nova#2145" });

    expect(asked?.querySelector("p")?.innerHTML).toBe(
      '<b class="block">Nova просит объединить ваши профили</b>Там вошли через Battle.net как Nova#2145, ' +
        "этот ник указан и у вас. Отвечайте «да», только если оба профиля ваши: вход станет общим."
    );
  });

  it.each([
    [true, 22, "Подтверждено с обоих входов"],
    [false, null, "У второго профиля нет своего входа"]
  ])("takes a superuser from the request to the merge, confirmed_by_both=%s", async (confirmed_by_both, other, who) => {
    const link = (
      await row("ru", "profile.merge_requested", {
        player_id: 5,
        player_name: "Nova",
        other_player_id: 9,
        other_player_name: "Nova#2145",
        battle_tag: "Nova#2145",
        confirmed_by_both,
        auth_user_id: 21,
        other_auth_user_id: other
      })
    )?.querySelector("a");

    expect(link?.getAttribute("href")).toBe("/admin/people/5?merge=9&request=7");
    expect(link?.textContent).toBe(
      `Nova просит объединить свой профиль с профилем Nova#2145. В обоих указан Nova#2145. ${who}. Перед объединением убедитесь, что это один человек.`
    );
  });
});
