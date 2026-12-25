/**
 * The ready-made formats of a pre-game phase, as a two-way view of the engine's rules.
 *
 * An organizer picks a format and a few settings; the server stores a `PickBanRuleset`. `mapCore`/`heroCore` write
 * the ruleset a format means, `readMapRules`/`readHeroRules` recognise it back. Nothing about the format is stored:
 * a ruleset is only ever called a format when writing that format again gives the same rules, and anything else reads
 * as `own` with its document untouched, so no saved rule can be lost by opening it.
 */
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import type {
  MapVetoMode,
  PickBanCondition,
  PickBanConfig,
  PickBanFirstBanRotation,
  PickBanKind,
  PickBanPreset,
  PickBanRuleset,
  PickBanRulesetPhase,
  PickBanRulesetStep
} from "@/types/tournament.types";

export type MapFormat = "rounds" | "loser" | "list" | "own" | "none";
export type HeroFormat = "turns" | "blind" | "anti" | "protect" | "own" | "none";

/** What a config row says besides its scope and its pool. */
export interface RulesCore {
  mode: MapVetoMode;
  rotation: PickBanFirstBanRotation;
  ruleset: PickBanRuleset;
}

export interface MapRules {
  format: MapFormat;
  /** Who bans first from map 2 on. */
  opener: PickBanFirstBanRotation;
  /** Seconds per turn; null = no limit. */
  timer: number | null;
  /** `rounds`: a banned map is not offered again in the series. */
  noReturn: boolean;
  /** `loser`: map 1 is picked outright, picked after a ban each, or whatever survives the bans. */
  start: "pick" | "bans" | "veto";
  /** `loser`: never a mode the series already played. */
  newMode: boolean;
  /** The shared pool of every format but `rounds`. */
  items: number[];
  /** `own` only: the rules as stored; `opener` and `timer` above are their rotation and clock. */
  own: RulesCore | null;
}

/** Map 1 played with named heroes instead of bans. */
export interface FirstMap {
  heroes: number[];
  /** Only in series of at least this many maps; null = in all of them. */
  from: number | null;
}

export interface HeroRules {
  format: HeroFormat;
  opener: PickBanFirstBanRotation;
  timer: number | null;
  /** Bans per team on each map; `anti`: bans per team from map 2 on, one per opponent player. */
  bans: number;
  /** One hero per role: within a team's bans, or, with a single ban each, between the two teams. */
  roleLimit: boolean;
  /** A team may not repeat its own ban in the series. */
  noRepeat: boolean;
  /** `anti`: a hero banned on the previous map may not be banned again. */
  freshBans: boolean;
  /** Every format but `own`; null = map 1 has bans like the rest. */
  firstMap: FirstMap | null;
  /** The heroes that can be banned; null = every hero of the game. */
  items: number[] | null;
  own: RulesCore | null;
  /** `own` in the `slots` mode: a pool per map. No page makes such rules any more; saved ones pass through whole. */
  slots?: PickBanConfig["slots"];
}

/** Bans past this do not fit one hero per role. */
export const MAX_ROLE_LIMITED_BANS = 3;

const NOT_BANNED_IN_SERIES: PickBanCondition = {
  NOT: { type: "banned_by", params: { by: "any", scope: "series" } }
};
const NOT_BANNED_LAST_MAP: PickBanCondition = {
  NOT: { type: "banned_by", params: { by: "any", scope: "previous_round" } }
};
const NOT_MY_REPEAT: PickBanCondition = {
  NOT: { type: "banned_by", params: { by: "self", scope: "series" } }
};
const NOT_THEIR_ROLE: PickBanCondition = {
  NOT: { type: "group_banned_by", params: { by: "any", scope: "round" } }
};
const NEW_MODE: PickBanCondition = {
  NOT: { type: "group_picked_by", params: { by: "any", scope: "series" } }
};
const FIRST_MAP: PickBanCondition = { type: "map_index", params: { op: "==", value: 1 } };
const LATER_MAPS: PickBanCondition = { type: "map_index", params: { op: ">=", value: 2 } };

