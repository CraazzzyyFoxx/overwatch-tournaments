// @vitest-environment happy-dom
//
// The mix's recorded rounds, in a room (the default) and as the mix page's own card (`standalone`):
//
//  1. a round's log: its parsed statistics open in the shared match dialog (without the `/matches/{id}` page link, a mix
//     match lives only in its mix), a round with none yet says what its log is doing, and a viewer allowed to file logs
//     gets an upload and an import that target that round's encounter;
//  2. only the newest round of each lobby can be undone, by a writer, after a confirm that says what it does to ranks,
//     and a round that moved them by points shows by how much;
//  3. a round names its lobby once the mix has run more than one, and its map unless the game has only one;
//  4. bans and picks name their heroes, and the player behind each pick, on the mix page once its portraits are pressed.
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { MixLogUpload } from "@/app/balancer/mix/useMixLogUpload";
import type { CustomGameMatch } from "@/services/custom-game.service";

import { MatchHistoryList } from "./MatchHistoryList";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/datetime/client", () => ({ useFormatter: () => ({ relativeTime: () => "just now" }) }));
vi.mock("@/hooks/useCatalogEntities", () => ({
  useCatalogEntities: () => ({
    data: [
      { id: 101, name: "Ana", image_path: null },
      { id: 102, name: "Genji", image_path: null }
    ]
  })
}));
// The dialogs are their own tests' subject: the stubs expose what the row hands them.
vi.mock("@/components/match/MatchStatsDialog", () => ({
  default: ({ matchId, showMatchLink, trigger }: { matchId: number; showMatchLink?: boolean; trigger: React.ReactNode }) => (
    <span data-testid="stats-dialog" data-match-id={matchId} data-match-link={String(showMatchLink ?? true)}>
      {trigger}
    </span>
  ),
}));
vi.mock("@/components/logs/LogUploadDialog", () => ({
  LogUploadDialog: ({ scope, trigger }: { scope: unknown; trigger: React.ReactNode }) => (
    <span data-testid="upload-dialog" data-scope={JSON.stringify(scope)}>
      {trigger}
    </span>
  ),
}));

function match(overrides: Partial<CustomGameMatch> = {}): CustomGameMatch {
  return {
    id: 21,
    teams: [
      { slot: 1, name: "Wolves", score: 1 },
      { slot: 2, name: "Bears", score: 0 },
    ],
    winner_slot: 1,
    map_id: 5,
    map_name: "King's Row",
    map_image_path: null,
    recorded_by: 9,
    recorded_at: "2026-01-01T20:00:00Z",
    points_per_win_applied: null,
    rank_change: null,
    lobby_index: 0,
    bans: [],
    picks: [],
    stats_match_id: null,
    log_state: null,
    match_search: null,
    match_search_error: null,
    ...overrides,
  };
}

type ListOptions = Partial<Omit<ComponentProps<typeof MatchHistoryList>, "matches" | "logUpload">>;

async function mount(
  matches: CustomGameMatch[],
  logUpload: MixLogUpload | null = null,
  options: ListOptions = {}
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={en}>
        <MatchHistoryList
          matches={matches}
          lobbyCount={1}
          canWrite={false}
          undoingMatchId={null}
          discipline="overwatch"
          logUpload={logUpload}
          {...options}
        />
      </NextIntlClientProvider>,
    );
  });
  return container;
}

function byLabel(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)];
}

async function click(node: HTMLElement | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  await act(async () => node.click());
}

const titles = (scope: ParentNode | undefined) =>
  [...(scope?.querySelectorAll("[title]") ?? [])].map((node) => node.getAttribute("title"));

