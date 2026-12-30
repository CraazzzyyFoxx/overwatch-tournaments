import { BRACKET_STAGE_TYPES } from "@/lib/bracket/projection";
import { lifecycleAncestors } from "@/lib/tournament/flow-path";
import { phaseOrderForArrangement } from "@/lib/tournament/stages";
import type { FlowChanges, FlowEdgeRead, FlowNodeRead, FlowRead, FlowStageCreate } from "@/types/flow.types";
import type { Stage, StageType } from "@/types/tournament.types";

import { isLifecycle, kindOf } from "./kinds";
import {
  addStageChanges,
  choiceOfFeed,
  classifyStageFeed,
  defaultRule,
  ruleOfFilter,
  wire,
  type FeedRule
} from "./stageFeed";

type Graph = Pick<FlowRead, "nodes" | "edges">;
type EdgeUpsert = NonNullable<FlowChanges["edges"]>[number];

/** Who the stage `stage` takes in from `source` once the stages have changed places. */
export type Advance = { stage: Stage; source: Stage; rule: FeedRule };

export type ReorderPlan =
  /** The flow agrees with the new list: only the phase numbers move. */
  | { kind: "order"; orders: Map<number, number> }
  /** The flow runs the other way: the stages have to change places in it too. */
  | {
      kind: "rewire";
      orders: Map<number, number>;
      changes: FlowChanges;
      /** Where the moved stage goes, next to which stage. */
      side: "before" | "after";
      neighbour: Stage;
      /** The moved stage's path through the flow, phase by phase, as it is and as it will be. */
      now: Stage[][];
      next: Stage[][];
      /** Null when the feed is not one a sentence can tell (a formation between, a range, a merge). */
      advance: Advance | null;
    }
  | { kind: "started"; stage: Stage }
  /** A rule on the way only makes sense for the stage it reads now. */
  | { kind: "unsupported" };

const isIndividual = (type: StageType) => type === "individual_swiss";
const statusOf = (graph: Graph, stage: Stage) => graph.nodes.find((node) => node.id === stage.node_id)?.status;

/** The stage nodes whose results reach `stage`, through any filters and formations. */
const feedersOf = (graph: Graph, stage: Stage) =>
  new Set(lifecycleAncestors(graph, stage.node_id).flatMap((node) => (node.kind === "stage" ? [node.id] : [])));

/** Every pair of `list` whose upper stage is fed by the lower one. */
const contradictions = (graph: Graph, list: readonly Stage[]) =>
  list.flatMap((upper, index) => {
    const feeders = feedersOf(graph, upper);
    return list
      .slice(index + 1)
      .filter((lower) => feeders.has(lower.node_id))
      .map((lower) => `${lower.id}>${upper.id}`);
  });

/** The arrangement's phase numbers; a stage never shares the phase of one that feeds it. */
function phasesFor(graph: Graph, arrangement: readonly Stage[]): Map<number, number> {
  const orders = phaseOrderForArrangement(arrangement);
  let floor = -Infinity;
  arrangement.forEach((stage, index) => {
    const feeders = feedersOf(graph, stage);
    for (const above of arrangement.slice(0, index)) {
      if (feeders.has(above.node_id)) floor = Math.max(floor, orders.get(above.id)! + 1);
    }
    floor = Math.max(floor, orders.get(stage.id)!);
    orders.set(stage.id, floor);
  });
  return orders;
}

/** `stages` by their depth in the flow; stages of one depth run in parallel. */
function wavesOf(graph: Graph, stages: readonly Stage[]): Stage[][] {
  const waves: Stage[][] = [];
  const depths = new Map<number, number>();
  // A stage has more feeders than any stage feeding it, so its feeders' depths are known by its turn.
  const byFeeders = stages
    .map((stage) => ({ stage, feeders: feedersOf(graph, stage) }))
    .sort((left, right) => left.feeders.size - right.feeders.size);
  for (const { stage, feeders } of byFeeders) {
    const depth = Math.max(-1, ...[...feeders].map((id) => depths.get(id) ?? -1)) + 1;
    depths.set(stage.node_id, depth);
    (waves[depth] ??= []).push(stage);
  }
  return waves;
}

