// @vitest-environment happy-dom

import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { CustomGameDiscordPost, MixEvening } from "@/services/custom-game.service";

import { EveningSummary } from "./EveningSummary";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);

type Player = MixEvening["players"][number];

const player = (id: number, name: string, wins: number, games: number, rest: Partial<Player> = {}): Player => ({
  workspace_member_id: id,
  display: { name, tag: null, canonical: null, snapshot: null },
  games,
  wins,
  rank_change: null,
  stats: null,
  ...rest
});

const evening = (overrides: Partial<MixEvening> = {}): MixEvening => ({
  matches: 7,
  rank_by: "points",
  stat_codes: [],
  stat_matches: 0,
  players: [
    player(1, "Nova", 6, 7, { rank_change: 250 }),
    player(2, "Kestrel", 5, 7, { rank_change: 0 }),
    player(3, "Dune", 3, 7, { rank_change: -50 })
  ],
  ...overrides
});

const post = (overrides: Partial<CustomGameDiscordPost> = {}): CustomGameDiscordPost => ({
  id: 1,
  slot: "summary",
  kind: "mix.summary",
  status: "posted",
  url: "https://discord.com/channels/1/2/3",
  error: null,
  created_at: "2027-01-02T20:00:00Z",
  ...overrides
});

async function mount(props: Partial<ComponentProps<typeof EveningSummary>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <EveningSummary
          evening={evening()}
          discipline="overwatch"
          viewer={null}
          onRepeat={null}
          discord={null}
          {...props}
        />
      </NextIntlClientProvider>
    );
  });
  return container;
}

const heads = (scope: ParentNode) => [...scope.querySelectorAll("thead th")].map((cell) => cell.textContent);
const rows = (scope: ParentNode) =>
  [...scope.querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent));
const button = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === name) ?? null;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("EveningSummary", () => {
  it("counts the evening and keeps the server's order of its players", async () => {
    const scope = await mount();

    expect(scope.textContent).toContain("7 matches");
    expect(scope.textContent).toContain("3 players");
    expect(heads(scope)).toEqual(["Player", "Wins", "Rank change"]);
    expect(rows(scope)).toEqual([
      ["Nova", "6 of 7", "+250"],
      ["Kestrel", "5 of 7", "0"],
      ["Dune", "3 of 7", "−50"]
    ]);
  });

  describe("moved by the ranker", () => {
    const ranked = evening({
      rank_by: "ranker",
      players: [player(1, "Nova", 6, 7), player(2, "Kestrel", 5, 7), player(3, "Dune", 3, 7)]
    });

    it("shows the reader their own total and says nothing of anybody else's", async () => {
      const scope = await mount({ evening: ranked, viewer: { memberId: 2, rankChange: 37 } });

      expect(rows(scope)).toEqual([
        ["Nova", "6 of 7", ""],
        ["KestrelYou", "5 of 7", "+37"],
        ["Dune", "3 of 7", ""]
      ]);
      expect(scope.textContent).toContain("You see only your own change.");
    });

    it.each([
      ["a guest", null],
      ["a player it did not move", { memberId: 2, rankChange: null }]
    ])("has no rank column for %s", async (_who, viewer) => {
      const scope = await mount({ evening: ranked, viewer });
      expect(heads(scope)).toEqual(["Player", "Wins"]);
      expect(scope.textContent).not.toContain("ranker");
    });
  });

  it("has no rank column when nothing moved, whatever the reader's own read says", async () => {
    const scope = await mount({ evening: evening({ rank_by: null }), viewer: { memberId: 1, rankChange: 5 } });
    expect(heads(scope)).toEqual(["Player", "Wins"]);
  });

  it("puts statistics beside whoever has them and says how many matches they cover", async () => {
    const scope = await mount({
      discipline: "deadlock",
      evening: evening({
        rank_by: null,
        stat_codes: ["kills", "player_damage", "new_stat"],
        stat_matches: 5,
        players: [player(1, "Nova", 6, 7, { stats: { kills: 41, player_damage: 182_400.4 } }), player(2, "Dune", 3, 7)]
      })
    });

    expect(heads(scope)).toEqual(["Player", "Wins", "Kills", "Hero damage", "new_stat"]);
    expect(rows(scope)).toEqual([
      ["Nova", "6 of 7", "41", "182,400", "—"],
      ["Dune", "3 of 7", "—", "—", "—"]
    ]);
    expect(scope.textContent).toContain("5 of 7 matches have statistics.");
  });

  it("offers the repeat and the post only to whom the page hands them", async () => {
    expect((await mount()).querySelectorAll("button")).toHaveLength(0);

    const onRepeat = vi.fn();
    const onPost = vi.fn();
    const scope = await mount({ onRepeat, discord: { post: null, pending: false, onPost } });
    await act(async () => button(scope, "Repeat the mix")?.click());
    await act(async () => button(scope, "Send to Discord")?.click());
    expect([onRepeat.mock.calls.length, onPost.mock.calls.length]).toEqual([1, 1]);
  });

  it("follows the post: on its way, standing with a link, refused with the reason", async () => {
    const discord = (value: CustomGameDiscordPost | null, sending = false) => ({
      post: value,
      pending: sending,
      onPost: vi.fn()
    });

    // The region is there before the first send, or its first result would go unannounced.
    const before = await mount({ discord: discord(null) });
    expect(before.querySelector('[role="status"]')).not.toBeNull();
    const sending = await mount({ discord: discord(post(), true) });
    expect(sending.querySelector('[role="status"]')?.textContent).toBe("Posting…");
    expect(sending.textContent).not.toContain("Open in Discord");

    const pending = await mount({ discord: discord(post({ status: "pending", url: null })) });
    expect(button(pending, "Send to Discord")?.disabled).toBe(true);

    const posted = await mount({ discord: discord(post()) });
    expect(button(posted, "Send again")?.disabled).toBe(false);
    expect(posted.querySelector('a[href="https://discord.com/channels/1/2/3"]')?.textContent).toBe("Open in Discord");

    const failed = await mount({ discord: discord(post({ status: "failed", url: null, error: "Missing Access" })) });
    expect(failed.textContent).toContain("Missing Access. Check the bot's permissions");
    expect(button(failed, "Send to Discord")?.disabled).toBe(false);
  });
});
