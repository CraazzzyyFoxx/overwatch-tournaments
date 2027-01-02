/**
 * Editing one `PickBanRuleset` by hand, the bracket facts pre-game rules are scoped by, and a scrim's custom pool.
 *
 * The document is edited as it is stored and sent: whether it is playable is `validateRuleset`'s answer, and a second
 * opinion here could only drift from the engine that runs it.
 */
import { resolveBestOf } from "@/lib/tournament/best-of";
import { projectStage } from "@/lib/bracket/projection";
import type {
  PickBanActors,
  PickBanCondition,
  PickBanConfigUpsertInput,
  PickBanKind,
  PickBanRuleset,
  PickBanRulesetPhase,
  PickBanRulesetStep,
  PickBanTimeoutPolicy,
  Stage,
} from "@/types/tournament.types";

// The rules catalog does not expose a game's side codes.
export const PICK_BAN_GAME_SIDES: Readonly<Record<string, readonly string[]>> = {
  lol: ["blue", "red"], deadlock: ["hidden_king", "archmother"], valorant: ["attack", "defense"],
};

/** Every actor resolution the menu offers, in menu order (§1). `side:<code>` is authored only for a discipline with sides. */
export const PICK_BAN_ACTORS: PickBanActors[] = [
  "first",
  "second",
  "both",
  "slot:1",
  "slot:2",
  "winner_prev",
  "loser_prev",
  "system",
];

/** The `actors.*` / `actorsHint.*` message key of an actor token. */
export type PickBanActorsKey =
  | "first"
  | "second"
  | "both"
  | "slot_1"
  | "slot_2"
  | "other"
  | "winner_prev"
  | "loser_prev"
  | "system";

export function actorsMessageKey(actors: PickBanActors): PickBanActorsKey {
  // Older exports use home/away for fixed seats.
  if (["slot:1", "home"].includes(actors)) return "slot_1";
  if (["slot:2", "away"].includes(actors)) return "slot_2";
  if (actors.startsWith("slot:") || actors.startsWith("side:")) return "other";
  return actors as PickBanActorsKey;
}

export const PICK_BAN_TIMEOUTS: PickBanTimeoutPolicy[] = ["random_fill", "lock_draft", "wait"];

// ── ruleset factories ────────────────────────────────────────────────────────

/** The rules a scrim starts from: maps are banned down from the shared pool, hero bans are laid out by the dialog. */
export function emptyRuleset(kind: PickBanKind): PickBanRuleset {
  return {
    version: 2,
    timer_seconds: null,
    on_timeout: "random_fill",
    phases: [
      {
        id: "main",
        name: null,
        when: {},
        pool_filter: {},
        generator: kind === "map" ? "bracket" : null,
        steps: [],
      },
    ],
  };
}

/**
 * Mints ids no phase or step of `ruleset` carries, and remembers what it just
 * handed out — duplicating a phase needs several at once.
 */