/** The filters reading a stage's ranking, through any merges, splits and other filters. */
function filtersAfter(graph: Graph, stageNodeId: number): FlowNodeRead[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Set<number>();
  const visit = (id: number) => {
    for (const edge of graph.edges) {
      const target = nodes.get(edge.target_node_id);
      if (edge.source_node_id !== id || !target || seen.has(target.id) || isLifecycle(kindOf(target))) continue;
      seen.add(target.id);
      visit(target.id);
    }
  };
  visit(stageNodeId);
  return [...seen].map((id) => nodes.get(id)!).filter((node) => kindOf(node) === "filter");
}

/** Whether a filter means the same once `source` feeds it: no groups or participants picked by name, no Swiss verdict from a stage without one. */
function fitsSource(config: FlowNodeRead["config"], source: Stage): boolean {
  if (config.mode === "range") return true;
  const rule = ruleOfFilter(config);
  return rule !== null && (rule.mode !== "swiss_status" || source.stage_type === "swiss");
}

const repoint = (edge: FlowEdgeRead, to: { source?: number; target?: number | string; target_port?: string }): EdgeUpsert => ({
  id: edge.id,
  source: edge.source_node_id,
  source_port: edge.source_port,
  target: edge.target_node_id,
  target_port: edge.target_port,
  ...to
});

function advanceInto(graph: Graph, stages: readonly Stage[], stage: Stage): Advance | null {
  const feed = classifyStageFeed(graph, stage.node_id);
  const choice = feed.kind === "formed" ? null : choiceOfFeed(feed, defaultRule(undefined));
  const source = stages.find((candidate) => candidate.node_id === choice?.source);
  // An individual Swiss hands on players, not teams.
  return choice && source && !isIndividual(source.stage_type) ? { stage, source, rule: choice.rule } : null;
}

/**
 * What a drag of `moved` from the list `before` to the list `after` takes. When it puts a stage above one that feeds it,
 * the places in the flow keep their wiring and the stages change places: the moved stage and the stages it passed that
 * it is wired to shift along by one. Passed stages it is not wired to (a parallel division) keep their own wiring.
 */
export function planReorder(graph: Graph, before: readonly Stage[], after: readonly Stage[], moved: Stage): ReorderPlan {
  const known = new Set(contradictions(graph, before));
  const agrees = (candidate: Graph) => contradictions(candidate, after).every((pair) => known.has(pair));
  if (agrees(graph)) return { kind: "order", orders: phasesFor(graph, after) };

  const place = (list: readonly Stage[], stage: Stage) => list.findIndex((each) => each.id === stage.id);
  const up = place(after, moved) < place(before, moved);
  const linked = (stage: Stage) => (up ? feedersOf(graph, moved).has(stage.node_id) : feedersOf(graph, stage).has(moved.node_id));
  const passed = before.filter(
    (stage) =>
      stage.id !== moved.id &&
      place(before, stage) < place(before, moved) === up &&
      place(after, stage) > place(after, moved) === up &&
      linked(stage)
  );
  if (passed.length === 0) return { kind: "unsupported" };
  const held = up ? [...passed, moved] : [moved, ...passed];
  const holds = up ? [moved, ...passed] : [...passed, moved];

  const started = held.find((stage) => statusOf(graph, stage) !== "draft");
  if (started) return { kind: "started", stage: started };
  const fits = held.every(
    (stage, index) =>
      isIndividual(stage.stage_type) === isIndividual(moved.stage_type) &&
      filtersAfter(graph, stage.node_id).every((filter) => fitsSource(filter.config, holds[index]))
  );
  if (!fits) return { kind: "unsupported" };

  const swap = new Map(held.map((stage, index) => [stage.node_id, holds[index].node_id]));
  const to = (id: number) => swap.get(id) ?? id;
  const next: Graph = {
    nodes: graph.nodes,
    edges: graph.edges.map((edge) => ({
      ...edge,
      source_node_id: to(edge.source_node_id),
      target_node_id: to(edge.target_node_id)
    }))
  };
  if (!agrees(next)) return { kind: "unsupported" };

  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const path = before.filter((stage) =>
    [graph, next].some(
      (each) =>
        stage.id === moved.id ||
        feedersOf(each, moved).has(stage.node_id) ||
        feedersOf(each, stage).has(moved.node_id)
    )
  );
  return {
    kind: "rewire",
    orders: phasesFor(next, after),
    changes: {
      // The cards change places on the canvas too, so the arrows keep running left to right.
      nodes: held.map((stage, index) => {
        const { id, kind, name, config } = nodes.get(holds[index].node_id)!;
        const { position_x, position_y } = nodes.get(stage.node_id)!;
        return { id, kind, name, config, position_x, position_y };
      }),
      edges: next.edges
        .filter((edge) => swap.has(edge.source_node_id) || swap.has(edge.target_node_id))
        .map((edge) => repoint(edge, {}))
    },
    side: up ? "before" : "after",
    neighbour: up ? passed[0] : passed[passed.length - 1],
    now: wavesOf(graph, path),
    next: wavesOf(next, path),
    advance: advanceInto(next, before, up ? passed[0] : moved)
  };
}

