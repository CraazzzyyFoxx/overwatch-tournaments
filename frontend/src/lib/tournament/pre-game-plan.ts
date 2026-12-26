/**
 * A tournament's pre-game rules as one editable document.
 *
 * The database keeps a full copy of the rules in every row (tournament, stage, round), and the copies drift apart.
 * The plan holds the rules once for the tournament plus explicit exceptions, and the maps of each round on their own;
 * `readPlan` finds that shape in the saved rows and `planConfigs` writes the rows back, all of them.
 */
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import type {
  PickBanConfig,
  PickBanConfigUpsertInput,
  PickBanKind,
  PickBanRound
} from "@/types/tournament.types";

import { matchesItemName } from "./pick-ban-config";
import {
  heroCore,
  isClosed,
  mapCore,
  playsByRound,
  readHeroRules,
  readMapRules,
  rulesSignature,
  type HeroRules,
  type MapRules,
  type RulesCore
} from "./pre-game-rules";

/** The tournament (no stage), a stage (no round), a round, or the third-place match of a round. */
export interface PlanScope {
  stageId: number | null;
  round: number | null;
  thirdPlace: boolean;
}

/** The maps offered for one map of a series. */
export interface MapCell {
  maps: number[];
  reserve: number | null;
}

/** What one scope sets itself; `null` = as the level above, and at the tournament: nobody has chosen yet. */
export interface ScopeRules {
  scope: PlanScope;
  map: MapRules | null;
  hero: HeroRules | null;
}

export interface PreGamePlan {
  /** The tournament first, then every exception. */
  scopes: ScopeRules[];
  /**
   * Per round (`scopeKey`), one cell per map of the series. The key of a stage or of the tournament holds the maps
   * its rounds share: each plays them until it gets its own.
   */
  cells: Record<string, MapCell[]>;
  /** Rows the page does not edit (lobby stages open no room), saved back untouched. */
  kept: PickBanConfigUpsertInput[];
}

export interface PlanContext {
  /** Every duel round in playing order. */
  rounds: readonly PickBanRound[];
  lobbyStageIds: readonly number[];
  /** Every hero of the game: the pool of rules that leave none out. */
  heroIds: readonly number[];
  groupOf: (mapId: number) => string | null;
}

/** A catalog map as the table's helpers read it. */
export interface PlanMap {
  id: number;
  name: string;
  /** Its mode; null in a game that files maps under none. */
  group: string | null;
  /** Other spellings the catalog knows, the localized names among them. */
  aliases?: readonly string[];
}

/** Fewer maps than this leave nothing to ban. */
export const MIN_CELL_MAPS = 2;
const FILL_CELL_MAPS = 3;

export const WHOLE_TOURNAMENT: PlanScope = { stageId: null, round: null, thirdPlace: false };

export function scopeKey({ stageId, round, thirdPlace }: PlanScope): string {
  return [
    stageId ?? "all",
    ...(round == null ? [] : [round]),
    ...(thirdPlace ? ["third"] : [])
  ].join(":");
}

function scopeOfKey(key: string): PlanScope {
  const [stage, round, third] = key.split(":");
  return {
    stageId: stage === "all" ? null : Number(stage),
    round: round == null ? null : Number(round),
    thirdPlace: third != null
  };
}

export function roundScope(
  round: Pick<PickBanRound, "stage_id" | "round" | "third_place">
): PlanScope {
  return { stageId: round.stage_id, round: round.round, thirdPlace: round.third_place };
}

/** The scope and the ones it falls back to, narrowest first. */
function levels(scope: PlanScope): PlanScope[] {
  return [
    ...(scope.round == null ? [] : [scope]),
    ...(scope.stageId == null ? [] : [{ stageId: scope.stageId, round: null, thirdPlace: false }]),
    WHOLE_TOURNAMENT
  ];
}

const ownRules = (plan: PreGamePlan, scope: PlanScope) => {
  const key = scopeKey(scope);
  return plan.scopes.find((one) => scopeKey(one.scope) === key);
};

