import { describe, expect, it } from "vitest";

import type { FlowChanges, FlowRead, FlowStageCreate } from "@/types/flow.types";
import type { Stage, StageType } from "@/types/tournament.types";

import {
  defaultPlace,
  insertStageChanges,
  linkInPhase,
  planReorder,
  stagePlaces,
  type StageChain
} from "./stageOrder";
import { defaultRule, type FeedRule } from "./stageFeed";

type Node = [id: number, kind: string, extra?: { config?: Record<string, unknown>; status?: string }];
type Edge = [id: number, from: number, fromPort: string, to: number, toPort: string];

const REGISTRATION = 1;
const FORMATION = 2;
const TOP8 = 9;

function graph(nodes: Node[], edges: Edge[]): FlowRead {
  return {
    nodes: [[REGISTRATION, "registration"], [FORMATION, "formation"], ...nodes].map((node) => {
      const [id, kind, extra] = node as Node;
      return {
        id,
        kind,
        name: `node ${id}`,
        config: extra?.config ?? {},
        status: extra?.status ?? "draft",
        position_x: id * 100,
        position_y: 0
      };
    }),
    edges: [[100, REGISTRATION, "participants", FORMATION, "players"], ...edges].map((edge) => {
      const [id, source_node_id, source_port, target_node_id, target_port] = edge as Edge;
      return { id, source_node_id, source_port, target_node_id, target_port };
    })
  } as unknown as FlowRead;
}

/** Stage `id` has the flow node `id * 10`. */
const stage = (id: number, name: string, order: number, stage_type: StageType = "round_robin", items = 1) =>
  ({ id, name, order, stage_type, node_id: id * 10, items: Array.from({ length: items }) }) as unknown as Stage;

/** The wires of `flow` once `changes` are saved, as "source>target". */
function wires(flow: FlowRead, changes: FlowChanges): string[] {
  const upserts = new Map((changes.edges ?? []).flatMap((edge) => (edge.id == null ? [] : [[edge.id, edge] as const])));
  return [
    ...flow.edges
      .filter((edge) => !changes.delete_edge_ids?.includes(edge.id))
      .map((edge) => {
        const moved = upserts.get(edge.id);
        return moved ? `${moved.source}>${moved.target}` : `${edge.source_node_id}>${edge.target_node_id}`;
      }),
    ...(changes.edges ?? []).filter((edge) => edge.id == null).map((edge) => `${edge.source}>${edge.target}`)
  ];
}

const names = ({ fed, waves }: StageChain) =>
  [...(fed ? ["teams"] : []), ...waves.map((wave) => wave.map((each) => each.name).join("+"))].join(" ");
const top = (n: number) => ({ mode: "top", n });

function rewired(plan: ReturnType<typeof planReorder>) {
  if (plan.kind !== "rewire") throw new Error(`expected a rewire, got ${plan.kind}`);
  return plan;
}

const playoff = stage(1, "Playoff", 1, "single_elimination");
const group = stage(2, "Group", 2);

/** registration → formation → playoff → top 8 → group. */
const playoffFirst = (config: Record<string, unknown> = top(8), playoffStatus = "draft") =>
  graph(
    [[10, "stage", { status: playoffStatus }], [20, "stage"], [TOP8, "filter", { config }]],
    [
      [101, FORMATION, "teams", 10, "participants"],
      [102, 10, "ranking", TOP8, "ranking"],
      [103, TOP8, "passed", 20, "participants"]
    ]
  );