function step(id: string, values: Partial<PickBanRulesetStep>): PickBanRulesetStep {
  return {
    id,
    action: "ban",
    actors: "first",
    count: 1,
    min: null,
    blind: false,
    target: null,
    lifetime: null,
    timer_seconds: null,
    on_timeout: null,
    dispute: { enabled: false, max: 0 },
    eligible: {},
    constraints: [],
    ...values
  };
}

function phase(id: string, values: Partial<PickBanRulesetPhase>): PickBanRulesetPhase {
  return { id, name: null, when: {}, pool_filter: {}, generator: null, steps: [], ...values };
}

function core(
  mode: MapVetoMode,
  rotation: PickBanFirstBanRotation,
  timer: number | null,
  phases: PickBanRulesetPhase[]
): RulesCore {
  return {
    mode,
    rotation,
    ruleset: { version: 2, timer_seconds: timer, on_timeout: "random_fill", phases }
  };
}

/** "No pick-ban here, on purpose": no phase and no pool, which also stops the rules of the level above. */
const CLOSED: RulesCore = core("pool", "fixed", null, []);

function ownCore({ own, opener, timer }: Pick<MapRules, "own" | "opener" | "timer">): RulesCore {
  if (own == null) return CLOSED;
  return { ...own, rotation: opener, ruleset: { ...own.ruleset, timer_seconds: timer } };
}

export function mapCore(rules: MapRules): RulesCore {
  switch (rules.format) {
    case "none":
      return CLOSED;
    case "own":
      return ownCore(rules);
    case "rounds":
      return core("slots", rules.opener, rules.timer, [
        phase("main", {
          generator: "slot_veto",
          pool_filter: rules.noReturn ? NOT_BANNED_IN_SERIES : {}
        })
      ]);
    case "list":
      return core("pool", "fixed", rules.timer, [phase("main", { generator: "bracket" })]);
    case "loser": {
      const pick = step("pick_first", { action: "pick" });
      const bans = [step("ban_a", {}), step("ban_b", { actors: "second" })];
      return core("progressive", "fixed", rules.timer, [
        phase("first_map", {
          when: FIRST_MAP,
          ...(rules.start === "veto"
            ? { generator: "slot_veto" as const }
            : { steps: rules.start === "bans" ? [...bans, pick] : [pick] })
        }),
        phase("next_maps", {
          pool_filter: rules.newMode ? NEW_MODE : {},
          steps: [step("pick_loser", { action: "pick", actors: "loser_prev" })]
        })
      ]);
    }
  }
}

