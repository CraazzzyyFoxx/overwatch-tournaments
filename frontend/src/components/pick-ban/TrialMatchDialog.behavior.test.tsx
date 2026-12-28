// @vitest-environment happy-dom
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import pickBanService from "@/services/pickBan.service";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type {
  PickBanEntry,
  PickBanKind,
  PickBanResolvedStep,
  PickBanState,
  PickBanTrial,
  PickBanTrialMove
} from "@/types/tournament.types";
import { TrialMatchDialog } from "./TrialMatchDialog";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/hooks/useCatalogEntities", () => ({
  useCatalogEntities: (_game: string, kind: string) => ({
    data:
      kind === "map"
        ? [{ id: 11, name: "Oasis" }]
        : [
            { id: 21, name: "Ana" },
            { id: 22, name: "Echo" }
          ]
  })
}));
vi.mock("@/hooks/useDisciplineMetadata", () => ({ useDisciplineMetadata: () => ({ data: null }) }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { apiError: vi.fn(), dismissFailures: vi.fn() },
  showFailure: vi.fn()
}));

const round = { stage_id: 3, round: 1, third_place: false, best_of: 1 };
const pool = (ids: number[], picked = false): PickBanEntry[] =>
  ids.map((item_id, order) => ({
    id: item_id,
    item_id,
    order,
    round: 1,
    carried_from_round: null,
    action_index: picked ? 0 : null,
    status: picked ? "picked" : "available",
    picked_by_kind: picked ? "team" : null,
    picked_by_team_id: picked ? 1 : null,
    protected_by_kind: null,
    protected_by_team_id: null,
    picked_for_member_id: null
  }));
function state(kind: PickBanKind, team: number, done: boolean): PickBanState {
  const blind = kind === "hero";
  const step: PickBanResolvedStep = {
    index: 0,
    round: 1,
    phase_id: "main",
    step_id: "s0",
    action: blind ? "ban" : "pick",
    actors: blind ? [1, 2] : [1],
    actors_token: null,
    count: 1,
    min: 1,
    blind,
    target: null,
    lifetime: 1,
    timer_seconds: null,
    on_timeout: "random_fill",
    dispute: { enabled: false, max: 0 },
    eligible: {},
    constraints: []
  };
  return {
    session: {
      kind,
      id: 1,
      status: "active",
      first_team_id: 1,
      awaiting_choice: false,
      pending_chooser_team_id: null,
      seed_source: "bracket_slot",
      slot_reserves: null,
      started_at: null,
      current_step_started_at: null,
      paused_at: null
    },
    readiness: { 1: true, 2: true },
    sequence: [step],
    pool: pool(blind ? [21, 22] : [11], !blind && done),
    submissions: [],
    viewer_team_id: done ? null : team,
    viewer_can_act: !done,
    allowed_actions: done ? [] : [blind ? "ban" : "pick"],
    current_step_index: done ? null : 0,
    current_step: done ? null : step,
    expected_action: done ? null : step.action,
    acting_team_ids: done ? [] : [team],
    members: [],
    acting_member_ids: [],
    viewer_member_ids: [],
    member_eligible: null,
    step_progress: null,
    step_deadline: null,
    current_round: 1,
    is_complete: done,
    eligible: null,
    draft_issues: [],
    targets: null,
    sides: [],
    dispute: { available: false, step_index: null, attempts_used: 0, max: 0 },
    undo: {
      requested_by_team_id: null,
      step_index: null,
      item_ids: [],
      action: null,
      encounter_team_id: null
    }
  };
}
function snapshot(moves: PickBanTrialMove[]): PickBanTrial {
  const drafts = moves.filter((m) => m.type === "submit");
  const team = drafts.some((draft) => draft.team === 1 && draft.lock) ? 2 : 1;
  const elect = drafts.some((draft) => draft.team === 2 && draft.lock);
  const elected = moves.some((m) => m.type === "elect_opener");
  const ended = moves.some((m) => m.type === "result");
  const map = state("map", 1, moves.length > 0);
  map.series = {
    ended,
    games: Number(ended),
    totals: {},
    wins: { 1: Number(ended), 2: 0 },
    placements: {}
  };
  const hero = state("hero", team, elect);
  if (elect && !elected && hero.session) {
    hero.viewer_team_id = team;
    Object.assign(hero.session, { awaiting_choice: true, pending_chooser_team_id: team });
  }
  const draft = drafts.find((m) => m.team === team);
  if (draft)
    hero.submissions = [
      {
        encounter_team_id: team,
        team_member_id: null,
        step_index: 0,
        state: draft.lock ? "locked" : "draft",
        attempt: 1,
        items: draft.items
      }
    ];
  return { map, hero, dead_end: null };
}

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
async function open() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: { queries: { retry: false } }
  });
  const render = (open: boolean) =>
    root.render(
      <QueryClientProvider client={client}>
        <TrialMatchDialog
          open={open}
          onOpenChange={render}
          tournamentId={9}
          workspaceId={4}
          discipline="overwatch"
          title="Final"
          round={round}
          configs={[]}
        />
      </QueryClientProvider>
    );
  await act(async () => render(true));
  return render;
}
afterEach(() => {
  act(() => root?.unmount());
  client?.clear();
  host?.remove();
  vi.restoreAllMocks();
});
async function until(check: () => void) {
  await vi.waitFor(
    async () => {
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 0);
        await promise;
      });
      check();
    },
    { interval: 10, timeout: 1800 }
  );
}
function button(name: string) {
  const surface = document.querySelector('[role="alertdialog"]') ?? document;
  const element = [...surface.querySelectorAll("button")].find(
    (el) =>
      el.getAttribute("aria-label")?.startsWith(`${name} —`) ||
      el.textContent?.trim() === name ||
      (el.closest("[data-pick-ban-round]") && el.textContent?.includes(name))
  );
  expect(element, `button: ${name}`).toBeDefined();
  return element!;
}
async function click(name: string) {
  await until(() => expect(button(name).disabled).toBe(false));
  await act(async () => button(name).click());
}
const text = (value: string) => until(() => expect(document.body.textContent).toContain(value));
const inFooter = (name: string) => button(name).closest('[data-slot="dialog-footer"]') !== null;

