// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import adminService from "@/services/admin.service";
import type { FlowNodeRead } from "@/types/flow.types";
import type { Stage, StageNodeStatus, Tournament } from "@/types/tournament.types";

import { StageEditor } from "../StageEditor";

vi.mock("@/lib/api/fetch", () => ({ apiFetch: vi.fn() }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));
vi.mock("@/services/flow.service", () => ({
  default: {
    getAdmin: async () => ({
      nodes: [{ id: 1, kind: "stage", name: "Groups", status: "ready", config: {} }],
      edges: [],
      results: [],
      participants: [],
      issues: []
    })
  }
}));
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
vi.mock("../../../hubQueries", () => ({
  tabFallback: null,
  useHubEncountersQuery: () => ({ data: { results: [] }, isPending: false, isError: false })
}));

const copy = en.adminBracket.nextStageTime;
const START = { phase: "start", starts_at: "2026-12-27T10:00:00Z" };

function makeStage(id: number, name: string, order: number, status: StageNodeStatus): Stage {
  return {
    id, tournament_id: 84, node_id: id / 10, name, stage_type: "round_robin",
    description: null, max_rounds: 3, order, status, is_published: false,
    has_custom_bracket: false, ranking_preset: null, tiebreak_order: null,
    pairing_mode: null, playoff_team_count: null, rank_win_delta: null, rank_loss_delta: null,
    scoring: { win: null, draw: null, loss: null, preset: "points", columns: [], placement_points: [], formula: "score" },
    swiss_bye_points: null, swiss_qualify_wins: null, swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset", seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    challonge_id: null, challonge_slug: null, items: []
  };
}

let root: Root;
const onChanged = vi.fn();
const setNodeSchedule = vi.spyOn(adminService, "setNodeSchedule");

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(adminService, "getStagePlannedRounds").mockResolvedValue([]);
  vi.spyOn(adminService, "transitionNode").mockResolvedValue({} as FlowNodeRead);
  setNodeSchedule.mockReset().mockResolvedValue({} as FlowNodeRead);
  onChanged.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

async function settle(turns = 6) {
  for (let turn = 0; turn < turns; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

const dialog = () => document.querySelector('[role="dialog"]');

async function click(label: string, scope: ParentNode = document) {
  const button = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
  await settle();
}

/** Opens the ready group stage of a cup whose later stages are `rest`, and starts it. Returns a refetch of node 2. */
async function startGroups(
  rest: { name: string; order: number; status: StageNodeStatus; schedule?: object[] }[],
  autoTransitions = false
) {
  const stages = [
    makeStage(10, "Groups", 0, "ready"),
    ...rest.map(({ name, order, status }, index) => makeStage((index + 2) * 10, name, order, status))
  ];
  const tournament = {
    id: 84,
    workspace_id: 4,
    auto_transitions_enabled: autoTransitions,
    stages,
    flow_nodes: stages.map((stage, index) => ({
      id: stage.node_id, kind: "stage", name: stage.name, status: stage.status, config: {}, stage_id: stage.id,
      pool_registration_node_ids: [], schedule: rest[index - 1]?.schedule ?? []
    }))
  } as unknown as Tournament;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const render = (read: Tournament) => act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          <TooltipProvider>
            <StageEditor
              stage={stages[0]} stages={stages} tournament={read} teams={[]} isTeamsLoading={false}
              progressByStageId={new Map()} isSuperuser encountersHref="/admin/tournaments/84/matches/encounters"
              onChanged={onChanged} onSelect={vi.fn()}
            />
          </TooltipProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await render(tournament);
  await settle();
  expect(dialog()).toBeNull();
  await click(en.adminBracket.editor.start);
  expect(adminService.transitionNode).toHaveBeenLastCalledWith(1, "live");
  onChanged.mockClear();
  return async (change: object) => {
    const flow_nodes = tournament.flow_nodes!.map((node) => (node.id === 2 ? { ...node, ...change } : node));
    await render({ ...tournament, flow_nodes });
    await settle();
  };
}

async function typeTime(value: string) {
  const input = dialog()!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the question for the next stage's time", () => {
  it("saves the time in the workspace's zone with one call, and closes", async () => {
    await startGroups([{ name: "Playoff", order: 1, status: "draft" }]);
    expect(dialog()?.textContent).toContain(copy.title.replace("{stage}", "Playoff"));
    expect(dialog()?.textContent).toContain(copy.manual);

    await typeTime("19:30");
    await click("Save", dialog()!);

    expect(setNodeSchedule).toHaveBeenCalledExactlyOnceWith(
      2,
      [{ phase: "start", starts_at: expect.stringContaining("T16:30:00"), ends_at: null }],
      { onlyIfUnscheduled: true }
    );
    expect(onChanged).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it("sends nothing when skipped", async () => {
    await startGroups([{ name: "Playoff", order: 1, status: "ready" }], true);
    expect(dialog()?.textContent).toContain(copy.automatic);

    await click(copy.skip, dialog()!);

    expect(dialog()).toBeNull();
    expect(setNodeSchedule).not.toHaveBeenCalled();
  });

  it("stays open with the server's message when the save is refused", async () => {
    setNodeSchedule.mockRejectedValue(new Error("The stage is gone"));
    await startGroups([{ name: "Playoff", order: 1, status: "draft" }]);

    await typeTime("19:30");
    await click("Save", dialog()!);

    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("The stage is gone");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("closes, says why and refetches when another organizer was first", async () => {
    const refusal = new ApiError(409, [
      { code: "node_already_scheduled", msg: "The node already has a schedule or has started" }
    ]);
    setNodeSchedule.mockRejectedValue(refusal);
    await startGroups([{ name: "Playoff", order: 1, status: "draft" }]);

    await typeTime("19:30");
    await click("Save", dialog()!);

    expect(dialog()).toBeNull();
    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(refusal);
    expect(setNodeSchedule).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each([
    ["gets a time", { schedule: [START] }],
    ["starts", { status: "live" }]
  ])("closes when the stage it asks about %s meanwhile, and stays through any other refetch", async (_, change) => {
    const refetch = await startGroups([
      { name: "Playoff", order: 1, status: "draft" },
      { name: "Final", order: 2, status: "draft" }
    ]);

    await refetch({ status: "ready" });
    expect(dialog()?.textContent).toContain("Playoff");

    await refetch(change);
    expect(dialog()).toBeNull();
    expect(setNodeSchedule).not.toHaveBeenCalled();
  });

  it("asks about the parallel stage without a time, past the stages already played", async () => {
    await startGroups([
      { name: "Second groups", order: 1, status: "live" },
      { name: "Upper playoff", order: 2, status: "draft", schedule: [START] },
      { name: "Lower playoff", order: 2, status: "draft" }
    ]);
    expect(dialog()?.textContent).toContain("Lower playoff");
  });

  it("is not asked without a next stage, or when the next one has a time", async () => {
    await startGroups([]);
    expect(dialog()).toBeNull();
    await act(async () => root.render(null));

    await startGroups([
      { name: "Playoff", order: 1, status: "draft", schedule: [START] },
      { name: "Final", order: 2, status: "draft" }
    ]);
    expect(dialog()).toBeNull();
  });
});