function allOf(conditions: PickBanCondition[]): PickBanCondition {
  if (conditions.length === 0) return {};
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

const oneOfEachRole = (scope: "round" | "step") => [
  { type: "max_per_group", params: { max: 1, scope, group: null } }
];

export function heroCore(rules: HeroRules): RulesCore {
  const banned = banCore(rules);
  if (rules.firstMap == null || rules.format === "own" || rules.format === "none") return banned;
  const { heroes, from } = rules.firstMap;
  return withPhases(banned, [
    phase("first_map", {
      when:
        from == null
          ? FIRST_MAP
          : { AND: [FIRST_MAP, { type: "best_of", params: { op: ">=", value: from } }] },
      playable: heroes
    }),
    // The first order that fits a map is played, so a format's own for map 1 would never be.
    ...banned.ruleset.phases.filter((one) => from != null || !isFirstMapOnly(one.when))
  ]);
}

function banCore(rules: HeroRules): RulesCore {
  const { bans, roleLimit, noRepeat, timer } = rules;
  switch (rules.format) {
    case "none":
      return CLOSED;
    case "own":
      return ownCore(rules);
    case "turns":
    case "protect": {
      const eligible = allOf([
        ...(noRepeat ? [NOT_MY_REPEAT] : []),
        ...(roleLimit && bans === 1 ? [NOT_THEIR_ROLE] : [])
      ]);
      const constraints = roleLimit && bans > 1 ? oneOfEachRole("round") : [];
      const banSteps = Array.from({ length: bans * 2 }, (_, index) => {
        // Turn about, except after protects, where the second team gets two bans in a row: A B, B A, A B.
        const swapped = rules.format === "protect" && Math.floor(index / 2) % 2 === 1;
        const first = (index % 2 === 0) !== swapped;
        return step(`ban${index + 1}`, {
          actors: first ? "first" : "second",
          lifetime: 1,
          eligible,
          constraints
        });
      });
      const protects = [
        step("protect1", { action: "protect" }),
        step("protect2", { action: "protect", actors: "second" })
      ];
      return core("pool", rules.opener, timer, [
        phase("main", { steps: rules.format === "protect" ? [...protects, ...banSteps] : banSteps })
      ]);
    }
    case "blind":
      return core("pool", "fixed", timer, [
        phase("main", {
          steps: [
            step(`blind${bans}`, {
              actors: "both",
              count: bans,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 },
              eligible: noRepeat ? NOT_MY_REPEAT : {},
              constraints: roleLimit ? oneOfEachRole("step") : []
            })
          ]
        })
      ]);
    case "anti":
      return core("pool", "fixed", timer, [
        phase("map1", {
          when: FIRST_MAP,
          steps: [
            step("blind2", {
              actors: "both",
              count: 2,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 }
            })
          ]
        }),
        phase("map2plus", {
          when: LATER_MAPS,
          pool_filter: rules.freshBans ? NOT_BANNED_LAST_MAP : {},
          steps: [
            step("perplayer", {
              actors: "both",
              count: bans,
              blind: true,
              target: "opponent_player",
              lifetime: 2,
              dispute: { enabled: true, max: 1 },
              eligible: { type: "target_role_match", params: {} },
              constraints: [{ type: "one_per_target", params: {} }]
            })
          ]
        })
      ]);
  }
}

// ── the same rules, however they were written ───────────────────────────────

function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    inner != null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0
          )
        )
      : inner
  );
}

/** A condition without the shapes that change nothing: nested and single-child ANDs, order of an AND's parts. */
function plainCondition(condition: PickBanCondition): PickBanCondition {
  if ("AND" in condition) {
    const parts = condition.AND.map(plainCondition)
      .flatMap((part) => ("AND" in part ? part.AND : [part]))
      .filter((part) => Object.keys(part).length > 0);
    if (parts.length <= 1) return parts[0] ?? {};
    return { AND: parts.sort((left, right) => (sortedJson(left) < sortedJson(right) ? -1 : 1)) };
  }
  if ("OR" in condition) return { OR: condition.OR.map(plainCondition) };
  if ("NOT" in condition) return { NOT: plainCondition(condition.NOT) };
  return condition;
}

const isFirstMapOnly = (when: PickBanCondition) => sortedJson(when) === sortedJson(FIRST_MAP);
/** After a map-1 phase, "map 2 and later" and "every map" select the same maps. */
const isEveryLaterMap = (when: PickBanCondition) =>
  "type" in when &&
  when.type === "map_index" &&
  [">=:2", ">:1", "!=:1"].includes(`${String(when.params.op)}:${String(when.params.value)}`);

/** Whether who opens a later map changes anything: a flat map veto is settled before it, a blind turn has no order. */
function rotationMatters({ mode, ruleset }: RulesCore, kind: PickBanKind): boolean {
  if (kind === "map" && mode === "pool") return false;
  return ruleset.phases.some(
    (one) =>
      !isFirstMapOnly(one.when) &&
      (one.generator != null ||
        one.steps.some((move) => move.actors === "first" || move.actors === "second"))
  );
}