/** The rules a scope plays by, and the scope that sets them. */
export function rulesAt<Kind extends PickBanKind>(
  plan: PreGamePlan,
  kind: Kind,
  scope: PlanScope
): { rules: ScopeRules[Kind]; from: PlanScope } {
  for (const level of levels(scope)) {
    const rules = ownRules(plan, level)?.[kind];
    if (rules != null) return { rules, from: level };
  }
  return { rules: null, from: WHOLE_TOURNAMENT };
}

/** Sets a scope's own rules of one kind; `null` returns it to the level above. */
export function setRules<Kind extends PickBanKind>(
  plan: PreGamePlan,
  kind: Kind,
  scope: PlanScope,
  rules: ScopeRules[Kind]
): PreGamePlan {
  const key = scopeKey(scope);
  return {
    ...plan,
    scopes: plan.scopes.map((one) =>
      scopeKey(one.scope) === key ? { ...one, [kind]: rules } : one
    )
  };
}

export function addScope(plan: PreGamePlan, scope: PlanScope): PreGamePlan {
  if (ownRules(plan, scope) != null) return plan;
  return { ...plan, scopes: [...plan.scopes, { scope, map: null, hero: null }] };
}

export function removeScope(plan: PreGamePlan, scope: PlanScope): PreGamePlan {
  const key = scopeKey(scope);
  return { ...plan, scopes: plan.scopes.filter((one) => scopeKey(one.scope) !== key) };
}

/** The maps a scope plays: its own, else those a wider level shares, as long as that level plays by rounds too. */
function storedCells(plan: PreGamePlan, scope: PlanScope): readonly MapCell[] {
  for (const level of levels(scope)) {
    const { rules } = rulesAt(plan, "map", level);
    if (rules == null || !playsByRound(rules)) break;
    const cells = plan.cells[scopeKey(level)];
    if (cells != null) return cells;
  }
  return [];
}

/** One cell per map of the series: what the round has, padded with empty ones. */
export function cellsOf(plan: PreGamePlan, round: PickBanRound): MapCell[] {
  const cells = storedCells(plan, roundScope(round));
  return Array.from(
    { length: round.best_of },
    (_, index) => cells[index] ?? { maps: [], reserve: null }
  );
}

/** The table with a round's cells replaced. What it holds past the series (it used to be longer) stays behind them. */
export function withCells(
  plan: PreGamePlan,
  round: PickBanRound,
  cells: readonly MapCell[]
): PreGamePlan["cells"] {
  const scope = roundScope(round);
  return {
    ...plan.cells,
    [scopeKey(scope)]: [...cells, ...storedCells(plan, scope).slice(round.best_of)]
  };
}

export interface RulesGroup {
  /** The narrowest level that sets any of the rules. */
  scope: PlanScope;
  map: MapRules | null;
  hero: HeroRules | null;
  rounds: PickBanRound[];
}

/** The rounds by the rules they play, those under the common ones first; the common rules alone without a bracket. */
export function groupByRules(plan: PreGamePlan, rounds: readonly PickBanRound[]): RulesGroup[] {
  const groups = new Map<string, RulesGroup>();
  for (const round of rounds.length > 0 ? rounds : [null]) {
    const at = round == null ? WHOLE_TOURNAMENT : roundScope(round);
    const map = rulesAt(plan, "map", at);
    const hero = rulesAt(plan, CHARACTER_PICK_BAN_KIND, at);
    const sources = [scopeKey(map.from), scopeKey(hero.from)];
    const group = groups.get(sources.join()) ?? {
      scope: levels(at).find((level) => sources.includes(scopeKey(level))) ?? WHOLE_TOURNAMENT,
      map: map.rules,
      hero: hero.rules,
      rounds: []
    };
    if (round != null) group.rounds.push(round);
    groups.set(sources.join(), group);
  }
  const isException = ({ scope }: RulesGroup) => Number(scope.stageId != null);
  return [...groups.values()].sort((left, right) => isException(left) - isException(right));
}

/** The rounds a scope's rules of one kind reach: those under it that no closer level gives rules of their own. */
export function reachedBy(
  plan: PreGamePlan,
  kind: PickBanKind,
  scope: PlanScope,
  rounds: readonly PickBanRound[]
): PickBanRound[] {
  const key = scopeKey(scope);
  return rounds.filter((round) => {
    const own = levels(roundScope(round));
    const reach = own.findIndex((level) => scopeKey(level) === key);
    return (
      reach >= 0 && own.slice(0, reach).every((level) => ownRules(plan, level)?.[kind] == null)
    );
  });
}