function idAllocator(ruleset: PickBanRuleset): (prefix: string) => string {
  const taken = new Set<string>(
    ruleset.phases.flatMap((phase) => [phase.id, ...phase.steps.map((step) => step.id)])
  );
  return (prefix) => {
    for (let index = 1; ; index += 1) {
      const candidate = `${prefix}${index}`;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
  };
}

export function newPhase(ruleset: PickBanRuleset): PickBanRulesetPhase {
  return {
    id: idAllocator(ruleset)("phase"),
    name: null,
    when: {},
    pool_filter: {},
    generator: null,
    steps: [],
  };
}

/** One open ban, for this map only. */
function baseStep(id: string): PickBanRulesetStep {
  return {
    id,
    action: "ban",
    actors: "first",
    count: 1,
    min: null,
    blind: false,
    target: null,
    lifetime: 1,
    timer_seconds: null,
    on_timeout: null,
    dispute: { enabled: false, max: 0 },
    eligible: {},
    constraints: [],
  };
}

export function appendMove(ruleset: PickBanRuleset, lane: PickBanRulesetPhase, discipline: string): PickBanRuleset {
  const step = baseStep(idAllocator(ruleset)("step"));
  const last = lane.steps.findLast((move) => !["decider", "side_pick", "assign"].includes(move.action));
  if (last) {
    step.action = last.action;
    step.lifetime = last.action === "ban" ? last.lifetime : null;
    step.actors = otherActor(last.actors, discipline);
  }
  // A decider settles what is left, so it stays the lane's last move.
  const at = lane.steps.length - (lane.steps.at(-1)?.action === "decider" ? 1 : 0);
  return updatePhase(ruleset, lane.id, { steps: lane.steps.toSpliced(at, 0, step) });
}

function otherActor(actor: PickBanActors, discipline: string): PickBanActors {
  if (actor.startsWith("side:")) {
    const other = PICK_BAN_GAME_SIDES[discipline]?.find((code) => code !== actor.slice(5));
    if (other) return `side:${other}`;
  }
  switch (actor) {
    case "first": return "second";
    case "second": return "first";
    case "slot:1": return "slot:2";
    case "slot:2": return "slot:1";
    case "winner_prev": return "loser_prev";
    case "loser_prev": return "winner_prev";
    default: return "first";
  }
}

// ── ruleset editing ──────────────────────────────────────────────────────────

/** `list` with the item at `index` moved by `delta`, or unchanged at an edge. */
function moved<T>(list: T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function updatePhase(
  ruleset: PickBanRuleset,
  phaseId: string,
  patch: Partial<PickBanRulesetPhase>
): PickBanRuleset {
  return {
    ...ruleset,
    phases: ruleset.phases.map((phase) => (phase.id === phaseId ? { ...phase, ...patch } : phase)),
  };
}

export function movePhase(ruleset: PickBanRuleset, phaseId: string, delta: number): PickBanRuleset {
  const index = ruleset.phases.findIndex((phase) => phase.id === phaseId);
  if (index < 0) return ruleset;
  return { ...ruleset, phases: moved(ruleset.phases, index, delta) };
}

export function removePhase(ruleset: PickBanRuleset, phaseId: string): PickBanRuleset {
  return { ...ruleset, phases: ruleset.phases.filter((phase) => phase.id !== phaseId) };
}

export function duplicatePhase(ruleset: PickBanRuleset, phaseId: string): PickBanRuleset {
  const index = ruleset.phases.findIndex((phase) => phase.id === phaseId);
  if (index < 0) return ruleset;
  const source = ruleset.phases[index];
  // Ids are unique across the whole ruleset, so the copy's steps are renamed
  // too — a duplicate that shared step ids would make `resolved_sequence_json`
  // ambiguous about which phase a step came from.
  const nextId = idAllocator(ruleset);
  const copy: PickBanRulesetPhase = {
    ...source,
    id: nextId("phase"),
    steps: source.steps.map((step) => ({ ...step, id: nextId("step") })),
  };
  const phases = [...ruleset.phases];
  phases.splice(index + 1, 0, copy);
  return { ...ruleset, phases };
}

export function updateStep(
  ruleset: PickBanRuleset,
  phaseId: string,
  stepId: string,
  patch: Partial<PickBanRulesetStep>
): PickBanRuleset {
  return updatePhaseSteps(ruleset, phaseId, (steps) =>
    steps.map((step) => (step.id === stepId ? { ...step, ...patch } : step))
  );
}

export function relocateMove(
  ruleset: PickBanRuleset, stepId: string, laneId: string, position: number,
): PickBanRuleset {
  const source = ruleset.phases.find((lane) => lane.steps.some((step) => step.id === stepId));
  const target = ruleset.phases.find((lane) => lane.id === laneId);
  if (!source || !target || target.generator) return ruleset;
  const from = source.steps.findIndex((step) => step.id === stepId);
  if (source === target && from === position) return ruleset;
  const remaining = source.steps.filter((_, index) => index !== from);
  const steps = source === target ? remaining : [...target.steps];
  steps.splice(position, 0, source.steps[from]);
  return {
    ...ruleset,
    phases: ruleset.phases.map((lane) => lane === target ? { ...lane, steps }
      : lane === source ? { ...lane, steps: remaining } : lane),
  };
}

export function removeStep(ruleset: PickBanRuleset, phaseId: string, stepId: string): PickBanRuleset {
  return updatePhaseSteps(ruleset, phaseId, (steps) => steps.filter((step) => step.id !== stepId));
}

function updatePhaseSteps(
  ruleset: PickBanRuleset,
  phaseId: string,
  edit: (steps: PickBanRulesetStep[]) => PickBanRulesetStep[]
): PickBanRuleset {
  return {
    ...ruleset,
    phases: ruleset.phases.map((phase) =>
      phase.id === phaseId ? { ...phase, steps: edit(phase.steps) } : phase
    ),
  };
}

const noRepeat: PickBanCondition = {
  NOT: { type: "banned_by", params: { by: "self", scope: "series" } },
};

function isNoRepeat(node: PickBanCondition) {
  return "NOT" in node && "type" in node.NOT && node.NOT.type === "banned_by"
    && node.NOT.params?.by === "self" && node.NOT.params.scope === "series";
}

function containsNoRepeat(node: PickBanCondition): boolean {
  return isNoRepeat(node) || ("AND" in node && node.AND.some(containsNoRepeat));
}

export function hasNoRepeatBans(ruleset: PickBanRuleset): boolean {
  let found = false;
  for (const lane of ruleset.phases) {
    for (const step of lane.steps) {
      if (step.action !== "ban") continue;
      if (!containsNoRepeat(step.eligible)) return false;
      found = true;
    }
  }
  return found;
}

function withoutNoRepeat(node: PickBanCondition): PickBanCondition {
  if (!("AND" in node)) return isNoRepeat(node) ? {} : node;
  const remaining = node.AND.flatMap((child) =>
    isNoRepeat(child) ? [] : [containsNoRepeat(child) ? withoutNoRepeat(child) : child]);
  return remaining.length < 2 ? remaining[0] ?? {} : { AND: remaining };
}

export function setNoRepeatBans(ruleset: PickBanRuleset, on: boolean): PickBanRuleset {
  return {
    ...ruleset,
    phases: ruleset.phases.map((lane) => ({
      ...lane,
      steps: lane.steps.map((step) => {
        if (step.action !== "ban" || containsNoRepeat(step.eligible) === on) return step;
        const original = step.eligible;
        let eligible: PickBanCondition;
        if (!on) eligible = withoutNoRepeat(original);
        else if (!Object.keys(original).length) eligible = noRepeat;
        else if ("AND" in original && original.AND.length > 1) eligible = { AND: [...original.AND, noRepeat] };
        else eligible = { AND: [original, noRepeat] };
        return { ...step, eligible };
      }),
    })),
  };
}

/**
 * A ruleset parsed out of pasted JSON, or null when the text is not one.
 *
 * A shape check, not a validator: the server is the authority on whether a
 * ruleset is playable (`validateRuleset`), and re-implementing §2's grammar
 * here would be a second opinion that can only drift. What this rejects is
 * text that would crash the editor before the server ever sees it.
 */
export function parseRulesetJson(text: string): PickBanRuleset | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data == null || typeof data !== "object") return null;
  const candidate = data as Partial<PickBanRuleset>;
  if (candidate.version !== 2 || !Array.isArray(candidate.phases)) return null;
  const phases: PickBanRulesetPhase[] = [];
  for (const phase of candidate.phases) {
    if (!phase || typeof phase.id !== "string" || !Array.isArray(phase.steps)
        || (phase.name != null && typeof phase.name !== "string")
        || (phase.playable !== undefined && (!Array.isArray(phase.playable) || !phase.playable.every(Number.isInteger)))
        || !validTree(phase.when ?? {}) || !validTree(phase.pool_filter ?? {})) return null;
    const steps: PickBanRulesetStep[] = [];
    for (const step of phase.steps) {
      if (!step || typeof step.id !== "string" || typeof step.actors !== "string"
          || !["ban", "pick", "protect", "side_pick", "assign", "decider"].includes(step.action)
          || !validTree(step.eligible ?? {})
          || (step.constraints != null && (!Array.isArray(step.constraints)
            || !step.constraints.every((rule) => rule && typeof rule.type === "string" && typeof (rule.params ?? {}) === "object")))
          || (step.dispute != null && typeof step.dispute !== "object")) return null;
      steps.push({
        ...baseStep(step.id), ...step, lifetime: step.lifetime ?? null,
        eligible: step.eligible ?? {}, constraints: (step.constraints ?? []).map((rule) => ({ ...rule, params: rule.params ?? {} })),
        dispute: { enabled: step.dispute?.enabled ?? false, max: step.dispute?.max ?? 0 },
      });
    }
    phases.push({ ...phase, name: phase.name ?? null, when: phase.when ?? {}, pool_filter: phase.pool_filter ?? {}, generator: phase.generator ?? null, steps });
  }
  return {
    ...candidate, version: 2,
    timer_seconds: candidate.timer_seconds ?? null,
    on_timeout: candidate.on_timeout ?? "random_fill",
    phases,
  };
}