/**
 * The feeder and the fed one that would share a phase if the stage `stageId` ran in parallel with the stage listed above
 * it; null when the flow allows it. No rewiring makes a stage run beside the one it waits for.
 */
export function linkInPhase(
  graph: Graph,
  ordered: readonly Stage[],
  stageId: number
): { feeder: Stage; fed: Stage } | null {
  const index = ordered.findIndex((stage) => stage.id === stageId);
  const stage = ordered[index];
  const feeders = feedersOf(graph, stage);
  for (const peer of ordered) {
    if (peer.id === stageId || peer.order !== ordered[index - 1].order) continue;
    if (feeders.has(peer.node_id)) return { feeder: peer, fed: stage };
    if (feedersOf(graph, peer).has(stage.node_id)) return { feeder: stage, fed: peer };
  }
  return null;
}

/** A place a new stage can take in the flow. */
export type StagePlace = {
  key: string;
  /** The stage it takes participants from; null is the tournament's own teams (or players). */
  after: Stage | null;
  /** The stage it is put in front of; null appends it. */
  before: Stage | null;
  /** The rule already waiting in front of `before`: what a deleted stage left behind. */
  rule: FeedRule | null;
};

const placeOf = (after: Stage | null, before: Stage | null, rule: FeedRule | null = null): StagePlace => ({
  key: `${after?.id ?? "start"}:${before?.id ?? "end"}`,
  after,
  before,
  rule
});

/** A stage nothing feeds, e.g. because the stage before it was deleted: with the filter that stage left, or bare. */
function looseInput(graph: Graph, stageNodeId: number): { filter: FlowNodeRead | null } | null {
  const incoming = graph.edges.filter((edge) => edge.target_node_id === stageNodeId);
  if (incoming.length === 0) return { filter: null };
  const filter = graph.nodes.find((node) => node.id === incoming[0].source_node_id);
  const loose =
    filter !== undefined &&
    kindOf(filter) === "filter" &&
    ruleOfFilter(filter.config) !== null &&
    !graph.edges.some((edge) => edge.target_node_id === filter.id) &&
    graph.edges.filter((edge) => edge.source_node_id === filter.id).length === 1;
  return loose ? { filter } : null;
}

/** The node a tournament's first stage takes its participants from; as on the server, only when there is just one. */
function entryOf(graph: Graph, type: StageType): FlowNodeRead | null {
  const sources = graph.nodes.filter((node) => kindOf(node) === (isIndividual(type) ? "registration" : "formation"));
  return sources.length === 1 ? sources[0] : null;
}