/** The fewest maps the captains of these rounds can be left to ban from, whatever they banned before. */
export function fewestOffered(
  plan: PreGamePlan,
  rounds: readonly PickBanRound[]
): number | undefined {
  const counts = rounds.flatMap((round) => {
    const { rules } = rulesAt(plan, "map", roundScope(round));
    const cells = cellsOf(plan, round).map((cell) => cell.maps);
    return cells.map((maps, index) =>
      rules?.noReturn
        ? maps.filter((id) => !cells.slice(0, index).some((earlier) => earlier.includes(id))).length
        : maps.length
    );
  });
  const playable = counts.filter((count) => count >= MIN_CELL_MAPS);
  return playable.length > 0 ? Math.min(...playable) : undefined;
}

/** Rules that take their maps from a shared list nobody has filled. */
export const lacksList = (rules: MapRules | null): boolean =>
  rules != null && rules.format !== "none" && !playsByRound(rules) && rules.items.length === 0;

/** Exceptions with an empty list under a level with something to play: the server would play that level instead. */
export function ignoredExceptions(
  plan: PreGamePlan,
  configs: readonly PickBanConfigUpsertInput[]
): PlanScope[] {
  const decided = new Set(
    configs.flatMap((row) =>
      row.kind === "map" && decides(row)
        ? [
            scopeKey({
              stageId: row.stage_id ?? null,
              round: row.round ?? null,
              thirdPlace: row.third_place ?? false
            })
          ]
        : []
    )
  );
  return plan.scopes.flatMap(({ scope, map }) =>
    scope.stageId != null &&
    lacksList(map) &&
    levels(scope).some((level) => decided.has(scopeKey(level)))
      ? [scope]
      : []
  );
}

/** The rounds whose maps come from the table. */
export function tableRounds(plan: PreGamePlan, rounds: readonly PickBanRound[]): PickBanRound[] {
  return rounds.filter((round) => {
    const { rules } = rulesAt(plan, "map", roundScope(round));
    return rules != null && playsByRound(rules);
  });
}

// ── rows → plan ─────────────────────────────────────────────────────────────

/** Whether a row ends the search for a scope's rules: it has something to play, or says there is nothing. */
const decides = (row: Pick<PickBanConfigUpsertInput, "ruleset" | "item_ids" | "slots">) =>
  row.ruleset.phases.length === 0 ||
  (row.item_ids ?? []).length > 0 ||
  (row.slots ?? []).length > 0;

const scopeOfRow = (row: PickBanConfig): PlanScope => ({
  stageId: row.stage_id,
  round: row.round,
  thirdPlace: row.third_place
});

/**
 * The row a scope's room opens with, as the server's cascade picks it (`pick_config`): the closest that decides, else
 * the closest of all, whose rules are there but nothing to play.
 */
function pickRow(rows: readonly PickBanConfig[], scope: PlanScope): PickBanConfig | undefined {
  const own = levels(scope).flatMap((level) => {
    const key = scopeKey(level);
    return rows.find((one) => scopeKey(scopeOfRow(one)) === key) ?? [];
  });
  return own.find(decides) ?? own[0];
}

interface KindRules<Rules> {
  base: Rules | null;
  exceptions: { scope: PlanScope; rules: Rules }[];
}