it("plays both captains on the room board, rewinds and restarts without writing to a live encounter", async () => {
  const live = vi.spyOn(pickBanService, "performPickBanAction");
  const liveDraft = vi.spyOn(pickBanService, "submitDraft");
  const liveElect = vi.spyOn(pickBanService, "electOpener");
  const refused = new Error("Unavailable");
  const preview = vi
    .spyOn(pickBanService, "previewRules")
    .mockImplementation(async (_id, body) => ({
      trial: snapshot(body.trial!.moves!),
      problems: []
    }));
  const last = () => preview.mock.lastCall![1].trial!.moves!;
  await open();
  await text("You’re playing for Team A");
  await click("Oasis");
  // In the scrolled part the button's arrival would bring up a scrollbar.
  expect([inFooter("Oasis"), inFooter("Pick Oasis")]).toEqual([false, true]);
  preview.mockRejectedValueOnce(refused);
  await click("Pick Oasis");
  await until(() =>
    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(refused, expect.objectContaining({ title: "Action failed" }))
  );
  expect(button("Undo move").disabled).toBe(true);
  await click("Pick Oasis");
  await until(() => expect(document.querySelector('input[type="search"]')).not.toBeNull());
  preview.mockRejectedValueOnce(refused);
  await click("Undo move");
  await until(() => expect(notify.apiError).toHaveBeenCalledTimes(2));
  expect(notify.apiError).toHaveBeenLastCalledWith(refused, { title: "Couldn’t apply that move" });
  // "Refresh data" on such a toast must not start the trial over.
  await act(async () => client.invalidateQueries());
  expect(last()).toHaveLength(1);
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    search.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Echo");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelector('[aria-label^="Ana —"]')).toBeNull();
  await act(async () =>
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    )
  );
  expect(search.value).toBe("");
  expect(button("Undo move").disabled).toBe(false);
  await click("Ana");
  await until(() =>
    expect(last().at(-1)).toMatchObject({
      type: "submit",
      team: 1,
      lock: false,
      items: [{ item_id: 21 }]
    })
  );
  await click("Ana");
  await click("Echo");
  await until(() =>
    expect(last().at(-1)).toMatchObject({ type: "submit", items: [{ item_id: 22 }] })
  );
  expect(last()).toHaveLength(2);
  expect(inFooter("Lock the draft")).toBe(true);
  await click("Lock the draft");
  await text("You’re playing for Team B");
  expect(document.querySelector('[data-draft-item="22"]')).toBeNull();
  await click("Ana");
  await click("Lock the draft");
  await text("Choose who opens the next round");
  const elect = document.querySelector('[role="alertdialog"]')!;
  button("Team B opens").focus();
  expect(elect.contains(document.activeElement)).toBe(true);
  await act(async () =>
    button("Team B opens").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    )
  );
  expect(document.querySelector('[role="alertdialog"]')).toBe(elect);
  await click("Undo move");
  await until(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  await click("Ana");
  await click("Lock the draft");
  await click("Team B opens");
  await click("Confirm");
  await text("Who won Oasis?");
  await click("Team A");
  await text("Series finished");
  expect(last()).toMatchObject([
    { type: "act", kind: "map", team: 1, item_id: 11 },
    { type: "submit", team: 1, lock: true, items: [{ item_id: 22 }] },
    { type: "submit", team: 2, lock: true, items: [{ item_id: 21 }] },
    { type: "elect_opener", first_team: 2 },
    { type: "result", winner: 1 }
  ]);
  await click("Undo move");
  await text("Who won Oasis?");
  await click("Start over");
  await text("You’re playing for Team A");
  expect(last()).toEqual([]);
  const seed = preview.mock.calls[0][1].trial!.seed;
  for (const [id, input] of preview.mock.calls)
    expect([id, input]).toMatchObject([
      9,
      { configs: [], rounds: [], trial: { winners: [], round, seed } }
    ]);
  expect(live).not.toHaveBeenCalled();
  expect(liveDraft).not.toHaveBeenCalled();
  expect(liveElect).not.toHaveBeenCalled();
});

