// @vitest-environment happy-dom
//
// The Round schedule block of the stage editor's Settings page (P7,
// wireframes §7 DATA box).
//
// A match carried only a round number; organizers published times in Discord
// and the public page could not group matches by day. The minimal model is one
// planned time per ROUND — because a round is what an organizer schedules —
// with a per-match override in the match editor for the one series that moved.
//
// What is pinned here:
//  1. the rows are every round of the stage's format, generated or not (a
//     Swiss round paired later, a grand final), named the way the bracket names
//     them (a lower-bracket round is "LB Round 1", not "-1"); another stage's
//     matches never leak in;
//  2. a round time is a draft of the editor's one SaveBar: Save sends it as the
//     stage's round plan (`round_schedule`) — the backend moves the round's
//     matches and stamps later ones — after the stage's own fields, and
//     refreshes the views that render it;
//  3. a match moved on its own is not silently overwritten: the save asks
//     first. Confirming overwrites it; cancelling keeps it (sent as
//     `keep_encounter_ids`) and still schedules the rest.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { utcToZonedInput, zonedInputToUtc } from "@/lib/workspace/timezone";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import type { StageUpdateInput } from "@/types/admin.types";
import type { Encounter } from "@/types/encounter.types";
import type { Stage } from "@/types/tournament.types";

import BracketTabPage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getStages = vi.fn();
const getTournament = vi.fn();
const getStagesProgress = vi.fn();
const getTeams = vi.fn();
const getEncounters = vi.fn();
const updateEncounter = vi.fn();
const updateStage = vi.fn();
const invalidateWorkspace = vi.fn();

vi.mock("@/services/admin.service", () => ({
  default: {
    getStages: (...args: unknown[]) => getStages(...args),
    getTournament: (...args: unknown[]) => getTournament(...args),
    getStagesProgress: (...args: unknown[]) => getStagesProgress(...args),
    updateEncounter: (...args: unknown[]) => updateEncounter(...args),
    updateStage: (...args: unknown[]) => updateStage(...args),
    getStagePlannedRounds: vi.fn().mockResolvedValue([])
  }
}));

vi.mock("@/services/team.service", () => ({
  default: { getAll: (...args: unknown[]) => getTeams(...args) }
}));

vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getEncounters(...args) }
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: () => true, isSuperuser: true })
}));

vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => false }));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/admin/tournaments/84/bracket",
  useParams: () => ({ id: "84" }),
  useSearchParams: () => new URLSearchParams("stage=10")
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: unknown;
    prefetch?: boolean | null;
  }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  )
}));

// Partial: the schedule's query reads the real key factory from this module.
vi.mock("@/lib/tournament/workspace-query-keys", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  invalidateTournamentWorkspace: (...args: unknown[]) => invalidateWorkspace(...args)
}));

/** An 8-team double elimination: upper rounds 1..3, lower -1..-4. */
function playoffStage(): Stage {
  return {
    id: 10,
    tournament_id: 84,
    name: "Playoff",
    description: null,
    stage_type: "double_elimination",
    max_rounds: 4,
    order: 0,
    node_id: 1,
    status: "live",
    is_published: true,
    ranking_preset: null,
    tiebreak_order: null,
    scoring: {
      win: null,
      draw: null,
      loss: null,
      preset: "points",
      columns: [{ key: "score", label: "Счёт", public: true, better: "higher" }],
      placement_points: [],
      formula: "score"
    },
    swiss_bye_points: null,
    swiss_qualify_wins: null,
    swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset",
    seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    // Round 2's plan: the time its matches share, #6 moved off it.
    round_schedule: { "2": "2026-05-02T15:00:00.000Z" },
    challonge_id: null,
    challonge_slug: null,
    items: [
      {
        id: 100,
        stage_id: 10,
        name: "Bracket",
        type: "single_bracket",
        order: 0,
        inputs: Array.from({ length: 8 }, (_, index) => ({
          id: 200 + index,
          stage_item_id: 100,
          slot: index + 1,
          input_type: "final",
          team_id: index + 1,
          winner_from_stage_item_id: null,
          winner_position: null,
          team: null
        }))
      }
    ]
  } as unknown as Stage;
}