function readKind<Rules>(
  rows: readonly PickBanConfig[],
  rounds: readonly PickBanRound[],
  read: (row: PickBanConfig) => Rules,
  sign: (rules: Rules) => string
): KindRules<Rules> {
  const landed = rounds.flatMap((round) => {
    const row = pickRow(rows, roundScope(round));
    return row == null ? [] : [{ round, row }];
  });
  const tournament = rows.find((row) => row.stage_id == null);
  /**
   * A wide row is that level's choice when a round lands on it. One that plays by rounds is so with every round on a
   * row of its own, too: they repeat its rules beside their maps.
   */
  const leads = (row: PickBanConfig, covered: typeof landed) =>
    isClosed(row) ||
    covered.some((one) => one.row === row) ||
    (row.mode === "slots"
      ? !covered.some((one) => one.row === tournament)
      : covered.length === 0 && pickRow(rows, scopeOfRow(row)) === row);

  // Rows of an older page name no common rules, only copies of them (and, at the tournament, a list without maps).
  // The rules most rounds play become the common ones where that starts no match: when every round has rules, or when
  // they open no room without a round's own maps.
  const played = landed.filter(({ row }) => decides(row)).map(({ row }) => row);
  const common = mostCommon(played, (row) => sign(read(row)));
  const base =
    tournament != null &&
    (tournament.mode === "slots" || decides(tournament)) &&
    leads(tournament, landed)
      ? tournament
      : common != null &&
          (played.length === rounds.length || (common.kind === "map" && common.mode === "slots"))
        ? common
        : (tournament ?? null);
  const baseRules = base == null ? null : read(base);

  const narrow = rows.filter((row) => row.stage_id != null);
  const exceptions: KindRules<Rules>["exceptions"] = [];
  const differs = (rules: Rules, from: Rules | null) => from == null || sign(rules) !== sign(from);
  for (const stageId of new Set([
    ...rounds.map((round) => round.stage_id),
    ...narrow.map((row) => row.stage_id)
  ])) {
    const inStage = landed.filter((one) => one.round.stage_id === stageId);
    const ofStage = rounds.filter((round) => round.stage_id === stageId);
    const wide = narrow.find((row) => row.stage_id === stageId && row.round == null);
    const own = narrow
      .filter(
        (row) =>
          row.stage_id === stageId && row.round != null && pickRow(rows, scopeOfRow(row)) === row
      )
      .map((row) => ({ scope: scopeOfRow(row), rules: read(row) }));
    let stageRules = wide != null && leads(wide, inStage) ? read(wide) : null;
    // Every round of the stage plays the same rules of its own: that is one exception, not one per round.
    if (
      stageRules == null &&
      ofStage.length > 0 &&
      own.every((one) => !differs(one.rules, own[0].rules)) &&
      ofStage.every((round) =>
        own.some((one) => scopeKey(one.scope) === scopeKey(roundScope(round)))
      )
    ) {
      stageRules = own[0].rules;
    }
    let above = baseRules;
    if (stageRules != null && differs(stageRules, baseRules)) {
      exceptions.push({ scope: { stageId, round: null, thirdPlace: false }, rules: stageRules });
      above = stageRules;
    }
    exceptions.push(...own.filter((one) => differs(one.rules, above)));
  }
  return { base: baseRules, exceptions };
}

function mostCommon<Item>(items: readonly Item[], sign: (item: Item) => string): Item | null {
  const counts = new Map<string, { item: Item; count: number }>();
  for (const item of items) {
    const key = sign(item);
    const seen = counts.get(key);
    if (seen == null) counts.set(key, { item, count: 1 });
    else seen.count += 1;
  }
  return [...counts.values()].sort((left, right) => right.count - left.count)[0]?.item ?? null;
}

function mapSignature(rules: MapRules): string {
  const core = mapCore(rules);
  const pool = core.mode === "slots" ? [] : [...rules.items].sort((left, right) => left - right);
  return `${rulesSignature(core, "map")}|${pool.join()}`;
}

function heroSignature(rules: HeroRules): string {
  const pool =
    rules.items == null ? "all" : [...rules.items].sort((left, right) => left - right).join();
  return `${rulesSignature(heroCore(rules), CHARACTER_PICK_BAN_KIND)}|${rules.slots == null ? pool : JSON.stringify(rules.slots)}`;
}

const toCells = (slots: PickBanConfig["slots"]): MapCell[] =>
  [...slots]
    .sort((left, right) => left.position - right.position)
    .map((slot) => ({ maps: [...slot.candidates], reserve: slot.reserve_item_id }));

/** A saved row as a save sends it. */
export const rowInput = ({
  id: _id,
  tournament_id: _tournament,
  stage_type: _format,
  slots,
  ...row
}: PickBanConfig): PickBanConfigUpsertInput => ({
  ...row,
  slots: slots.map(({ candidates, reserve_item_id }) => ({ candidates, reserve_item_id }))
});