/** One string per meaning: equal for two rulesets a match would play the same way. Ids and names mean nothing. */
export function rulesSignature(rules: RulesCore, kind: PickBanKind): string {
  const { mode, rotation, ruleset } = rules;
  const opensOnMapOne = ruleset.phases[0] != null && isFirstMapOnly(ruleset.phases[0].when);
  return sortedJson({
    // A row without phases has no mode to speak of.
    mode: ruleset.phases.length === 0 ? null : mode,
    rotation: rotationMatters(rules, kind) ? rotation : null,
    timer: ruleset.phases.length === 0 ? null : ruleset.timer_seconds,
    on_timeout: ruleset.on_timeout,
    phases: ruleset.phases.map((one, index) => ({
      when: index > 0 && opensOnMapOne && isEveryLaterMap(one.when) ? {} : plainCondition(one.when),
      pool_filter: plainCondition(one.pool_filter),
      generator: one.generator,
      playable: one.playable?.toSorted((left, right) => left - right) ?? null,
      steps: one.steps.map((move) => ({
        action: move.action,
        actors: move.actors,
        count: move.count,
        min: move.min === move.count ? null : move.min,
        blind: move.blind,
        target: move.target,
        // Only a ban expires; the engine ignores a lifetime on anything else, and a flat veto has no later map.
        lifetime:
          move.action === "ban" && !(kind === "map" && mode === "pool") ? move.lifetime : null,
        timer_seconds: move.timer_seconds,
        on_timeout: move.on_timeout,
        dispute: move.dispute.enabled ? move.dispute.max : 0,
        eligible: plainCondition(move.eligible),
        constraints: move.constraints,
        member: move.member ?? null,
        captains_only: move.captains_only ?? false
      }))
    }))
  });
}

// ── reading ─────────────────────────────────────────────────────────────────

/** The row as the readers need it: a saved config or a catalog preset. */
export type StoredRules = Pick<
  PickBanConfig,
  "mode" | "first_ban_rotation" | "ruleset" | "item_ids"
> &
  Partial<Pick<PickBanConfig, "slots">>;

export const isClosed = (config: Pick<PickBanConfig, "ruleset">): boolean =>
  config.ruleset.phases.length === 0;

const coreOf = (config: StoredRules): RulesCore => ({
  mode: config.mode,
  rotation: config.first_ban_rotation,
  ruleset: {
    ...config.ruleset,
    phases: config.ruleset.phases.map((one) => ({
      ...one,
      // Older rules put a term on a protect too: the engine never read it, and now refuses to save it.
      steps: one.steps.map((move) => (move.action === "ban" ? move : { ...move, lifetime: null }))
    }))
  }
});

const DEFAULT_OPENER: PickBanFirstBanRotation = "result_loser_first";

const BLANK_MAP: MapRules = {
  format: "none",
  opener: DEFAULT_OPENER,
  timer: 60,
  noReturn: false,
  start: "pick",
  newMode: false,
  items: [],
  own: null
};

const BLANK_HERO: HeroRules = {
  format: "none",
  opener: DEFAULT_OPENER,
  timer: 60,
  bans: 1,
  roleLimit: false,
  noRepeat: false,
  freshBans: false,
  firstMap: null,
  items: null,
  own: null
};

/**
 * A pool narrowed by mode in every phase says the same as a pool of only those modes' maps. Older loser-picks rules
 * were written that way; folding the filter into the items lets them read as the format they are.
 */
function foldModeFilter(
  config: StoredRules,
  groupOf: (itemId: number) => string | null
): StoredRules {
  const split = config.ruleset.phases.map((one) => {
    const parts = "AND" in one.pool_filter ? one.pool_filter.AND : [one.pool_filter];
    const filter = parts.find((part) => "type" in part && part.type === "item_group");
    const groups = filter != null && "type" in filter ? filter.params.groups : null;
    return {
      modes: Array.isArray(groups)
        ? groups
            .map((group) => String(group).toLowerCase())
            .sort((left, right) => left.localeCompare(right))
        : null,
      rest: allOf(parts.filter((part) => part !== filter))
    };
  });
  const modes = split[0]?.modes;
  if (modes == null || split.some((one) => one.modes?.join() !== modes.join())) return config;
  // A map whose mode the catalog does not name (yet) would silently leave the pool.
  if (config.item_ids.some((id) => groupOf(id) == null)) return config;
  return {
    ...config,
    item_ids: config.item_ids.filter((id) => modes.includes(groupOf(id)?.toLowerCase() ?? "")),
    ruleset: {
      ...config.ruleset,
      phases: config.ruleset.phases.map((one, index) => ({
        ...one,
        pool_filter: split[index].rest
      }))
    }
  };
}