function validTree(value: PickBanCondition): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if ("AND" in value) return Array.isArray(value.AND) && value.AND.every(validTree);
  if ("OR" in value) return Array.isArray(value.OR) && value.OR.every(validTree);
  if ("NOT" in value) return validTree(value.NOT);
  return Object.keys(value).length === 0 || ("type" in value && typeof value.type === "string" &&
    (value.params === undefined || (value.params !== null && typeof value.params === "object" && !Array.isArray(value.params))));
}

// ── a scrim's custom pool ────────────────────────────────────────────────────

/** Maps or heroes of a scrim, as its create dialog holds them. */
export interface PickBanDraft {
  kind: PickBanKind;
  ruleset: PickBanRuleset;
  itemIds: number[];
}

export function emptyPickBanDraft(kind: PickBanKind): PickBanDraft {
  return { kind, ruleset: emptyRuleset(kind), itemIds: [] };
}

/** The room's own stage does not exist yet, so the scope is the server's to set. */
export function pickBanDraftToInput(
  draft: PickBanDraft
): Omit<PickBanConfigUpsertInput, "stage_id" | "round" | "third_place"> {
  return {
    kind: draft.kind,
    mode: "pool",
    first_ban_rotation: "fixed",
    ruleset: draft.ruleset,
    item_ids: draft.itemIds,
    slots: [],
  };
}