export function readPlan(configs: readonly PickBanConfig[], context: PlanContext): PreGamePlan {
  const { rounds, lobbyStageIds, heroIds, groupOf } = context;
  const isKept = (row: PickBanConfig) =>
    row.stage_id != null && lobbyStageIds.includes(row.stage_id);
  const mapRows = configs.filter((row) => row.kind === "map" && !isKept(row));
  const heroRows = configs.filter((row) => row.kind === CHARACTER_PICK_BAN_KIND && !isKept(row));
  const maps = readKind(mapRows, rounds, (row) => readMapRules(row, groupOf), mapSignature);
  const heroes = readKind(heroRows, rounds, (row) => readHeroRules(row, heroIds), heroSignature);

  let plan: PreGamePlan = {
    scopes: [{ scope: WHOLE_TOURNAMENT, map: maps.base, hero: heroes.base }],
    cells: {},
    kept: configs.filter(isKept).map(rowInput)
  };
  for (const { scope, rules } of maps.exceptions)
    plan = setRules(addScope(plan, scope), "map", scope, rules);
  for (const { scope, rules } of heroes.exceptions)
    plan = setRules(addScope(plan, scope), CHARACTER_PICK_BAN_KIND, scope, rules);
  plan.scopes = sortScopes(plan.scopes, rounds);

  // Of every level, and of rounds the bracket no longer (or does not yet) show.
  for (const row of mapRows) {
    if (row.mode === "slots" && row.slots.length > 0)
      plan.cells[scopeKey(scopeOfRow(row))] = toCells(row.slots);
  }
  return plan;
}

/** The tournament, then the exceptions in playing order, a stage before its rounds. */
export function sortScopes(
  scopes: readonly ScopeRules[],
  rounds: readonly PickBanRound[]
): ScopeRules[] {
  const order = rounds.map((round) => scopeKey(roundScope(round)));
  const rank = ({ scope }: ScopeRules) => {
    if (scope.stageId == null) return -1;
    const index =
      scope.round == null
        ? rounds.findIndex((round) => round.stage_id === scope.stageId) - 0.5
        : order.indexOf(scopeKey(scope));
    return index < -0.5 ? rounds.length : index;
  };
  return [...scopes].sort((left, right) => rank(left) - rank(right));
}

// ── plan → rows ─────────────────────────────────────────────────────────────

function toRow(
  kind: PickBanKind,
  scope: PlanScope,
  core: RulesCore,
  pool: { items?: readonly number[]; cells?: readonly MapCell[] }
): PickBanConfigUpsertInput {
  return {
    kind,
    stage_id: scope.stageId,
    round: scope.round,
    third_place: scope.thirdPlace,
    mode: core.mode,
    first_ban_rotation: core.rotation,
    ruleset: core.ruleset,
    item_ids:
      core.ruleset.phases.length === 0 || core.mode === "slots" ? [] : [...(pool.items ?? [])],
    slots: (pool.cells ?? []).map(({ maps, reserve }) => ({
      candidates: maps,
      reserve_item_id: reserve != null && !maps.includes(reserve) ? reserve : null
    }))
  };
}

const holdsAnything = (cells: readonly MapCell[]) =>
  cells.some((cell) => cell.maps.length > 0 || cell.reserve != null);