const isEmptyCondition = (condition: PickBanCondition) => Object.keys(condition).length === 0;

export function readMapRules(
  config: StoredRules,
  groupOf: (itemId: number) => string | null = () => null
): MapRules {
  if (isClosed(config)) return { ...BLANK_MAP };
  const folded = config.mode === "progressive" ? foldModeFilter(config, groupOf) : config;
  const [first, second] = folded.ruleset.phases;
  const guess: MapRules = {
    ...BLANK_MAP,
    timer: folded.ruleset.timer_seconds,
    items: folded.mode === "slots" ? [] : [...folded.item_ids],
    ...(folded.mode === "slots"
      ? {
          format: "rounds",
          opener: config.first_ban_rotation,
          noReturn: !isEmptyCondition(first.pool_filter)
        }
      : folded.mode === "progressive"
        ? {
            format: "loser",
            start: first.generator != null ? "veto" : first.steps.length > 1 ? "bans" : "pick",
            newMode: second != null && !isEmptyCondition(second.pool_filter)
          }
        : { format: "list" })
  };
  if (rulesSignature(mapCore(guess), "map") === rulesSignature(coreOf(folded), "map")) return guess;
  return {
    ...guess,
    format: "own",
    opener: config.first_ban_rotation,
    items: config.mode === "slots" ? [] : [...config.item_ids],
    own: coreOf(config)
  };
}

/** The order `heroCore` puts before the format's own. A guess like the rest: the rules are written back and compared. */
function readFirstMap({ when, steps, playable }: PickBanRulesetPhase): FirstMap | null {
  if (playable == null || steps.length > 0) return null;
  const length = ("AND" in when ? when.AND : []).find(
    (part) => "type" in part && part.type === "best_of"
  );
  const from = length != null && "type" in length ? Number(length.params.value) : null;
  return { heroes: [...playable], from };
}

export function readHeroRules(config: StoredRules, allHeroes: readonly number[] = []): HeroRules {
  if (isClosed(config)) return { ...BLANK_HERO };
  const firstMap = readFirstMap(config.ruleset.phases[0]);
  const phases = config.ruleset.phases.slice(firstMap == null ? 0 : 1);
  const steps = phases.flatMap((one) => one.steps);
  const bans = steps.filter((move) => move.action === "ban");
  const targeted = steps.find((move) => move.target != null);
  const pool = new Set(config.item_ids);
  const guess: HeroRules = {
    ...BLANK_HERO,
    format:
      targeted != null
        ? "anti"
        : steps.some((move) => move.action === "protect")
          ? "protect"
          : bans[0]?.blind
            ? "blind"
            : "turns",
    timer: config.ruleset.timer_seconds,
    bans:
      targeted?.count ?? (bans[0]?.blind ? bans[0].count : Math.max(1, Math.ceil(bans.length / 2))),
    roleLimit: bans.some(
      (move) =>
        move.constraints.some((constraint) => constraint.type === "max_per_group") ||
        sortedJson(move.eligible).includes("group_banned_by")
    ),
    noRepeat: bans.some((move) => sortedJson(move.eligible).includes('"by":"self"')),
    freshBans: !isEmptyCondition(phases.at(-1)?.pool_filter ?? {}),
    firstMap,
    items: allHeroes.every((id) => pool.has(id)) ? null : [...config.item_ids]
  };
  if (rotationMatters(coreOf(config), CHARACTER_PICK_BAN_KIND))
    guess.opener = config.first_ban_rotation;
  if (
    rulesSignature(heroCore(guess), CHARACTER_PICK_BAN_KIND) ===
    rulesSignature(coreOf(config), CHARACTER_PICK_BAN_KIND)
  )
    return guess;
  return {
    ...guess,
    format: "own",
    opener: config.first_ban_rotation,
    // The map its first order limits need not be the first.
    firstMap: null,
    own: coreOf(config),
    ...(config.mode === "slots" && { slots: config.slots })
  };
}

