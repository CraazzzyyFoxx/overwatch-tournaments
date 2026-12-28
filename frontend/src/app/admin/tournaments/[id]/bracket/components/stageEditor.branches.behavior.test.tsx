// @vitest-environment happy-dom
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { apiFetch } from "@/lib/api/fetch";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import adminService from "@/services/admin.service";
import type { TournamentReadiness } from "@/types/admin.types";
import type { Stage, StageItemType } from "@/types/tournament.types";

import { StageEditor } from "./StageEditor";

vi.mock("@/lib/api/fetch", () => ({ apiFetch: vi.fn() }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn(), dismissFailures: vi.fn() },
  showFailure: vi.fn()
}));
const flow = vi.hoisted(() => ({ graph: null as object | null }));
vi.mock("@/services/flow.service", () => ({ default: { getAdmin: async () => flow.graph } }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: () => true, isLoaded: true, isSuperuser: true })
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/admin/tournaments/84/bracket",
  useParams: () => ({ id: "84" }),
  useSearchParams: () => new URLSearchParams("stage=10&section=items")
}));
vi.mock("@/services/ffa.service", () => ({ default: { getStage: async () => [] } }));
const hub = vi.hoisted(() => ({ matches: [] as { stage_id: number; status: string; teams: object[] }[] }));
vi.mock("../../hubQueries", () => ({
  tabFallback: null,
  useHubEncountersQuery: () => ({ data: { results: hub.matches }, isPending: false, isError: false })
}));

let root: Root;
const onChanged = vi.fn();
const { editor } = en.adminBracket;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(adminService, "getStagePlannedRounds").mockResolvedValue([]);
  readiness([]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  hub.matches = [];
  flow.graph = null;
  vi.restoreAllMocks();
  vi.mocked(apiFetch).mockReset();
  vi.clearAllMocks();
});

const readiness = (stages: TournamentReadiness["pregame_stages"]) =>
  vi
    .spyOn(adminService, "getTournamentReadiness")
    .mockResolvedValue({ pregame_stages: stages } as unknown as TournamentReadiness);

async function mount(stageType: Stage["stage_type"], totals = [0], published = false) {
  const types: StageItemType[] = stageType === "double_elimination"
    ? ["bracket_upper", "bracket_lower"]
    : stageType === "single_elimination" ? ["single_bracket"] : totals.map(() => "group");
  const total = totals.reduce((sum, count) => sum + count, 0);
  const stage: Stage = {
    id: 10, tournament_id: 84, node_id: 1, name: "Finals", stage_type: stageType,
    description: null, max_rounds: 3, order: 0, status: total ? "live" : "draft", is_published: published,
    has_custom_bracket: false, ranking_preset: null, tiebreak_order: null,
    pairing_mode: null, playoff_team_count: null, rank_win_delta: null, rank_loss_delta: null,
    scoring: { win: null, draw: null, loss: null, preset: "points", columns: [], placement_points: [], formula: "score" },
    swiss_bye_points: null, swiss_qualify_wins: null, swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset", seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    challonge_id: null, challonge_slug: null,
    items: types.map((type, order) => ({
      id: order + 1, stage_id: 10, name: `Lane ${order + 1}`, order, type,
      inputs: [{ id: order + 1, stage_item_id: order + 1, slot: 1, input_type: "final", team_id: order + 5, source_result_id: null }]
    }))
  };
  const progress = {
    ...stage, stage_id: stage.id, total, completed: 0,
    items: stage.items.map(({ id, name }, index) => ({
      stage_item_id: id, name, total: totals[index] ?? 0, completed: 0, is_completed: false
    }))
  };
  const client = new QueryClient({
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <StageEditor
            stage={stage} stages={[stage]} tournament={undefined} teams={[]} isTeamsLoading={false}
            progressByStageId={new Map([[stage.id, progress]])}
            encountersHref="/admin/tournaments/84/matches/encounters"
            onChanged={onChanged} onSelect={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  });
}

function button(label: string) {
  return [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
}

async function click(label: string) {
  const target = button(label);
  expect(target, label).toBeDefined();
  await act(async () => target!.click());
}

async function openMenu() {
  await act(async () => {
    const trigger = document.querySelector<HTMLElement>('[aria-label="Actions for Finals"]');
    trigger?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    trigger?.click();
  });
}

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.trim() === label);

async function choose(label: string) {
  await openMenu();
  const target = menuItem(label);
  expect(target, label).toBeDefined();
  await act(async () => target!.click());
}

const dialog = () => document.querySelector('[role="alertdialog"]')?.textContent ?? "";

describe("deleting matches or the stage", () => {
  it("deletes only the matches, saying what stays and who sees them go", async () => {
    await mount("double_elimination", [3, 0], true);
    await choose(editor.clearMatches);
    expect(dialog()).toContain("maps and bans");
    expect(dialog()).toContain(editor.clearMatchesPublishedWarning);
    expect(apiFetch).not.toHaveBeenCalled();

    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ deleted: 3 }));
    await click(editor.clearMatches);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/stages/10/encounters", { method: "DELETE" });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(dialog()).toBe("");
  });

  it("does not promise to keep the times of lobbies", async () => {
    await mount("ffa_league", [1]);
    await choose(editor.clearMatches);
    expect(dialog()).toContain("with their start times");
    expect(dialog()).not.toContain("maps and bans");
  });

  it("offers nothing to delete before the bracket is generated", async () => {
    await mount("single_elimination");
    await openMenu();
    expect(menuItem(editor.delete)).toBeDefined();
    expect(menuItem(editor.clearMatches)).toBeUndefined();
  });

  it.each([
    { type: "single_elimination", totals: [3], listed: true, hinted: true },
    { type: "single_elimination", totals: [0], listed: true, hinted: false },
    { type: "ffa_league", totals: [3], listed: false, hinted: false }
  ] as const)("names the rules a $type with $totals matches takes with it", async ({ type, totals, listed, hinted }) => {
    await mount(type, [...totals]);
    await choose(editor.delete);
    expect(dialog().includes(en.adminBracket.extra.cascadePickBan)).toBe(listed);
    expect(dialog().includes(editor.deleteStageKeepMaps)).toBe(hinted);
  });
});