/** Every row the plan means; saving them replaces whatever the tournament had. */
export function planConfigs(plan: PreGamePlan, context: PlanContext): PickBanConfigUpsertInput[] {
  const heroes = plan.scopes.flatMap(({ scope, hero }) => {
    if (hero == null) return [];
    const pool =
      hero.slots == null
        ? { items: hero.items ?? context.heroIds }
        : { cells: toCells(hero.slots) };
    return [toRow(CHARACTER_PICK_BAN_KIND, scope, heroCore(hero), pool)];
  });

  const maps = new Map<string, PickBanConfigUpsertInput>();
  const rounds = new Map(context.rounds.map((round) => [scopeKey(roundScope(round)), round]));
  const ruled = plan.scopes.filter((one) => one.map != null).map((one) => scopeKey(one.scope));
  // Widest first: whether an empty level has to say so depends on what it would fall back to.
  const keys = [...new Set([...ruled, ...rounds.keys(), ...Object.keys(plan.cells)])].sort(
    (left, right) => levels(scopeOfKey(left)).length - levels(scopeOfKey(right)).length
  );
  for (const key of keys) {
    const scope = scopeOfKey(key);
    const { rules, from } = rulesAt(plan, "map", scope);
    if (rules == null) continue;
    const isOwn = scopeKey(from) === key;
    if (!playsByRound(rules)) {
      if (isOwn) maps.set(key, toRow("map", scope, mapCore(rules), { items: rules.items }));
      continue;
    }
    // Rules of its own play the maps only from a row of its own, so shared maps are written there again.
    const cells = plan.cells[key] ?? (isOwn ? storedCells(plan, scope) : []);
    const falls = levels(scope).some((level) => {
      const row = maps.get(scopeKey(level));
      return row != null && decides(row);
    });
    const round = rounds.get(key);
    const empty =
      cells.length === 0 && storedCells(plan, scope).length === 0 && round != null
        ? cellsOf(plan, round)
        : cells;
    if (holdsAnything(cells)) maps.set(key, toRow("map", scope, mapCore(rules), { cells }));
    // An unfilled round must read as unfilled, not play what a wider level has.
    else if (falls && empty.length > 0)
      maps.set(key, toRow("map", scope, mapCore(rules), { cells: empty }));
    else if (isOwn) maps.set(key, toRow("map", scope, mapCore(rules), {}));
  }
  return [...plan.kept, ...heroes, ...maps.values()];
}

// ── filling the table ───────────────────────────────────────────────────────

/** `items` by ascending score, ties in random order. */
function ranked<Item>(
  items: readonly Item[],
  score: (item: Item) => number[],
  random: () => number
): Item[] {
  return items
    .map((item) => ({ item, key: [...score(item), random()] }))
    .sort((left, right) => {
      const at = left.key.findIndex((value, index) => value !== right.key[index]);
      return at < 0 ? 0 : left.key[at] - right.key[at];
    })
    .map(({ item }) => item);
}

function byMode(maps: readonly PlanMap[]): Map<string, PlanMap[]> {
  const modes = new Map<string, PlanMap[]>();
  for (const map of maps) modes.set(map.group ?? "", [...(modes.get(map.group ?? "") ?? []), map]);
  return modes;
}

/**
 * Fills every map of the series that has nothing to ban from: a mode of its own and three maps of it. Modes and maps
 * take turns across the whole table, so none is played far more often than the others. Filled cells stay.
 */
export function autofillCells(
  plan: PreGamePlan,
  rounds: readonly PickBanRound[],
  maps: readonly PlanMap[],
  random: () => number = Math.random
): PreGamePlan["cells"] {
  const modes = byMode(maps);
  const usable = [...modes]
    .filter(([, inMode]) => inMode.length >= MIN_CELL_MAPS)
    .map(([mode]) => mode);
  if (usable.length === 0) return plan.cells;
  const modeOf = new Map(maps.map((map) => [map.id, map.group ?? ""]));
  const mapUses = new Map<number, number>();
  const modeUses = new Map<string, number>();
  const count = (cell: MapCell) => {
    for (const id of cell.maps) mapUses.set(id, (mapUses.get(id) ?? 0) + 1);
    for (const mode of new Set(cell.maps.map((id) => modeOf.get(id) ?? ""))) {
      modeUses.set(mode, (modeUses.get(mode) ?? 0) + 1);
    }
  };
  const targets = tableRounds(plan, rounds);
  for (const round of targets)
    cellsOf(plan, round)
      .filter((cell) => cell.maps.length >= MIN_CELL_MAPS)
      .forEach(count);

  let filled = plan;
  for (const round of targets) {
    const cells = cellsOf(plan, round);
    if (cells.every((cell) => cell.maps.length >= MIN_CELL_MAPS)) continue;
    const offered = new Set(cells.flatMap((cell) => cell.maps));
    const taken = new Set(
      cells
        .filter((cell) => cell.maps.length >= MIN_CELL_MAPS)
        .flatMap((cell) => cell.maps.map((id) => modeOf.get(id) ?? ""))
    );
    const complete = cells.map((cell) => {
      if (cell.maps.length >= MIN_CELL_MAPS) return cell;
      const started = cell.maps.length > 0 ? modeOf.get(cell.maps[0]) : undefined;
      const [mode] = ranked(
        usable,
        (one) => [one === started ? 0 : 1, taken.has(one) ? 1 : 0, modeUses.get(one) ?? 0],
        random
      );
      const more = ranked(
        (modes.get(mode) ?? []).filter(
          (map) => !cell.maps.includes(map.id) && map.id !== cell.reserve
        ),
        (map) => [offered.has(map.id) ? 1 : 0, mapUses.get(map.id) ?? 0],
        random
      ).slice(0, FILL_CELL_MAPS - cell.maps.length);
      const next = { ...cell, maps: [...cell.maps, ...more.map((map) => map.id)] };
      next.maps.forEach((id) => offered.add(id));
      taken.add(mode);
      count(next);
      return next;
    });
    filled = { ...filled, cells: withCells(filled, round, complete) };
  }
  return filled.cells;
}