describe("planReorder", () => {
  it("swaps a playoff wired before its group: the group takes the teams, the filter stays between them", () => {
    const plan = rewired(planReorder(playoffFirst(), [playoff, group], [group, playoff], group));

    expect(plan.changes.edges).toEqual([
      { id: 101, source: FORMATION, source_port: "teams", target: 20, target_port: "participants" },
      { id: 102, source: 20, source_port: "ranking", target: TOP8, target_port: "ranking" },
      { id: 103, source: TOP8, source_port: "passed", target: 10, target_port: "participants" }
    ]);
    expect(plan.changes).toMatchObject({ delete_edge_ids: [], delete_node_ids: [] });
    expect([...plan.orders]).toEqual([[2, 1], [1, 2]]);
    expect(plan).toMatchObject({ side: "before", neighbour: playoff });
    expect([names(plan.now), names(plan.next)]).toEqual(["teams Playoff Group", "teams Group Playoff"]);
    expect(plan.advance).toMatchObject({ stage: playoff, source: group, rule: { mode: "top", n: 8 } });
    // The cards trade places on the canvas.
    expect(plan.changes.nodes?.map((node) => [node.id, node.position_x])).toEqual([[20, 1000], [10, 2000]]);
  });

  describe("a playoff whose group was deleted, with the new group added after it", () => {
    // Funny Cup #14 as production had it: filter 620 kept the playoff's rule but read nothing, and no edge left 618.
    const cup = (
      { own = { n: 8, mode: "per_item_top" } as Record<string, unknown>, formations = [618] } = {}
    ) =>
      ({
        nodes: [
          { id: 617, kind: "registration", status: "closed", config: {} },
          ...formations.map((id) => ({ id, kind: "formation", status: "completed", config: {} })),
          { id: 620, kind: "filter", status: "pending", config: own },
          { id: 621, kind: "stage", status: "draft", config: {} },
          { id: 631, kind: "stage", status: "draft", config: {} },
          { id: 632, kind: "filter", status: "pending", config: { n: 8, mode: "top" } }
        ].map((node) => ({ name: `node ${node.id}`, position_x: node.id, position_y: 0, ...node })),
        edges: [
          { id: 1, source_node_id: 617, source_port: "participants", target_node_id: 618, target_port: "players" },
          { id: 2, source_node_id: 620, source_port: "passed", target_node_id: 621, target_port: "participants" },
          { id: 3, source_node_id: 621, source_port: "ranking", target_node_id: 632, target_port: "ranking" },
          { id: 4, source_node_id: 632, source_port: "passed", target_node_id: 631, target_port: "participants" }
        ]
      }) as unknown as FlowRead;
    const cupPlayoff = { ...playoff, node_id: 621 };
    const cupGroup = { ...group, node_id: 631 };
    const groupUp = (flow: FlowRead) => planReorder(flow, [cupPlayoff, cupGroup], [cupGroup, cupPlayoff], cupGroup);

    it("gives the group the teams, keeps the playoff's own rule and drops the other one", () => {
      const plan = rewired(groupUp(cup()));
      expect(plan.changes).toMatchObject({
        edges: [
          { id: 3, source: 631, source_port: "ranking", target: 620, target_port: "ranking" },
          { id: null, source: 618, source_port: "teams", target: 631, target_port: "participants" }
        ],
        delete_edge_ids: [4],
        delete_node_ids: [632]
      });
      expect(plan.changes.edges).toHaveLength(2);
      expect([names(plan.now), names(plan.next)]).toEqual(["Playoff Group", "teams Group Playoff"]);
      expect(plan.advance).toMatchObject({ stage: cupPlayoff, source: cupGroup, rule: { mode: "per_item_top", n: 8 } });
    });

    it("does the same when the playoff is dragged below the group", () => {
      const down = rewired(planReorder(cup(), [cupPlayoff, cupGroup], [cupGroup, cupPlayoff], cupPlayoff));
      expect(down.changes).toEqual(rewired(groupUp(cup())).changes);
    });

    it("keeps the only rule there is when nothing at all was left in front of the playoff", () => {
      const flow = cup();
      flow.edges = flow.edges.filter((edge) => edge.id !== 2);
      const plan = rewired(groupUp(flow));
      expect(wires(flow, plan.changes)).toEqual(["617>618", "631>632", "632>621", "618>631"]);
      expect(plan.changes.delete_node_ids).toEqual([]);
    });

    it("refuses when it is not clear whose teams to take or the rule left behind names old groups", () => {
      expect(groupUp(cup({ formations: [] })).kind).toBe("unsupported");
      expect(groupUp(cup({ formations: [618, 619] })).kind).toBe("unsupported");
      expect(groupUp(cup({ own: { mode: "per_item_top", n: 8, per_item: { 5: 4 } } })).kind).toBe("unsupported");
    });

    it("refuses when the only formation is made from the stages being swapped", () => {
      const flow = cup();
      flow.edges = flow.edges.map((edge) => (edge.id === 1 ? { ...edge, source_node_id: 631, source_port: "ranking" } : edge));
      expect(groupUp(flow).kind).toBe("unsupported");
    });

    it("moves only the phases when the drag agrees with the flow", () => {
      expect(planReorder(cup(), [cupGroup, cupPlayoff], [cupPlayoff, cupGroup], cupPlayoff).kind).toBe("order");
    });
  });

  const a = stage(1, "A", 0);
  const b = stage(2, "B", 1);
  const c = stage(3, "C", 2);
  const LEADERBOARD = 8;
  const chain = graph(
    [[10, "stage"], [20, "stage"], [30, "stage"], [TOP8, "filter", { config: top(4) }], [LEADERBOARD, "leaderboard"]],
    [
      [101, FORMATION, "teams", 10, "participants"],
      [102, 10, "ranking", 20, "participants"],
      [103, 20, "ranking", TOP8, "ranking"],
      [104, TOP8, "passed", 30, "participants"],
      [105, 30, "ranking", LEADERBOARD, "ranking"]
    ]
  );

  it("moves the last of three stages to the front: direct wires and filters keep their places", () => {
    const plan = rewired(planReorder(chain, [a, b, c], [c, a, b], c));
    expect(wires(chain, plan.changes)).toEqual(["1>2", "2>30", "30>10", "10>9", "9>20", "20>8"]);
    expect([...plan.orders]).toEqual([[3, 0], [1, 1], [2, 2]]);
    expect([names(plan.now), names(plan.next)]).toEqual(["teams A B C", "teams C A B"]);
    expect(plan.advance).toMatchObject({ stage: a, source: c, rule: { mode: "all" } });
  });

  it("moves the first of three stages to the end", () => {
    const plan = rewired(planReorder(chain, [a, b, c], [b, c, a], a));
    expect(wires(chain, plan.changes)).toEqual(["1>2", "2>20", "20>30", "30>9", "9>10", "10>8"]);
    expect(plan).toMatchObject({ side: "after", neighbour: c });
    expect(plan.advance).toMatchObject({ stage: a, source: c, rule: { mode: "top", n: 4 } });
  });

  describe("two divisions", () => {
    const a1 = stage(1, "A1", 0);
    const b1 = stage(2, "B1", 0);
    const a2 = stage(3, "A2", 1);
    const b2 = stage(4, "B2", 1);
    const divisions = graph(
      [[10, "stage"], [20, "stage"], [30, "stage"], [40, "stage"], [7, "formation"]],
      [
        [101, FORMATION, "teams", 10, "participants"],
        [102, 7, "teams", 20, "participants"],
        [103, 10, "ranking", 30, "participants"],
        [104, 20, "ranking", 40, "participants"]
      ]
    );

    it("changes only the phase numbers when the stages are not wired to each other", () => {
      const plan = planReorder(divisions, [a1, b1, a2, b2], [a1, a2, b1, b2], a2);
      expect(plan).toMatchObject({ kind: "order" });
    });

    it("leaves the other division's wiring alone when one division is reordered", () => {
      const plan = rewired(planReorder(divisions, [a1, b1, a2, b2], [a2, a1, b1, b2], a2));
      expect(wires(divisions, plan.changes)).toEqual(["1>2", "2>30", "7>20", "30>10", "20>40"]);
      expect(names(plan.next)).toBe("teams A2 A1");
    });

    it("never puts a stage into the phase of the one that feeds it", () => {
      const plan = rewired(planReorder(divisions, [a1, b1, a2, b2], [a2, a1, b1, b2], a2));
      expect(plan.orders.get(a1.id)).toBeGreaterThan(plan.orders.get(a2.id)!);
    });
  });

  it("keeps a contradiction the drag did not make out of it", () => {
    const other = stage(3, "Other", 3);
    const flow = playoffFirst();
    const plan = planReorder(flow, [group, playoff, other], [other, group, playoff], other);
    expect(plan.kind).toBe("order");
  });

  it("refuses to move a stage across a started one", () => {
    expect(planReorder(playoffFirst(top(8), "live"), [playoff, group], [group, playoff], group)).toEqual({
      kind: "started",
      stage: playoff
    });
  });

  it("refuses a rule that names groups or teams of its stage, or a verdict the new stage does not give", () => {
    for (const config of [
      { mode: "per_item_top", n: 2, per_item: { 7: 1 } },
      { mode: "manual", manual: [5] },
      { mode: "swiss_status", swiss_status: "qualified" }
    ]) {
      expect(planReorder(playoffFirst(config), [playoff, group], [group, playoff], group).kind).toBe("unsupported");
    }
    expect(planReorder(playoffFirst({ mode: "range", from: 1, to: 4 }), [playoff, group], [group, playoff], group).kind).toBe("rewire");
  });

  it("refuses to swap a stage of players with a stage of teams", () => {
    const swiss = stage(1, "Swiss", 0, "individual_swiss");
    const flow = graph(
      [[10, "stage"], [7, "formation"], [20, "stage"]],
      [
        [101, REGISTRATION, "participants", 10, "participants"],
        [102, 10, "ranking", 7, "players"],
        [103, 7, "teams", 20, "participants"]
      ]
    );
    expect(planReorder(flow, [swiss, group], [group, swiss], group).kind).toBe("unsupported");
  });
});