/** A rejection the dialog can make itself: `key` resolves under `pickBan.admin.validation.*`. */
export type PickBanValidationIssue =
  | { key: "noPhases"; values?: undefined }
  | { key: "phaseWithoutSteps"; values: { phase: string } };

export function validatePickBanDraft({ ruleset }: PickBanDraft): PickBanValidationIssue[] {
  if (ruleset.phases.length === 0) return [{ key: "noPhases" }];
  return (
    ruleset.phases
      // A generator phase has no steps by construction: the server expands it.
      .filter((phase) => phase.generator == null && phase.steps.length === 0)
      .map((phase) => ({ key: "phaseWithoutSteps", values: { phase: phase.name ?? phase.id } }))
  );
}

// ── scope ────────────────────────────────────────────────────────────────────

/**
 * A `<Select>` value for the scope row. Radix rejects an empty string, and
 * "tournament-wide" is not a stage id, so the two cases share one encoding.
 */
export const TOURNAMENT_SCOPE = "tournament";
/** A `<Select>` value for "every round of this stage". */
export const ALL_ROUNDS_SCOPE = "all";

export function encodeScope(stageId: number | null): string {
  return stageId == null ? TOURNAMENT_SCOPE : `stage:${stageId}`;
}

export function decodeScope(value: string): number | null {
  if (!value.startsWith("stage:")) return null;
  const id = Number(value.slice("stage:".length));
  return Number.isFinite(id) ? id : null;
}

/** The encounter fields the round list and the series length read. */
export interface PickBanScopeEncounter {
  stage_id?: number | null;
  stage_item_id?: number | null;
  round: number;
  best_of: number;
  is_third_place?: boolean;
}

/**
 * The rounds an organizer can scope a config to, ascending; empty until the
 * bracket is generated.
 *
 * Deliberately does not guess before that: elimination round numbering isn't
 * simple enough for a local fallback to get right (double elimination's
 * lower bracket uses negative round numbers, and single elimination's round
 * count depends on team count, not a stage's independently-set
 * `max_rounds`), and a wrong guess would let an organizer scope a config to
 * a round the eventual bracket never has. The server predicts the real
 * numbers before generation instead (`adminService.getStagePlannedRounds`),
 * running the actual bracket generator against the stage's planned team inputs.
 */
export function stageRoundOptions(
  stageId: number,
  encounters: PickBanScopeEncounter[] | undefined
): number[] {
  return [
    ...new Set(
      (encounters ?? [])
        .filter((encounter) => encounter.stage_id === stageId)
        .map((encounter) => encounter.round)
    ),
  ].sort((left, right) => left - right);
}

