// @vitest-environment happy-dom
//
// The Flow tab (§13.1): a palette add becomes a draft node that the dry run
// sees under its ref, Save sends exactly the diff, and the issues panel names
// the node an issue belongs to. The canvas and the inspector are stubbed: this
// file pins the editor's state, not xyflow's drawing.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { starterRead } from "@/test/flow-fixtures";

import { FlowEditor } from "./FlowEditor";
import { VALIDATE_DEBOUNCE_MS } from "./useFlowEditor";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SEEDS = {
  registration: { check_in: false, intake: "solo" },
  formation: { mode: "manual" },
  stage: {},
  filter: { mode: "top", n: 1 },
  merge: {},
  split: { buckets: [{ name: "Bucket 1", size: null }], serpentine: false },
  aggregate: { unit: "players", score: { preset: "stage_points", table: {}, formula: null }, mode: "sum_all", n: null },
  leaderboard: { pins: [] }
};
let adminRead = { ...starterRead(), issues: [] as unknown[], catalogue: [], config_defaults: SEEDS };
const getAdmin = vi.fn(async () => adminRead);
const validate = vi.fn(async () => ({ issues: [], ports: [], ref_ids: {}, new_edge_ids: [] }));
const applyChanges = vi.fn(async () => starterRead());
let savedStages: { id: number; order: number }[] = [];
type Palette = { groups: { items: { key: string; label: string }[] }[]; onAdd: (key: string) => void };
let canvas: { onNodesChange: (changes: unknown[]) => void; onArrange: () => void };
const focus = vi.fn();

vi.mock("@/services/flow.service", () => ({
  default: {
    getAdmin: (...a: unknown[]) => getAdmin(...(a as [])),
    validate: (...a: unknown[]) => validate(...(a as [])),
    applyChanges: (...a: unknown[]) => applyChanges(...(a as []))
  }
}));
// The canvas' own palette is stubbed with the rows it would offer, so a click adds through the editor's `onAdd`.
vi.mock("@/components/graph-canvas/GraphCanvas", () => ({
  GraphCanvas: (
    props: typeof canvas & { nodes: { id: string; data: { name: string } }[]; palette?: Palette; children: ReactNode }
  ) => {
    canvas = props;
    return (
      <div>
        {props.palette?.groups.flatMap((group) =>
          group.items.map((item) => (
            <button key={item.key} type="button" aria-label={`Add ${item.label}`} onClick={() => props.palette?.onAdd(item.key)} />
          ))
        )}
        <ul aria-label="canvas">
          {props.nodes.map((n) => (
            <li key={n.id}>{n.data.name}</li>
          ))}
        </ul>
        {props.children}
      </div>
    );
  },
  CanvasPanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useFocusNode: () => focus
}));
vi.mock("../../hubQueries", () => ({
  useHubTournamentQuery: () => ({ data: { id: 7, workspace_id: 3, flow_nodes: [], stages: savedStages }, isLoading: false }),
  tabFallback: null
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ canAccessPermission: () => true, isSuperuser: false }) }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/tournaments/7/bracket/flow",
  useSearchParams: () => new URLSearchParams()
}));

let root: Root;
let container: HTMLDivElement;
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

async function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          <FlowEditor tournamentId={7} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await wait(0);
  return client;
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent === name)!;