describe("linkInPhase", () => {
  it("names the feeder a stage cannot run beside", () => {
    expect(linkInPhase(playoffFirst(), [playoff, group], group.id)).toEqual({ feeder: playoff, fed: group });
    const apart = graph([[10, "stage"], [20, "stage"]], []);
    expect(linkInPhase(apart, [playoff, group], group.id)).toBeNull();
  });
});

describe("a place for a new stage", () => {
  const body = { name: "New", stage_type: "round_robin" } as FlowStageCreate;
  const insert = (flow: FlowRead, before: Stage, rule: FeedRule = defaultRule(undefined)) =>
    insertStageChanges({ graph: flow, name: "New", stage: body, before, rule, filterName: "Who advances" });
  const keys = (flow: FlowRead, stages: Stage[], type: StageType = "round_robin") =>
    stagePlaces(flow, stages, type).map((place) => `${place.after?.name ?? "teams"}|${place.before?.name ?? "end"}`);

  const first = stage(1, "Groups", 0);
  const final = stage(2, "Playoff", 1, "single_elimination");
  const wired = (config: Record<string, unknown> = top(8), status = "draft") =>
    graph(
      [[10, "stage"], [20, "stage", { status }], [TOP8, "filter", { config }]],
      [
        [101, FORMATION, "teams", 10, "participants"],
        [102, 10, "ranking", TOP8, "ranking"],
        [103, TOP8, "passed", 20, "participants"]
      ]
    );

  it("offers the start, the middle and the end", () => {
    expect(keys(wired(), [first, final])).toEqual(["teams|Groups", "Groups|Playoff", "Playoff|end"]);
  });

  it("puts a group stage in front of a playoff that ends the list, and a playoff at the end", () => {
    const places = stagePlaces(wired(), [first, final], "round_robin");
    expect(defaultPlace(places, "round_robin")?.before).toBe(final);
    expect(defaultPlace(places, "double_elimination")).toMatchObject({ after: final, before: null });
    const started = stagePlaces(wired(top(8), "ready"), [first, final], "round_robin");
    expect(defaultPlace(started, "round_robin")).toMatchObject({ after: final, before: null });
  });

  it("does not offer a place in front of a started stage or of an input Bracket cannot rewrite", () => {
    expect(keys(wired(top(8), "ready"), [first, final])).toEqual(["teams|Groups", "Playoff|end"]);
    expect(keys(wired({ mode: "manual", manual: [1] }), [first, final])).toEqual(["teams|Groups", "Playoff|end"]);
  });

  it("does not put a stage of players between teams", () => {
    expect(keys(wired(), [first, final], "individual_swiss")).toEqual(["Playoff|end"]);
  });

  it("tells the stages one stage feeds apart, and appends to a division that ends early", () => {
    const low = stage(3, "Low", 1, "single_elimination");
    const flow = graph(
      [[10, "stage"], [20, "stage"], [30, "stage"]],
      [
        [101, FORMATION, "teams", 10, "participants"],
        [102, 10, "ranking", 20, "participants"],
        [103, 10, "ranking", 30, "participants"]
      ]
    );
    expect(keys(flow, [first, final, low])).toEqual([
      "teams|Groups",
      "Groups|Playoff",
      "Groups|Low",
      "Playoff|end",
      "Low|end"
    ]);
  });

  it("hands the first stage's teams to a stage put at the start", () => {
    const flow = wired();
    const changes = insert(flow, first, { ...defaultRule(undefined), mode: "top", n: 6 });
    expect(wires(flow, changes)).toEqual(["1>2", "2>stage", "10>9", "9>20", "stage>filter", "filter>10"]);
    expect(changes.nodes?.[1]).toMatchObject({ ref: "filter", config: { mode: "top", n: 6 } });
  });

  it("hands the filter to a stage put in the middle and leaves the next stage's outputs alone", () => {
    const flow = wired();
    expect(wires(flow, insert(flow, final))).toEqual(["1>2", "2>10", "10>9", "9>stage", "stage>20"]);
  });

  it("gives the teams to a stage that replaces a deleted one, and takes over the rule it left", () => {
    // What deleting the groups leaves: the filter with nothing to read.
    const flow = graph(
      [[20, "stage"], [TOP8, "filter", { config: top(8) }]],
      [[103, TOP8, "passed", 20, "participants"]]
    );
    const place = defaultPlace(stagePlaces(flow, [final], "round_robin"), "round_robin")!;
    expect(place).toMatchObject({ after: null, before: final, rule: { mode: "top", n: 8 } });

    const changes = insert(flow, final, place.rule!);
    expect(wires(flow, changes)).toEqual(["1>2", "2>stage", "stage>filter", "filter>20"]);
    expect(changes.delete_node_ids).toEqual([TOP8]);
  });
});
