// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { buildTeamViews } from "@/lib/draft/room-model";
import type { DraftViewParams } from "@/lib/draft/workspace-model";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { DraftBoard, DraftPick, DraftPlayer } from "@/types/draft.types";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
      { has: () => false }
    )
}));

const { FinishedDraft } = await import("./FinishedDraft");

const ref = (role: string) => ({ dimension: "player_role", role });
const player = (id: number, team: number, role: string, captain = false) =>
  ({
    id,
    display: { name: `P${id}`, tag: null, canonical: null, snapshot: null },
    primary_role: ref(role),
    secondary_roles: [],
    captain_role: captain ? ref(role) : null,
    role_ranks: { [role]: 3000 },
    role_sub_roles: {},
    role_top_characters: {},
    effective_rank: 3000,
    status: "picked",
    is_captain: captain,
    drafted_by_team_id: team
  }) as unknown as DraftPlayer;
const pick = (no: number, round: number, team: number, playerId: number, role: string, extra: Partial<DraftPick> = {}) =>
  ({
    id: no,
    overall_no: no,
    round_no: round,
    pick_in_round: 1,
    draft_team_id: team,
    picked_player_id: playerId,
    target_role: ref(role),
    status: "completed",
    ...extra
  }) as unknown as DraftPick;

// Team 1 is captained by its tank, team 2 picked one; the second round ran backwards.
const board = {
  session: {
    id: 1,
    status: "completed",
    format: "snake",
    settings_json: {},
    roster_shape: { slots: { tank: 1, damage: 2 }, team_size: 3, flex_slots: 0, has_role_slots: true }
  },
  teams: [
    { id: 1, name: "One", draft_position: 1 },
    { id: 2, name: "Two", draft_position: 2 }
  ],
  picks: [
    pick(1, 1, 1, 11, "damage"),
    pick(2, 1, 2, 21, "tank", { is_autopick: true }),
    pick(3, 2, 2, 22, "damage", { is_autopick: true, is_admin_override: true }),
    pick(4, 2, 1, 12, "damage")
  ],
  players: [
    player(10, 1, "tank", true),
    player(11, 1, "damage"),
    player(12, 1, "damage"),
    player(20, 2, "damage", true),
    player(21, 2, "tank"),
    player(22, 2, "damage")
  ],
  current_pick: null
} as unknown as DraftBoard;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Room({
  wide,
  params,
  board
}: Readonly<{ wide: boolean; params: Partial<DraftViewParams>; board: DraftBoard }>) {
  const [viewParams, setViewParams] = useState<DraftViewParams>({
    role: "all",
    sort: "rank",
    view: "pool",
    pool: "available",
    teams: "rosters",
    query: "",
    ...params
  });
  return (
    <FinishedDraft
      board={board}
      teamViews={buildTeamViews(board)}
      wide={wide}
      viewParams={viewParams}
      onViewParamsChange={(patch) => setViewParams((current) => ({ ...current, ...patch }))}
      followed={new Set()}
      onToggleFollow={() => {}}
      myTeamId={null}
      profileId={null}
      onOpenProfile={() => {}}
      divisionGrid={{ tiers: [] }}
      ontology={OW_METADATA}
    />
  );
}

function open(params: Partial<DraftViewParams> = {}, wide = true, snapshot = board) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root?.render(<Room wide={wide} params={params} board={snapshot} />));
}

const teams = () => [...document.querySelectorAll<HTMLElement>("[data-team]")].map((row) => Number(row.dataset.team));
const seats = () => [...document.querySelectorAll<HTMLElement>("[data-player-name]")];
const ids = (nodes: HTMLElement[]) => nodes.map((node) => Number(node.dataset.playerName));
const bright = () => ids(seats().filter((node) => !node.className.includes("opacity-35")));
const press = (label: string) => {
  const button = [...document.querySelectorAll("button")].find((node) => node.getAttribute("aria-label")?.startsWith(label));
  if (!button) throw new Error(`no button ${label}`);
  act(() => button.click());
};

describe("FinishedDraft", () => {
  test("every player stands once, with the pick that brought them; an override outranks the autopick it replaced", () => {
    open();
    expect(ids(seats()).sort((a, b) => a - b)).toEqual([10, 11, 12, 20, 21, 22]);
    const title = (id: number) => seats().find((node) => Number(node.dataset.playerName) === id)?.title;
    expect(title(11)).toContain("finished.made.pick:1");
    expect(title(21)).toContain("finished.made.auto:2");
    expect(title(22)).toContain("finished.made.override:3");
    expect(title(10)).toContain("captain");
  });

  test("a round's name puts the teams in the order they picked in it, and a second press puts them back", () => {
    open({ teams: "order" });
    expect(teams()).toEqual([1, 2]);
    press("teams.order.roundTitle:2");
    expect(teams()).toEqual([2, 1]);
    press("teams.order.roundTitle:2");
    expect(teams()).toEqual([1, 2]);
  });

  test("a role lights its picks and keeps every team; a name leaves only the team it is in", () => {
    open({ role: "tank" });
    expect(teams()).toEqual([1, 2]);
    // Team 1's tank is its captain: seated, never picked.
    expect(bright()).toEqual([21]);
    act(() => root?.unmount());

    open({ query: "p12" });
    expect(teams()).toEqual([1]);
    expect(bright()).toEqual([12]);
    act(() => root?.unmount());

    open({ query: "nobody" });
    expect(teams()).toEqual([]);
    expect(document.body.textContent).toContain("pool.empty.filteredTitle");
  });

  test("without role slots nobody holds a role, and a filter left from the live room does not dim them all", () => {
    const allFlex = {
      ...board,
      session: { ...board.session, roster_shape: { slots: { flex: 3 }, team_size: 3, flex_slots: 3, has_role_slots: false } },
      picks: board.picks.map((entry) => ({ ...entry, target_role: null }))
    } as unknown as DraftBoard;
    open({ role: "tank" }, true, allFlex);
    expect(bright()).toHaveLength(6);
    expect(seats().some((seat) => /Tank|Damage/i.test(seat.title))).toBe(false);
  });

  test("a narrow screen reads the rounds as one list in pick order", () => {
    open({ teams: "order" }, false);
    expect(ids(seats())).toEqual([11, 21, 22, 12]);
    expect(document.querySelectorAll("h3")).toHaveLength(2);
    act(() => root?.unmount());

    open({ teams: "order", role: "damage" }, false);
    expect(ids(seats())).toEqual([11, 22, 12]);
    expect(document.querySelectorAll("h3")).toHaveLength(0);
  });
});