beforeEach(() => {
  adminRead = { ...starterRead(), issues: [], catalogue: [], config_defaults: SEEDS };
  savedStages = [];
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Flow tab", () => {
  it("a palette add becomes a draft node the dry run sees under its ref", async () => {
    await mount();
    await act(async () => button("Add Filter").click());
    expect(container.querySelector('[aria-label="canvas"]')!.textContent).toContain("Filter");
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    const [, changes] = validate.mock.calls.at(-1) as unknown as [number, { nodes: unknown[] }];
    expect(changes.nodes).toEqual([
      expect.objectContaining({ ref: "new-1", kind: "filter", name: "Filter", config: { mode: "top", n: 1 } })
    ]);
  });

  it("Save sends exactly the diff and the editor is clean again", async () => {
    await mount();
    await act(async () => button("Add Filter").click());
    await act(async () => button("Save flow").click());
    await wait(0);
    expect(applyChanges).toHaveBeenCalledWith(7, expect.objectContaining({ delete_node_ids: [], delete_edge_ids: [] }));
    expect(button("Save flow")).toBeUndefined();
  });

  it("Save does not validate the saved draft once more: the nodes it deletes are gone by then", async () => {
    await mount();
    await act(async () => button("Add Filter").click());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    validate.mockClear();
    await act(async () => button("Save flow").click());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    expect(applyChanges).toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it("Save pressed before the dry run was due keeps it from asking about a draft that is being saved", async () => {
    await mount();
    await act(async () => button("Add Filter").click());
    const answer = Promise.withResolvers<void>();
    applyChanges.mockImplementationOnce(async () => {
      await answer.promise;
      return starterRead();
    });
    await act(async () => button("Save flow").click());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    await act(async () => answer.resolve());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    expect(applyChanges).toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it("a read that overtakes the answer to Save does not send the old draft to the dry run", async () => {
    const client = await mount();
    await act(async () => button("Add Filter").click());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    validate.mockClear();
    const answer = Promise.withResolvers<void>();
    applyChanges.mockImplementationOnce(async () => {
      await answer.promise;
      return starterRead();
    });
    await act(async () => button("Save flow").click());
    adminRead = { ...adminRead, issues: [{ code: "missing_input", severity: "warning", message: "m", node_id: 2, edge_id: null }] };
    await act(async () => client.invalidateQueries({ queryKey: adminQueryKeys.tournamentFlow(7) }));
    await wait(20);
    expect(getAdmin).toHaveBeenCalledTimes(2);
    expect(validate).not.toHaveBeenCalled();
    await act(async () => answer.resolve());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    expect(validate).not.toHaveBeenCalled();
  });

  it("lists a server issue in its own words under the node's name, and the row brings that node into view", async () => {
    adminRead = { ...adminRead, issues: [{ code: "missing_input", severity: "warning", message: "formation node has no input", node_id: 2, edge_id: null }] };
    await mount();
    // A warning alone leaves the panel folded to its counts.
    expect(container.textContent).not.toContain("No players come in");
    await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Issues"))!.click());

    const row = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Teams"))!;
    expect(row.textContent).toContain("No players come in. Connect a registration to it.");
    expect(container.textContent).not.toContain("formation node has no input");
    await act(async () => row.click());
    expect(focus).toHaveBeenCalledWith("2");
  });

  it("a palette stage takes the phase after the saved stages", async () => {
    const read = starterRead();
    (read.nodes as unknown[]).push({ id: 3, kind: "stage", name: "Groups", status: "draft", config: {}, stage_id: 40, position_x: 520, position_y: 0, ports: [] });
    adminRead = { ...adminRead, ...read };
    savedStages = [{ id: 40, order: 3 }];
    await mount();
    await act(async () => button("Add Stage").click());
    await wait(VALIDATE_DEBOUNCE_MS + 50);
    const [, changes] = validate.mock.calls.at(-1) as unknown as [number, { nodes: { stage?: { order: number } }[] }];
    expect(changes.nodes[0].stage?.order).toBe(4);
  });

  it("asks before Save deletes a saved lifecycle node, naming what goes with it", async () => {
    await mount();
    await act(async () => canvas.onNodesChange([{ type: "remove", id: "2" }]));
    await act(async () => button("Save flow").click());

    expect(applyChanges).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Delete these steps?");
    expect(document.body.textContent).toContain("Teams (formation): its balancer config, saved balances and draft sessions");
    expect(document.body.textContent).not.toContain(en.adminTournament.flow.confirmDelete.keepMaps);

    const confirm = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Save and delete")!;
    await act(async () => confirm.click());
    expect(applyChanges).toHaveBeenCalledWith(7, expect.objectContaining({ delete_node_ids: [2] }));
  });

  it("says that a stage takes its maps and bans with it, and how to keep them", async () => {
    const [registration] = adminRead.nodes;
    const playoffs = { ...registration, id: 3, kind: "stage", name: "Playoffs", stage_id: 30, config: {}, ports: [] };
    adminRead = { ...adminRead, nodes: [...adminRead.nodes, playoffs as (typeof adminRead.nodes)[number]] };
    await mount();
    await act(async () => canvas.onNodesChange([{ type: "remove", id: "3" }]));
    await act(async () => button("Save flow").click());

    expect(document.body.textContent).toContain(
      "Playoffs (stage): its groups, seats, bracket layout, matches, maps and bans"
    );
    expect(document.body.textContent).toContain(en.adminTournament.flow.confirmDelete.keepMaps);
  });

  it("saves a pure-node deletion without asking", async () => {
    await mount();
    await act(async () => button("Add Filter").click());
    await act(async () => canvas.onNodesChange([{ type: "remove", id: "new-1" }]));
    expect(button("Save flow")).toBeUndefined();
  });

  it("Arrange moves the nodes into columns as an unsaved change that Save sends", async () => {
    await mount();
    expect(button("Save flow")).toBeUndefined();
    await act(async () => canvas.onArrange());
    expect(button("Save flow")).toBeDefined();
    await act(async () => button("Save flow").click());
    const [, changes] = applyChanges.mock.calls.at(-1) as unknown as [number, { nodes: { id: number; position_x: number }[] }];
    expect(changes.nodes).toEqual([expect.objectContaining({ id: 2, position_x: 336, position_y: 0 })]);
  });

  it("opens overlapping nodes arranged without an unsaved change, and the next Save sends that layout", async () => {
    const read = starterRead();
    read.nodes[1].position_x = 100;
    adminRead = { ...adminRead, ...read };
    await mount();
    expect(button("Save flow")).toBeUndefined();

    await act(async () => button("Add Filter").click());
    await act(async () => button("Save flow").click());
    const [, changes] = applyChanges.mock.calls.at(-1) as unknown as [number, { nodes: { id?: number }[] }];
    expect(changes.nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 2, position_x: 336, position_y: 0 }), expect.objectContaining({ kind: "filter" })])
    );
  });
});