/** A shared pool of `size` maps with the modes as even as they come. */
export function suggestPool(
  maps: readonly PlanMap[],
  size: number,
  random: () => number = Math.random
): number[] {
  const queues = ranked([...byMode(maps).values()], () => [], random).map((inMode) =>
    ranked(inMode, () => [], random)
  );
  const pool: number[] = [];
  for (let turn = 0; pool.length < Math.min(size, maps.length); turn += 1) {
    const next = queues[turn % queues.length].shift();
    if (next != null) pool.push(next.id);
  }
  return pool;
}

// ── pasted text ─────────────────────────────────────────────────────────────

/** One space between words, "No." signs dropped, the columns of a copied spreadsheet apart: what the rest expects. */
const plainLine = (line: string) =>
  line
    .replaceAll("\t", " | ")
    .replace(/[\s№]+/gu, " ")
    .trim();
const ROUND_HEADING = /^(?:раунд|тур|round|r) ?(\d+) ?[.:)–—-]* ?/iu;
const ROUND_ANYWHERE = /(?:раунд|тур|round) ?(\d+)/iu;
const LINE_NUMBER = /^(?:(?:карта|map) ?)?\d+(?: ?[.:)|–—-] ?| )/iu;
const NAME_BREAK = /[/,;|•]+| (?:или|or|vs\.?) /iu;

/** Letters and digits only: a regulation writes "Kings Row" and "Paraiso" for "King’s Row" and "Paraíso". */
const plainName = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();

function findMap(name: string, maps: readonly PlanMap[]): PlanMap | undefined {
  const wanted = plainName(name);
  if (wanted.length < 3) return undefined;
  const spellings = (map: PlanMap) => [map.name, ...(map.aliases ?? [])];
  return (
    maps.find((map) => spellings(map).some((spelling) => plainName(spelling) === wanted)) ??
    maps.find((map) => spellings(map).some((spelling) => plainName(spelling).startsWith(wanted))) ??
    maps.find((map) => spellings(map).some((spelling) => matchesItemName(spelling, name)))
  );
}

export interface PastedMaps {
  cells: PreGamePlan["cells"];
  /** The rounds that got maps, in the order they were filled. */
  rounds: PickBanRound[];
  found: number;
  /** Maps nobody recognised, and rounds the stage does not have. */
  unknown: string[];
}

/**
 * Reads a regulation's map list: one line per map of the series, names split by a slash, a comma or the like. Lines go
 * into the stage's cells one after another starting at `from`; a line like "Round 3" jumps to that round, and the maps
 * under a round the stage does not have are left out.
 */