// ── cards ───────────────────────────────────────────────────────────────────

/** One choosable format; `preset` is a game's own ready rules that no format describes. */
export interface FormatCard<Format> {
  format: Format;
  preset: PickBanPreset | null;
}

const presetRules = (preset: PickBanPreset): StoredRules => ({
  mode: preset.modes[0],
  first_ban_rotation: preset.first_ban_rotation ?? DEFAULT_OPENER,
  ruleset: preset.ruleset,
  item_ids: []
});

const playable = (presets: readonly PickBanPreset[], kind: PickBanKind) =>
  presets.filter((preset) => preset.kind === kind && !preset.mix_only);

/**
 * The cards of one game: a format is offered when one of the game's presets is that format, a preset that is none of
 * them is a card of its own, and "own order" and "none" always close the list.
 */
export function mapFormatCards(presets: readonly PickBanPreset[]): FormatCard<MapFormat>[] {
  return cards(
    playable(presets, "map"),
    ["rounds", "loser", "list"],
    (preset) => readMapRules(presetRules(preset)).format
  );
}

export function heroFormatCards(presets: readonly PickBanPreset[]): FormatCard<HeroFormat>[] {
  return cards(
    playable(presets, CHARACTER_PICK_BAN_KIND),
    ["turns", "blind", "anti", "protect"],
    (preset) => readHeroRules(presetRules(preset)).format
  );
}

function cards<Format extends string>(
  presets: PickBanPreset[],
  order: Format[],
  formatOf: (preset: PickBanPreset) => Format | "own" | "none"
): FormatCard<Format | "own" | "none">[] {
  const formats = presets.map(formatOf);
  return [
    ...order
      .filter((format) => formats.includes(format))
      .map((format) => ({ format, preset: null })),
    ...presets
      .filter((_, index) => formats[index] === "own")
      .map((preset) => ({ format: "own" as const, preset })),
    { format: "own", preset: null },
    { format: "none", preset: null }
  ];
}

/**
 * The card a scope's rules light up. Rules no format describes light their preset's card whatever their clock and
 * rotation, which are settings beside it, and otherwise "own order".
 */
export function chosenCard<Format extends string>(
  cardsOfGame: readonly FormatCard<Format>[],
  rules: { format: Format; own: RulesCore | null },
  kind: PickBanKind
): FormatCard<Format> | undefined {
  const same = cardsOfGame.filter((card) => card.format === rules.format);
  const { own } = rules;
  if (rules.format !== "own" || own == null) return same[0];
  const signature = rulesSignature(own, kind);
  return (
    same.find(
      ({ preset }) =>
        preset != null &&
        rulesSignature(
          {
            ...own,
            ruleset: { ...preset.ruleset, timer_seconds: own.ruleset.timer_seconds }
          },
          kind
        ) === signature
    ) ?? same.find(({ preset }) => preset == null)
  );
}

/** The settings a card opens with: those of the game's own preset of that format, else plain ones. */
export function startMapRules(
  card: FormatCard<MapFormat>,
  presets: readonly PickBanPreset[],
  items: number[]
): MapRules {
  const preset =
    card.preset ??
    playable(presets, "map").find((one) => readMapRules(presetRules(one)).format === card.format);
  const read = preset == null ? BLANK_MAP : readMapRules(presetRules(preset));
  return { ...read, format: card.format, items };
}