describe("maps of the stage", () => {
  const RULES_LINK = 'a[href="/admin/tournaments/84/settings/pre-game"]';
  /** The checklist is asked once the editor is on screen: the answer comes a few ticks later. */
  async function answered() {
    for (let tick = 0; tick < 4; tick += 1) {
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 0);
        await promise;
      });
    }
  }

  it("counts the rounds to fix beside the start button, and leads to them", async () => {
    readiness([
      { stage_id: 11, rounds_blocked: 9, rounds_outdated: 9 },
      { stage_id: 10, rounds_blocked: 3, rounds_outdated: 1 }
    ]);
    await mount("double_elimination");
    await answered();
    expect(document.querySelector(RULES_LINK)?.textContent).toBe(
      "Maps and bans not ready: 3 rounds · The format changed, check the maps and bans: 1 round"
    );
  });

  it("says nothing about a stage with nothing to fix", async () => {
    readiness([{ stage_id: 11, rounds_blocked: 9, rounds_outdated: 0 }]);
    await mount("double_elimination");
    await answered();
    expect(adminService.getTournamentReadiness).toHaveBeenCalledWith(84);
    expect(document.querySelector(RULES_LINK)).toBeNull();
  });
});

describe("stage branches", () => {
  it.each(["single_elimination", "double_elimination"] as const)("keeps only renaming and seeding for %s", async (type) => {
    await mount(type);
    expect(document.querySelector('[aria-label^="Structure type for "]')).toBeNull();
    expect(document.querySelector('[aria-label^="Delete Lane "]')).toBeNull();
    expect(button("Add structure")).toBeUndefined();
    expect(document.querySelectorAll('[aria-label="Edit Structure item name"]')).toHaveLength(type === "double_elimination" ? 2 : 1);
    expect(document.querySelector('[aria-label="Change team in slot 1 of Lane 1"]')).not.toBeNull();
  });

  it("keeps all group controls for Swiss", async () => {
    await mount("swiss");
    expect(document.querySelector('[aria-label="Structure type for Lane 1"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Delete Lane 1"]')).not.toBeNull();
    expect(button("Add structure")).toBeDefined();
  });
});