export function pasteMaps(
  text: string,
  plan: PreGamePlan,
  from: PickBanRound,
  rounds: readonly PickBanRound[],
  maps: readonly PlanMap[]
): PastedMaps {
  const stageRounds = rounds.filter((round) => round.stage_id === from.stage_id);
  const modeNames = new Set([...byMode(maps).keys()].map(plainName));
  const result: Omit<PastedMaps, "cells"> = { rounds: [], found: 0, unknown: [] };
  let filled = plan;
  let at = stageRounds.indexOf(from);
  let cell = 0;
  let elsewhere = false;
  const jumpTo = (number: string, heading: string) => {
    const index = stageRounds.findIndex(
      (round) => round.round === Number(number) && !round.third_place
    );
    elsewhere = index < 0;
    if (elsewhere) result.unknown.push(heading.slice(0, heading.indexOf(number) + number.length));
    else [at, cell] = [index, 0];
  };
  for (const raw of text.split(/\r?\n/)) {
    let line = plainLine(raw);
    const heading = ROUND_HEADING.exec(line);
    if (heading != null) {
      jumpTo(heading[1], heading[0]);
      line = line.slice(heading[0].length);
    }
    const numbered = LINE_NUMBER.test(line);
    line = line.replace(LINE_NUMBER, "");
    const mode = /^([^:]+):/.exec(line);
    if (mode != null && modeNames.has(plainName(mode[1]))) line = line.slice(mode[0].length);
    const names = line
      .split(NAME_BREAK)
      .map((name) => name.trim())
      .filter(Boolean);
    const known = names.map((name) => ({ name, map: findMap(name, maps) }));
    const found = known.flatMap(({ map }) => (map == null ? [] : [map.id]));
    if (found.length === 0 && heading == null) {
      const title = ROUND_ANYWHERE.exec(line);
      if (title != null) {
        jumpTo(title[1], title[0]);
        continue;
      }
    }
    if (elsewhere) continue;
    // A title or a remark between the maps is not a map nobody recognised.
    if (found.length === 0 && names.length < 2 && !numbered) continue;
    result.unknown.push(...known.filter(({ map }) => map == null).map(({ name }) => name));
    while (stageRounds[at] != null && cell >= stageRounds[at].best_of) [at, cell] = [at + 1, 0];
    const round = stageRounds[at];
    if (round == null) break;
    if (found.length > 0) {
      const cells = cellsOf(filled, round);
      cells[cell] = { ...cells[cell], maps: [...new Set(found)] };
      filled = { ...filled, cells: withCells(filled, round, cells) };
      result.found += found.length;
      if (!result.rounds.includes(round)) result.rounds.push(round);
    }
    cell += 1;
  }
  return { ...result, cells: filled.cells };
}

// ── copying another tournament ──────────────────────────────────────────────

/** What a copy matches by: the stages in order, and the rounds of each. */
export interface PlanLayout {
  stageIds: readonly number[];
  rounds: readonly PickBanRound[];
}

/**
 * Another tournament's plan laid over this one: stages match by their place in the order, rounds by their place in
 * the stage. What has no counterpart is dropped, what finds none stays empty. A pool that left heroes out is not
 * copied: it named the heroes of its day. The heroes of the first map are: the rules name them.
 */
export function copyPlan(
  source: PreGamePlan,
  from: PlanLayout,
  target: PreGamePlan,
  to: PlanLayout
): PreGamePlan {
  const inOrder = ({ rounds }: PlanLayout, stageId: number, thirdPlace: boolean) =>
    rounds.filter((round) => round.stage_id === stageId && round.third_place === thirdPlace);
  /** The same place in this tournament. */
  const moved = (scope: PlanScope): PlanScope | null => {
    if (scope.stageId == null) return scope;
    const stageId = to.stageIds[from.stageIds.indexOf(scope.stageId)];
    if (stageId == null) return null;
    if (scope.round == null) return { ...scope, stageId };
    const index = inOrder(from, scope.stageId, scope.thirdPlace).findIndex(
      (round) => round.round === scope.round
    );
    const round = inOrder(to, stageId, scope.thirdPlace)[index];
    return round == null ? null : roundScope(round);
  };

  const scopes = source.scopes.flatMap(({ scope, map, hero }) => {
    const there = moved(scope);
    return there == null
      ? []
      : [{ scope: there, map, hero: hero == null ? null : { ...hero, items: null } }];
  });
  const lengths = new Map(to.rounds.map((round) => [scopeKey(roundScope(round)), round.best_of]));
  const cells: PreGamePlan["cells"] = {};
  for (const [key, stored] of Object.entries(source.cells)) {
    const there = moved(scopeOfKey(key));
    if (there != null) cells[scopeKey(there)] = stored.slice(0, lengths.get(scopeKey(there)));
  }
  return { scopes: sortScopes(scopes, to.rounds), cells, kept: target.kept };
}