/** The place right in front of `before`, or null when its input is not one Bracket may hand to the new stage. */
function placeBefore(graph: Graph, stages: readonly Stage[], before: Stage): StagePlace | null {
  const loose = looseInput(graph, before.node_id);
  if (loose) {
    const rule = loose.filter && ruleOfFilter(loose.filter.config);
    return entryOf(graph, before.stage_type) && placeOf(null, before, rule);
  }
  const feed = classifyStageFeed(graph, before.node_id);
  const input = feed.kind === "formed" ? feed.inner : feed;
  if (input.kind === "entry" || input.kind === "none") return placeOf(null, before);
  if (input.kind === "complex") return null;
  const above = stages.slice(0, stages.indexOf(before));
  const after = above.find((stage) => stage.node_id === input.sourceStageNodeId);
  return after ? placeOf(after, before) : null;
}

/** Where a new stage of `type` can go, top to bottom. Without a graph only the end of the list is known. */
export function stagePlaces(graph: Graph | undefined, stages: readonly Stage[], type: StageType): StagePlace[] {
  const last = stages.at(-1);
  if (!last) return [];
  if (!graph) return [placeOf(last, null)];
  const fits = (stage: Stage) => isIndividual(stage.stage_type) === isIndividual(type);
  const inserts = stages.flatMap((stage) =>
    fits(stage) && statusOf(graph, stage) === "draft" ? (placeBefore(graph, stages, stage) ?? []) : []
  );
  const feeding = new Set(stages.flatMap((stage) => [...feedersOf(graph, stage)]));
  return [null, ...stages].flatMap((after) => [
    ...inserts.filter((place) => place.after === after),
    ...(after && (after === last || (fits(after) && !feeding.has(after.node_id))) ? [placeOf(after, null)] : [])
  ]);
}

/** A group stage goes in front of a playoff that ends the list; anything else goes to the end. */
export function defaultPlace(places: readonly StagePlace[], type: StageType): StagePlace | undefined {
  const end = places.at(-1);
  const last = end?.after;
  if (last && !BRACKET_STAGE_TYPES.includes(type) && BRACKET_STAGE_TYPES.includes(last.stage_type)) {
    return places.find((place) => place.before === last) ?? end;
  }
  return end;
}

/** The one edit that puts a new stage in front of `before`: it takes over that stage's input and feeds it under `rule`. */
export function insertStageChanges(args: {
  graph: Graph;
  name: string;
  stage: FlowStageCreate;
  before: Stage;
  rule: FeedRule;
  filterName: string;
}): FlowChanges {
  const { graph, name, stage, before, rule, filterName } = args;
  const { position_x, position_y } = graph.nodes.find((node) => node.id === before.node_id)!;
  const incoming = graph.edges.filter((edge) => edge.target_node_id === before.node_id);
  const loose = looseInput(graph, before.node_id);
  const entry = loose && entryOf(graph, before.stage_type)!;
  const input: EdgeUpsert = entry
    ? {
        id: null,
        source: entry.id,
        source_port: kindOf(entry) === "formation" ? "teams" : "participants",
        target: "stage",
        target_port: "participants"
      }
    : repoint(incoming[0], { target: "stage" });
  const added = addStageChanges({ name, stage, source: null, rule, filterName });
  const fed = wire("stage", before.node_id, rule, filterName, { x: position_x, y: position_y });
  return {
    // On top of `before`: the Flow tab spreads overlapping cards by their arrows when it opens.
    nodes: [...added.nodes!.map((node) => ({ ...node, position_x, position_y })), ...fed.nodes!],
    edges: [input, ...fed.edges!],
    delete_edge_ids: loose ? incoming.map((edge) => edge.id) : [],
    delete_node_ids: loose?.filter ? [loose.filter.id] : []
  };
}