const lobbyLetters = (scope: ParentNode) =>
  [...scope.querySelectorAll('[data-testid="match-lobby"]')].map((node) => node.textContent?.trim());

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("MatchHistoryList log actions", () => {
  it("offers Statistics for a round with a stats match, opening it without the /matches link", async () => {
    const scope = await mount([match({ stats_match_id: 77 })]);

    const dialog = scope.querySelector('[data-testid="stats-dialog"]');
    expect(dialog?.getAttribute("data-match-id")).toBe("77");
    expect(dialog?.getAttribute("data-match-link")).toBe("false");
    expect(dialog?.querySelector('button[aria-label="Statistics"]')).not.toBeNull();
    expect(scope.textContent).not.toContain("Log processing");
  });

  it("shows a chip for the log's state while there are no statistics yet", async () => {
    const processing = await mount([match({ log_state: "processing" })]);
    expect(processing.textContent).toContain("Log processing");
    expect(processing.querySelector('[data-testid="stats-dialog"]')).toBeNull();

    const failed = await mount([match({ log_state: "failed" })]);
    expect(failed.textContent).toContain("Log failed to bind");
  });

  it("shows no chip and no statistics for a round without a log", async () => {
    const scope = await mount([match()]);

    expect(scope.textContent).not.toContain("Log processing");
    expect(scope.textContent).not.toContain("Log failed to bind");
    expect(scope.querySelector('[data-testid="stats-dialog"]')).toBeNull();
  });

  it("drops the chip once statistics exist, whatever the stale log state says", async () => {
    const scope = await mount([match({ stats_match_id: 77, log_state: "processing" })]);

    expect(scope.textContent).not.toContain("Log processing");
  });

  it("gives an uploader a per-round upload scoped to that round's encounter", async () => {
    const scope = await mount([match({ id: 21 }), match({ id: 20 })], {
      customGameId: 4,
      onUploaded: vi.fn(),
      fileUpload: true,
      matchFetch: false,
      matchSearch: false,
      ingestClient: null,
    });

    const scopes = [...scope.querySelectorAll('[data-testid="upload-dialog"]')].map((node) =>
      JSON.parse(node.getAttribute("data-scope") ?? "null"),
    );
    expect(scopes).toEqual([
      { customGameId: 4, encounterId: 21 },
      { customGameId: 4, encounterId: 20 },
    ]);
    expect(scope.querySelector('button[aria-label="Upload log"]')).not.toBeNull();
  });

  it("offers no upload to a viewer who may not file logs", async () => {
    const scope = await mount([match()]);

    expect(scope.querySelector('[data-testid="upload-dialog"]')).toBeNull();
  });

  it("offers no file upload for a game that parses no uploaded log (Deadlock)", async () => {
    const scope = await mount([match()], {
      customGameId: 4,
      onUploaded: vi.fn(),
      fileUpload: false,
      matchFetch: true,
      matchSearch: true,
      ingestClient: null,
    });

    expect(scope.querySelector('[data-testid="upload-dialog"]')).toBeNull();
  });

  it("offers a per-round import by match ID only to a viewer who files logs for a game that fetches matches", async () => {
    const fetching = await mount([match()], {
      customGameId: 4,
      onUploaded: vi.fn(),
      fileUpload: false,
      matchFetch: true,
      matchSearch: true,
      ingestClient: null,
    });
    expect(fetching.querySelector('button[aria-label="Import statistics by match ID"]')).not.toBeNull();

    const notFetching = await mount([match()], {
      customGameId: 4,
      onUploaded: vi.fn(),
      fileUpload: true,
      matchFetch: false,
      matchSearch: false,
      ingestClient: null
    });
    expect(notFetching.querySelector('button[aria-label="Import statistics by match ID"]')).toBeNull();

    const viewer = await mount([match()]);
    expect(viewer.querySelector('button[aria-label="Import statistics by match ID"]')).toBeNull();
  });
});

describe.each([
  ["in a room", false],
  ["on the mix page", true]
])("MatchHistoryList %s", (_, standalone) => {
  it("offers the undo on the newest round of each lobby only", async () => {
    const scope = await mount(
      [match({ id: 12, lobby_index: 0 }), match({ id: 11, lobby_index: 1 }), match({ id: 10, lobby_index: 0 })],
      null,
      { standalone, lobbyCount: 2, canWrite: true, onUndoMatch: vi.fn() }
    );

    const rows = [...scope.querySelectorAll("li")];
    expect(rows.map((row) => byLabel(row, "Undo this match").length)).toEqual([1, 1, 0]);
  });

  it("shows both sides of the points a round moved, by name to a screen reader", async () => {
    const scope = await mount([match({ points_per_win_applied: 50, rank_change: "points" })], null, { standalone });

    expect(scope.querySelector(".text-success")?.textContent).toBe("+50");
    expect(scope.querySelector(".text-danger")?.textContent).toBe("−50");
    expect(scope.querySelector(".text-success")?.closest("[aria-hidden]")).not.toBeNull();
    expect(scope.querySelector(".sr-only")?.textContent).toBe("Winners +50, losers −50");
  });

  it.each([null, "ranker"] as const)("shows no points for a round whose ranks moved by %s", async (rank_change) => {
    const scope = await mount([match({ rank_change })], null, { standalone });

    expect(scope.querySelector(".text-success, .text-danger")).toBeNull();
    expect(scope.textContent).not.toContain("Winners");
  });

  it.each([
    ["ranker", "The ranker's rank changes are taken back."],
    [null, "No rank points were applied."]
  ] as const)("says what undoing takes back when the ranks moved by %s", async (rank_change, text) => {
    const scope = await mount([match({ rank_change })], null, { standalone, canWrite: true, onUndoMatch: vi.fn() });

    await click(byLabel(scope, "Undo this match")[0]);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(text);
  });

  it("names the rank points it gives back, and undoes only after confirming", async () => {
    const onUndoMatch = vi.fn();
    const scope = await mount([match({ id: 9, points_per_win_applied: 25, rank_change: "points" })], null, {
      standalone,
      canWrite: true,
      onUndoMatch
    });

    await click(byLabel(scope, "Undo this match")[0]);
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("moves every player's rank back by 25 points");
    expect(onUndoMatch).not.toHaveBeenCalled();

    await click([...(dialog?.querySelectorAll("button") ?? [])].find((node) => node.textContent === "Undo match"));
    expect(onUndoMatch).toHaveBeenCalledWith(9);
  });

  it("marks each round's lobby once the mix has run more than one, even after dropping back", async () => {
    const both = [match({ id: 12, lobby_index: 0 }), match({ id: 11, lobby_index: 1 })];
    expect(lobbyLetters(await mount(both, null, { standalone, lobbyCount: 2 }))).toEqual(["A", "B"]);
    expect(lobbyLetters(await mount(both, null, { standalone, lobbyCount: 1 }))).toEqual(["A", "B"]);
    expect(lobbyLetters(await mount([match()], null, { standalone, lobbyCount: 1 }))).toEqual([]);
  });

  it("names the map, except in a game that has only one", async () => {
    const named = await mount([match()], null, { standalone });
    expect(named.textContent).toContain("King's Row");

    const single = await mount([match(), match({ id: 20, map_name: null })], null, { standalone, showMap: false });
    expect(single.textContent).toContain("Wolves");
    expect(single.textContent).not.toContain("King's Row");
    expect(single.textContent).not.toContain("No map");
  });

  it("lists the bans in the order they were made, a hero the catalog dropped by its id", async () => {
    const bans = [
      { slot: 2, item_id: 102 },
      { slot: 1, item_id: 101 },
      { slot: 2, item_id: 999 }
    ];
    const scope = await mount([match({ bans })], null, { standalone });
    expect(titles(byLabel(scope, "Bans")[0])).toEqual(["Genji", "Ana", "#999"]);
  });
});