describe("stage generation", () => {
  it("generates an empty stage without confirmation", async () => {
    await mount("single_elimination");
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ status: "succeeded" }));
    await click(editor.generate);
    expect(apiFetch).toHaveBeenCalledWith("/api/v1/admin/stages/10/generate", { method: "POST" });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each(["swiss", "round_robin", "ffa_league"] as const)("generates only the new groups in a live %s stage", async (type) => {
    await mount(type, [3, 0]);
    expect(button(editor.regenerate)).toBeDefined();
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ status: "succeeded" }));
    await click(editor.generateNewGroups);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/stages/10/generate", { method: "POST" });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("does not offer partial generation when every group already has matches", async () => {
    await mount("swiss", [2, 1]);
    expect(button(editor.generateNewGroups)).toBeUndefined();
    expect(button(editor.regenerate)).toBeDefined();
  });

  const tbd = { stage_id: 10, status: "open", teams: [] };

  it("fills the seeded teams into an untouched preview without rebuilding it", async () => {
    hub.matches = [tbd, tbd, { stage_id: 11, status: "completed", teams: [{}] }];
    await mount("double_elimination", [2, 0]);
    expect(button(editor.regenerate)).toBeDefined();
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ status: "succeeded" }));
    await click(editor.fillPreview);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/stages/10/generate", { method: "POST" });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each([
    ["a seated match", [tbd, { ...tbd, teams: [{}] }]],
    ["a match past open", [tbd, { ...tbd, status: "pending" }]]
  ])("does not offer to fill a bracket with %s", async (_case, matches) => {
    hub.matches = matches;
    await mount("double_elimination", [2, 0]);
    expect(button(editor.fillPreview)).toBeUndefined();
    expect(button(editor.regenerate)).toBeDefined();
  });

  it("does not offer to fill a preview before its seeds are known", async () => {
    hub.matches = [tbd];
    await mount("single_elimination", [1]);
    expect(button(editor.fillPreview)).toBeUndefined();
  });

  it("warns before rebuilding a published stage and refreshes only after the job completes", async () => {
    await mount("double_elimination", [3, 0], true);
    expect(button(editor.generateNewGroups)).toBeUndefined();
    await click(editor.regenerate);
    expect(document.body.textContent).toContain(editor.regeneratePublishedWarning);
    expect(apiFetch).not.toHaveBeenCalled();

    vi.mocked(apiFetch)
      .mockResolvedValueOnce(Response.json({ id: 42, status: "pending" }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ id: 42, status: "succeeded" }));
    await click(editor.regenerateConfirm);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/stages/10/regenerate", { method: "POST" });
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => {
      await vi.waitFor(() => expect(onChanged).toHaveBeenCalledOnce(), { timeout: 2000 });
    });
    expect(apiFetch).toHaveBeenLastCalledWith("/api/v1/admin/tournament-jobs/42");
  });

  it("reports a refused rebuild without refreshing the editor", async () => {
    await mount("single_elimination", [1]);
    const error = { status: 409, detail: "A match has already started" };
    vi.mocked(apiFetch).mockRejectedValueOnce(error);
    await click(editor.regenerate);
    expect(document.body.textContent).not.toContain(editor.regeneratePublishedWarning);
    await click(editor.regenerateConfirm);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/stages/10/regenerate", { method: "POST" });
    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(error, expect.objectContaining({ title: editor.generateError }));
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("stage lifecycle", () => {
  it("says a refused move once, with the steps to take first", async () => {
    flow.graph = {
      nodes: [
        { id: 7, kind: "registration", name: "Main", status: "open", config: {} },
        { id: 1, kind: "stage", name: "Finals", status: "draft", config: {}, stage_id: 10 }
      ],
      edges: [{ id: 1, source_node_id: 7, source_port: "players", target_node_id: 1, target_port: "participants" }]
    };
    await mount("single_elimination");
    const error = new ApiError(409, [{ code: "input_not_final", msg: "input is not final" }]);
    vi.mocked(apiFetch).mockRejectedValueOnce(error);
    await act(async () => {
      document
        .querySelector('[aria-label="Actions for Finals"]')!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (node) => node.textContent?.trim() === editor.markReady
    );
    await act(async () => item!.click());

    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(error, {
      title: editor.transitionError,
      row: 10,
      description: expect.stringContaining("1. Close registration “Main”")
    });
    expect(notify.error).not.toHaveBeenCalled();
  });
});