/**
 * The round a stage's third-place match plays in, or null when the stage has none.
 * A generated bronze names its round; before that the switched-on match shares
 * the title round, the stage's last positive round.
 */
export function stageThirdPlaceRound(
  stage: Stage | null | undefined,
  rounds: number[],
  encounters: PickBanScopeEncounter[] | undefined
): number | null {
  if (stage == null) return null;
  const generated = (encounters ?? []).find(
    (encounter) => encounter.stage_id === stage.id && encounter.is_third_place
  );
  if (generated != null) return generated.round;
  const upper = rounds.filter((round) => round > 0);
  return stage.third_place_match && upper.length > 0 ? Math.max(...upper) : null;
}

/**
 * How many maps a round's longest series can go to, as the bracket defines it.
 *
 * A round with no generated encounter yet goes through `projectStage`, the same
 * projection the bracket preview and the best-of editor read. Resolving it here
 * instead cost a Bo5 grand final three map groups rather than five: `final`
 * only outranks `default` when the caller says the round IS the final, and a
 * local `round === max_rounds` guess cannot say that — double elimination's
 * grand final is `upperRounds + 1` (derived from the team count), while
 * `max_rounds` is an independent planning field a new stage defaults to 5.
 * `plannedRounds` (the stage's rounds as the server predicts them) gives the
 * projection its depth: a single elimination fed by an earlier stage has no
 * seated teams yet, and without it `max_rounds` stood in, so the final was
 * read as an ordinary round and lost its `final` length.
 */
export function roundBestOf(
  stage: Stage,
  round: number,
  encounters: PickBanScopeEncounter[] | undefined,
  { thirdPlace = false, plannedRounds }: { thirdPlace?: boolean; plannedRounds?: readonly number[] } = {}
): number {
  // The third-place match shares the final's round but is its own scope.
  const generated = (encounters ?? [])
    .filter(
      (encounter) =>
        encounter.stage_id === stage.id &&
        encounter.round === round &&
        (encounter.is_third_place ?? false) === thirdPlace
    )
    .map((encounter) => encounter.best_of)
    .filter((bestOf) => bestOf > 0);
  if (generated.length > 0) return Math.max(...generated);

  // The third-place match plays its round's own length, never the championship override.
  if (thirdPlace) return resolveBestOf(stage.best_of, round);
  const projected = projectStage({
    stage,
    stageType: stage.stage_type,
    maxRounds: stage.max_rounds,
    bestOf: stage.best_of,
    plannedRounds,
  }).rounds.find((candidate) => candidate.round === round);
  const usual = projected?.bestOf ?? resolveBestOf(stage.best_of, round, { isFinal: round === stage.max_rounds });
  // A Swiss match that can put a team through or out has a length of its own, from the round one can happen in.
  const { swiss_qualify: qualify, swiss_eliminate: eliminate } = stage.best_of;
  const decidesFrom = (count: number | null | undefined) => count != null && round >= count;
  return Math.max(
    usual,
    decidesFrom(stage.swiss_qualify_wins) ? (qualify ?? 0) : 0,
    decidesFrom(stage.swiss_eliminate_losses) ? (eliminate ?? 0) : 0
  );
}

// ── catalogue search ─────────────────────────────────────────────────────────

/** Diacritic- and curly-quote-insensitive, case-folded form of a catalogue name. */
function normalizeItemName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\u2019/g, "'")
    .toLowerCase();
}

/**
 * Does `query` name `name`? Used by the map and hero pickers, where an
 * organizer types what a paper regulation or cast calls a map/hero rather
 * than the catalogue's exact spelling. A plain substring test alone misses
 * two common mismatches; an empty query matches everything.
 */
export function matchesItemName(name: string, query: string): boolean {
  const needle = normalizeItemName(query).trim();
  if (needle === "") return true;
  const haystack = normalizeItemName(name);
  // "Shambali" for "Shambali Monastery": the query drops a trailing word.
  if (haystack.includes(needle)) return true;
  // "Peninsular" for "Antarctic Peninsula": the query adds letters to a word
  // the catalogue carries, which no substring test reaches from either side.
  // Accept a query one of the name's words is a prefix of, from three
  // characters up so a short word cannot drag in unrelated entries.
  return haystack.split(/\s+/).some((word) => word.length >= 3 && needle.startsWith(word));
}