describe("MatchHistoryList rows on the mix page", () => {
  it("shows the picks as portraits in team order, and names the players once they are pressed", async () => {
    const picks = [
      { slot: 2, member_id: 8, name: "Egor", item_id: 102 },
      { slot: 1, member_id: 7, name: "Kiri main", item_id: 101 }
    ];
    const scope = await mount([match({ picks, bans: [{ slot: 1, item_id: 102 }] })], null, { standalone: true });
    const [heroes] = byLabel(scope, "Who played whom");

    expect(titles(heroes)).toEqual(["Ana, Kiri main", "Genji, Egor"]);
    expect(heroes.getAttribute("aria-expanded")).toBe("false");
    expect(byLabel(scope, "Picks")).toHaveLength(0);

    await click(heroes);
    expect(heroes.getAttribute("aria-expanded")).toBe("true");
    const named = [...(byLabel(scope, "Picks")[0]?.querySelectorAll("li") ?? [])];
    expect(named.map((row) => [titles(row)[0], row.textContent?.includes("Kiri main")])).toEqual([
      ["Genji", false],
      ["Ana", true]
    ]);

    await click(heroes);
    expect(byLabel(scope, "Picks")).toHaveLength(0);
  });

  it("offers nothing to open on a round that only has bans", async () => {
    const scope = await mount([match({ bans: [{ slot: 1, item_id: 101 }] })], null, { standalone: true });

    expect(byLabel(scope, "Bans")).toHaveLength(1);
    expect(byLabel(scope, "Who played whom")).toHaveLength(0);
  });

  it("says in words what a round's log is doing", async () => {
    const scope = await mount([match({ log_state: "processing" }), match({ id: 20, log_state: "failed" })], null, {
      standalone: true
    });

    const [processing, failed] = scope.querySelectorAll("li");
    expect(processing.textContent).toContain("Log processing");
    expect(failed.textContent).toContain("Log failed to bind");
  });

  it("keeps statistics and the import reachable by name", async () => {
    const scope = await mount(
      [match({ stats_match_id: 77 })],
      {
        customGameId: 4,
        onUploaded: vi.fn(),
        fileUpload: false,
        matchFetch: true,
        matchSearch: true,
        ingestClient: null
      },
      { standalone: true }
    );

    expect(byLabel(scope, "Statistics")[0]?.closest("[data-match-id]")?.getAttribute("data-match-id")).toBe("77");
    expect(byLabel(scope, "Import statistics by match ID")).toHaveLength(1);
  });
});

describe("MatchHistoryList picks in a room", () => {
  it("writes each player's name beside their hero", async () => {
    const picks = [{ slot: 1, member_id: 7, name: "Kiri main", item_id: 101 }];
    const scope = await mount([match({ picks })]);

    const list = byLabel(scope, "Picks")[0];
    expect(list?.textContent).toContain("Kiri main");
    expect(titles(list)).toEqual(["Ana"]);
  });
});