function encounter(
  id: number,
  round: number,
  scheduledAt: string | null,
  stageId = 10
): Encounter {
  return {
    id,
    created_at: new Date(0),
    updated_at: null,
    name: `Match ${id}`,
    home_team_id: 1,
    away_team_id: 2,
    score: { home: 0, away: 0 },
    round,
    best_of: 3,
    tournament_id: 84,
    stage_id: stageId,
    stage_item_id: 100,
    challonge_id: null,
    status: "open",
    closeness: null,
    has_logs: false,
    result_status: "none",
    scheduled_at: scheduledAt,
    started_at: null,
    ended_at: null,
    played_at: null,
    is_live: false,
    is_final: false,
    current_map_index: null,
    confirmed_at: null,
    matches: [],
    teams: [],
    home_team: { id: 1, name: "Alpha" } as Encounter["home_team"],
    away_team: { id: 2, name: "Bravo" } as Encounter["away_team"],
    tournament: { id: 84, name: "Cup" } as Encounter["tournament"],
    stage: null,
    stage_item: null
  };
}

/**
 * Round 1: four unscheduled matches. Round 2: two matches sharing 15:00 UTC
 * except #6, which was moved to 18:00 — the individual override. Round -1: the
 * lower bracket, so the labels have to be signed. The last row belongs to
 * ANOTHER stage and must not appear.
 */
const ENCOUNTERS = [
  encounter(1, 1, null),
  encounter(2, 1, null),
  encounter(3, 1, null),
  encounter(4, 1, null),
  encounter(5, 2, "2026-05-02T15:00:00.000Z"),
  encounter(6, 2, "2026-05-02T18:00:00.000Z"),
  encounter(7, -1, null),
  encounter(8, 1, null, 20)
];

const VIEWER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

let container: HTMLDivElement;
let root: Root;

async function settle(times = 12) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function mount(stage: Stage = playoffStage(), encounters: Encounter[] = ENCOUNTERS) {
  getStages.mockResolvedValue([stage]);
  getTournament.mockResolvedValue({ id: 84, name: "Cup" });
  getStagesProgress.mockResolvedValue([
    { stage_id: stage.id, total: encounters.filter((e) => e.stage_id === stage.id).length, completed: 0, items: [] }
  ]);
  getTeams.mockResolvedValue({ results: [] });
  getEncounters.mockResolvedValue({ results: encounters, total: encounters.length });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={client}>
          <BracketTabPage />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await settle();
  return client;
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error("nothing to click");
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    (element as HTMLElement).click();
  });
  await settle(4);
}

/** The round's row, addressed by the accessible name of its date field. */
function row(label: string): HTMLTableRowElement {
  const found = dateLabels()
    .find((element) => element.textContent === `Start time for ${label}`)
    ?.closest("tr");
  if (!(found instanceof HTMLTableRowElement)) throw new Error(`no row for round "${label}"`);
  return found;
}

/** The `sr-only` labels naming each row's date trigger. */
function dateLabels(): HTMLLabelElement[] {
  return [...container.querySelectorAll<HTMLLabelElement>("label")].filter((element) =>
    (element.textContent ?? "").startsWith("Start time for ")
  );
}

/** The clock half of the row's picker — its only text input. */
function timeField(label: string): HTMLInputElement {
  const input = row(label).querySelector("input");
  if (!(input instanceof HTMLInputElement)) throw new Error(`no time field for "${label}"`);
  return input;
}

/** The date half — the popover trigger, which prints the chosen day. */
function dateTrigger(label: string): HTMLButtonElement {
  const button = row(label).querySelector("button");
  if (!(button instanceof HTMLButtonElement)) throw new Error(`no date trigger for "${label}"`);
  return button;
}

/** Today on the viewer's clock — the day an empty picker adopts when only a
 *  time is typed into it. */