export function startHeroRules(
  card: FormatCard<HeroFormat>,
  presets: readonly PickBanPreset[],
  teamSize: number
): HeroRules {
  const preset =
    card.preset ??
    playable(presets, CHARACTER_PICK_BAN_KIND).find(
      (one) => readHeroRules(presetRules(one)).format === card.format
    );
  const read = preset == null ? BLANK_HERO : readHeroRules(presetRules(preset));
  if (card.format !== "anti") return { ...read, format: card.format };
  return { ...read, format: "anti", bans: teamSize, freshBans: true };
}

/** The server's veto order for a series, by turns (`compile.build_sequence_for_best_of`). */
function bracketMoves(bestOf: number, poolSize: number): PickBanRulesetStep[] {
  const played = Math.min(bestOf, poolSize);
  const bans = bestOf <= 1 ? poolSize - 1 : Math.max(0, Math.min(2, poolSize - played));
  const picks = bestOf <= 1 ? 0 : played % 2 ? played - 1 : played;
  const turn = (index: number) => (index % 2 === 0 ? ("first" as const) : ("second" as const));
  return [
    ...Array.from({ length: bans }, (_, index) =>
      step(`bo${bestOf}_ban${index + 1}`, { actors: turn(index) })
    ),
    ...Array.from({ length: picks }, (_, index) =>
      step(`bo${bestOf}_pick${index + 1}`, { action: "pick", actors: turn(index) })
    ),
    ...(played % 2 ? [step(`bo${bestOf}_last`, { action: "decider", actors: "system" })] : [])
  ];
}

const DEFAULT_CELL = 3;
/** Two bans besides the maps of the series: what a list veto is written for before its maps are chosen. */
const SPARE_IN_VETO = 2;

/**
 * `own` rules that start as the chosen format, move by move, so an own order is edited rather than typed from
 * nothing. `bestOfs` are the series lengths the scope plays: a list veto has a different order for each. `cell` is
 * the fewest maps the table offers for one map: with an order for more, the last of them would be banned too.
 */
export function ownFromMap(
  rules: MapRules,
  bestOfs: readonly number[],
  cell = DEFAULT_CELL
): MapRules {
  if (rules.format === "own") return rules;
  let own = mapCore(rules.format === "none" ? { ...rules, format: "rounds" } : rules);
  if (own.mode === "slots") {
    const [only] = own.ruleset.phases;
    own = withPhases(own, [
      {
        ...only,
        generator: null,
        steps: [
          ...Array.from({ length: cell - 1 }, (_, index) =>
            step(`ban${index + 1}`, { actors: index % 2 === 0 ? "first" : "second" })
          ),
          step("last", { action: "decider", actors: "system" })
        ]
      }
    ]);
  } else if (own.mode === "pool") {
    const lengths = [...new Set(bestOfs)].sort((left, right) => left - right);
    own = withPhases(
      own,
      (lengths.length > 0 ? lengths : [3]).map((bestOf) =>
        phase(`bo${bestOf}`, {
          when: lengths.length > 1 ? { type: "best_of", params: { op: "==", value: bestOf } } : {},
          steps: bracketMoves(
            bestOf,
            rules.items.length >= bestOf ? rules.items.length : bestOf + SPARE_IN_VETO
          )
        })
      )
    );
  }
  return { ...rules, format: "own", own };
}

export function ownFromHero(rules: HeroRules): HeroRules {
  if (rules.format === "own") return rules;
  return {
    ...rules,
    format: "own",
    own: {
      ...heroCore(rules.format === "none" ? { ...rules, format: "turns" } : rules),
      rotation: rules.opener
    }
  };
}

const withPhases = (own: RulesCore, phases: PickBanRulesetPhase[]): RulesCore => ({
  ...own,
  ruleset: { ...own.ruleset, phases }
});

/** Whether the rules take their maps from the per-round table rather than from one shared pool. */
export const playsByRound = (rules: MapRules): boolean => mapCore(rules).mode === "slots";