it("can leave from the opener prompt and starts a fresh match on the next opening", async () => {
  const first = snapshot([{ type: "act", kind: "map", team: 1, item_id: 11 }]);
  first.hero = { ...state("hero", 1, true), viewer_team_id: 1 };
  first.hero.session = {
    ...first.hero.session!,
    awaiting_choice: true,
    pending_chooser_team_id: 1
  };
  const preview = vi
    .spyOn(pickBanService, "previewRules")
    .mockResolvedValueOnce({ problems: [], trial: first })
    .mockResolvedValueOnce({ problems: [], trial: snapshot([]) });
  const random = vi.spyOn(Math, "random").mockReturnValue(0.1);
  const render = await open();
  await click("Leave trial match");
  await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  random.mockReturnValue(0.2);
  await act(async () => render(true));
  await click("Oasis");
  const [a, b] = preview.mock.calls.map(([, input]) => input.trial!);
  expect(b.moves).toEqual([]);
  expect(b.seed).not.toBe(a.seed);
});

it("offers a retry on load failure and explains a dead end instead of opening the board", async () => {
  const preview = vi
    .spyOn(pickBanService, "previewRules")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({
      problems: [],
      trial: {
        ...snapshot([]),
        dead_end: {
          code: "maps_short",
          kind: "map",
          stage_id: 3,
          round: 1,
          third_place: false,
          map: 1,
          have: 0
        }
      }
    });
  await open();
  await text("Couldn’t load the trial match");
  await click("Retry");
  await text("There aren’t enough maps for this series.");
  expect(preview).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[data-pick-ban-round]")).toBeNull();
});