function todayAt(time: string): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${time}`;
}

/** The SaveBar's primary button: the round times save with the rest of the stage. */
function saveButton(): HTMLButtonElement {
  const button = [
    ...(container
      .querySelector('[role="region"][aria-label="Unsaved changes"]')
      ?.querySelectorAll("button") ?? [])
  ].find((element) => (element.textContent ?? "").trim() === "Save changes");
  if (!(button instanceof HTMLButtonElement)) throw new Error("the SaveBar is not showing");
  return button;
}

/** The input a visible `<label>` names. */
function field(text: string): HTMLInputElement {
  const label = [...container.querySelectorAll("label")].find(
    (element) => (element.textContent ?? "").trim() === text
  );
  const input = label ? document.getElementById(label.htmlFor) : null;
  if (!(input instanceof HTMLInputElement)) throw new Error(`no field labelled "${text}"`);
  return input;
}

/** Types into a controlled input the way React hears it. */
async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(2);
}

function roundLabels(): string[] {
  return dateLabels().map((element) =>
    (element.textContent ?? "").replace("Start time for ", "")
  );
}

function dialogButton(text: string): HTMLElement | null {
  const dialog = document.querySelector('[role="alertdialog"]');
  return (
    [...(dialog?.querySelectorAll<HTMLElement>("button") ?? [])].find(
      (element) => (element.textContent ?? "").trim() === text
    ) ?? null
  );
}

/** The `round_schedule` bodies the stage PATCHes carried, in call order. */
function plans(): StageUpdateInput["round_schedule"][] {
  // `vi.fn()` erases the signature; this mock stands in for `adminService.updateStage(id, StageUpdateInput)`.
  const calls = updateStage.mock.calls as [number, StageUpdateInput][];
  return calls.flatMap(([, payload]) => (payload.round_schedule ? [payload.round_schedule] : []));
}

beforeEach(() => {
  vi.clearAllMocks();
  if (root) {
    act(() => root.unmount());
    container.remove();
  }
  updateEncounter.mockResolvedValue(undefined);
  updateStage.mockResolvedValue(playoffStage());
});

describe("Stage editor third-place setting", () => {
  const control = () => container.querySelector<HTMLButtonElement>('[role="switch"][id$="-third-place"]');

  it("saves the opt-in and invalidates the generated template", async () => {
    const stage = playoffStage();
    const client = await mount(stage, []);
    const key = adminQueryKeys.stageBracketTemplate(stage.id);
    client.setQueryData(key, { custom: false });
    updateStage.mockResolvedValue({ ...stage, third_place_match: true });
    expect(control()?.getAttribute("aria-checked")).toBe("false");
    await click(control());
    await click(saveButton());
    expect(updateStage).toHaveBeenCalledWith(stage.id, expect.objectContaining({ third_place_match: true }));
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it.each([
    { custom: true, encounters: [], hint: en.adminBracket.settings.thirdPlaceCustom },
    { custom: false, encounters: ENCOUNTERS, hint: en.adminBracket.settings.thirdPlaceLocked }
  ])("explains the lock for custom=$custom", async ({ custom, encounters, hint }) => {
    await mount({ ...playoffStage(), has_custom_bracket: custom }, encounters);
    expect(control()?.disabled).toBe(true);
    expect(container.textContent).toContain(hint);
  });

  it("does not offer the option in non-elimination stages", async () => {
    await mount({ ...playoffStage(), stage_type: "swiss" }, []);
    expect(control()).toBeNull();
  });
});

describe("Stage editor round schedule", () => {
  it("lists the rounds of an individual Swiss stage like a Swiss's", async () => {
    const stage = {
      ...playoffStage(),
      stage_type: "individual_swiss",
      max_rounds: 5,
      pairing_mode: "score",
      playoff_team_count: 4
    } as unknown as Stage;
    await mount(stage, [encounter(1, 1, null), encounter(2, 1, null), encounter(3, 2, null)]);

    // Rounds 3-5 are paired later, and can be scheduled now.
    expect(roundLabels()).toEqual(["Round 1", "Round 2", "Round 3", "Round 4", "Round 5"]);
    expect(row("Round 1").textContent).toContain("2");
    expect(row("Round 3").textContent).toContain("not created yet");
  });

  it("offers every round of the bracket, named as the bracket names it", async () => {
    await mount();

    expect(roundLabels()).toEqual([
      "UB Round 1",
      "UB Semifinal",
      "UB Final",
      "LB Round 1",
      "LB Round 2",
      "LB Round 3",
      "LB Final",
      "Grand Final"
    ]);
    // Four matches in round 1 — the fifth belongs to stage 20.
    expect(row("UB Round 1").textContent).toContain("4");
    // The moved match is called out where the count is.
    expect(row("UB Semifinal").textContent).toContain("1 moved");
    expect(row("Grand Final").textContent).toContain("not created yet");
  });

  it("shows a cleared round as unscheduled even when a kept match still carries a time", async () => {
    // Round 2's plan was cleared while #5 and #6 kept their own times.
    await mount({ ...playoffStage(), round_schedule: {} });

    expect(timeField("UB Semifinal").value).toBe("");
    expect(row("UB Semifinal").textContent).toContain("2 moved");
  });

  it("prefills a round not generated yet with its planned time", async () => {
    await mount({ ...playoffStage(), round_schedule: { "4": "2026-05-03T12:00:00.000Z" } });

    const local = utcToZonedInput("2026-05-03T12:00:00.000Z", VIEWER_ZONE);
    expect(timeField("Grand Final").value).toBe(local.slice(11));
  });

  it("prefills a round with its planned time", async () => {
    await mount();

    expect(timeField("UB Round 1").value).toBe("");
    // The picker shows round 2's plan on the viewer's clock — derived from the
    // same conversion, so the claim holds in any zone.
    const local = utcToZonedInput("2026-05-02T15:00:00.000Z", VIEWER_ZONE);
    expect(timeField("UB Semifinal").value).toBe(local.slice(11));
    expect(dateTrigger("UB Semifinal").textContent).toContain(
      String(Number(local.slice(8, 10)))
    );
  });

  it("writes nothing until Save, then the chosen time as the round's plan", async () => {
    await mount();

    // An empty picker takes today's date, so the clock alone names an instant.
    await type(timeField("UB Round 1"), "18:00");

    expect(updateStage).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Unsaved changes: Round schedule");

    await click(saveButton());

    const expected = zonedInputToUtc(todayAt("18:00"), VIEWER_ZONE);
    expect(plans()).toEqual([{ rounds: { 1: expected }, keep_encounter_ids: [] }]);
    // The backend moves the matches; none is written one by one.
    expect(updateEncounter).not.toHaveBeenCalled();
    // The bracket and the matches views render these times.
    expect(invalidateWorkspace).toHaveBeenCalled();
  });

  it("saves the stage and its round times in one go, the stage first", async () => {
    await mount();
    updateStage.mockResolvedValue({ ...playoffStage(), name: "Finals" });

    await type(field("Name"), "Finals");
    await type(timeField("UB Round 1"), "18:00");
    await click(saveButton());

    expect(updateStage).toHaveBeenCalledTimes(2);
    expect(updateStage.mock.calls[0][1]).toMatchObject({ name: "Finals" });
    expect(updateStage.mock.calls[0][1]).not.toHaveProperty("round_schedule");
    expect(Object.keys(plans()[0]?.rounds ?? {})).toEqual(["1"]);
  });

  it("asks before overwriting a match that was moved on its own", async () => {
    await mount();

    // Minutes no zone offset can turn into either saved whole-hour time.
    await type(timeField("UB Semifinal"), "20:07");
    await click(saveButton());

    // Nothing written yet — the question comes first.
    expect(updateEncounter).not.toHaveBeenCalled();
    const dialogs = document.querySelectorAll('[role="alertdialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].textContent).toContain("Overwrite 1 individual time?");
    // The round is named inside the plural, so the question says WHICH round.
    expect(dialogs[0].textContent).toContain(
      "1 match in UB Semifinal was moved on its own"
    );

    await click(dialogButton("Overwrite all"));

    // The whole round, the moved match included.
    expect(Object.keys(plans()[0]?.rounds ?? {})).toEqual(["2"]);
    expect(plans()[0]?.keep_encounter_ids).toEqual([]);
  });

  it("keeps the moved match and still schedules the rest when the question is declined", async () => {
    await mount();

    await type(timeField("UB Semifinal"), "20:07");
    await click(saveButton());
    await click(dialogButton("Cancel"));

    expect(plans()[0]?.keep_encounter_ids).toEqual([6]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
