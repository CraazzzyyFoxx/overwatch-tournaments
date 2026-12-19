/**
 * Series length as the bracket defines it.
 *
 * The bracket owns how many maps a match plays. The configuration lives in
 * `Stage.best_of`, the generator resolves it per encounter into
 * `Encounter.best_of`, and an admin may override a single encounter from the
 * edit dialog. Every surface that needs to talk about Bo N — the stage editor,
 * the veto config editor, the public map-pool page — reads it from here so the
 * three cannot drift.
 *
 * `resolveBestOf` mirrors the backend's `services/admin/best_of.py`. Keep them
 * in step: a divergence here is a UI that previews a series length the bracket
 * will not play.
 */
import { bracketRoundLabelEn, type BracketRoundShape } from "@/lib/bracket/round-name";
import type { StageBestOfConfig, StageType } from "@/types/tournament.types";

export const DEFAULT_BEST_OF = 3;

/** Series lengths the stage editor offers. Bo4/Bo6 are legal but unused. */
export const BEST_OF_OPTIONS = [1, 2, 3, 5, 7] as const;


/**
 * Resolve the series length for one round. Precedence matches the backend:
 * `final` (elimination stages, last round) -> `by_round[round]` -> `default`.
 *
 * `isFinal` is the caller's call because the server decides it from the max
 * round of the *generated* encounter set, which the client cannot see. Callers
 * previewing a stage approximate it with `max_rounds` and should present the
 * result as the configured value rather than a promise.
 */
export function resolveBestOf(
  config: StageBestOfConfig,
  round: number,
  { isFinal = false }: { isFinal?: boolean } = {}
): number {
  if (isFinal && config.final != null) return config.final;
  const byRound = config.by_round[String(round)];
  if (byRound != null) return byRound;
  return config.default;
}

/** True when a stage's matches do not all play the same series length. */
export function hasPerRoundBestOf(config: StageBestOfConfig): boolean {
  return (
    Object.keys(config.by_round).length > 0 ||
    config.final != null ||
    config.swiss_qualify != null ||
    config.swiss_eliminate != null
  );
}

/**
 * The longest series a stage's config can produce, over every round it sets.
 *
 * A pool that has to cover a whole stage must be sized to this, not to the
 * stage's `default`: the server plays the first `best_of` groups of a slot pool
 * and refuses to open the room when there are fewer (`pick_ban_session`
 * `REASON_SLOT_COUNT_MISMATCH`), so the final's Bo5 decides the count.
 */
export function maxBestOf(config: StageBestOfConfig): number {
  return Math.max(
    config.default,
    config.final ?? 0,
    config.swiss_qualify ?? 0,
    config.swiss_eliminate ?? 0,
    ...Object.values(config.by_round)
  );
}

/** A round the best-of editor can target, identified by its `by_round` key. */
interface BestOfRoundOption {
  /** Signed round number — negative is a lower-bracket round. */
  round: number;
  label: string;
}

/** A group of rounds in the editor; `label === null` renders as a flat list. */
export interface BestOfRoundSection {
  key: string;
  label: string | null;
  rounds: BestOfRoundOption[];
}

type RoundLabelFormatter = (round: number, shape: BracketRoundShape) => string;

export interface StageBestOfShape {
  stageType: StageType;
  /** `Stage.max_rounds`. A fallback used only when the team count is unknown. */
  maxRounds: number;
  /**
   * The team count that fixes this bracket's depth: total teams for single
   * elimination, upper-bracket teams for double elimination.
   * `0` when nothing is seeded and no count can be derived, which falls back
   * to `maxRounds`.
   */
  bracketTeamCount?: number;
  /** Teams seeded straight into the lower bracket. */
  lowerBracketTeamCount?: number;
  /**
   * The rounds the engine says this stage has, from
   * `GET /admin/stages/{id}/planned-rounds` — the generated encounters' rounds
   * once they exist, else the generator's own prediction (and a custom bracket
   * template once one is saved). Empty or absent while the query loads, which
   * falls back to the team-count formula.
   */
  plannedRounds?: readonly number[];
  /** Round keys already configured, so an override is never hidden. */
  configuredRounds?: number[];
  /** Translates round labels for a UI; pure callers keep the English default. */
  formatRound?: RoundLabelFormatter;
  /**
   * Double elimination only: also offer the grand final (and its reset) as rows. The best-of editor leaves them out
   * (`final` owns them); the round schedule needs them to be plannable before the bracket exists.
   */
  finals?: "grand_final" | "with_reset";
}

/**
 * The rounds the best-of editor offers, grouped by bracket.
 *
 * Double elimination numbers its rounds by sign — upper bracket 1..U, grand
 * final U+1, lower bracket -1..-L (`services/bracket/double_elimination.py`) —
 * so a single flat `Round 1..max_rounds` list can neither reach a lower-bracket
 * round nor say which bracket a positive round belongs to. Organizers who want
 * "Bo5 in the upper bracket only" reached for `default` instead, which lengthens
 * every match in both brackets.
 *
 * The grand final is NOT offered here: `final` already targets it (and takes
 * precedence over `by_round`), so giving it a second key would let the two
 * disagree with `final` silently winning.
 *
 * The engine's `plannedRounds` win whenever it has them: the team-count formula
 * below cannot express an uneven upper/lower split (4 upper + 8 lower plays 5
 * lower rounds, the formula says 4), nor a hand-edited bracket template. The
 * formula is the fallback while that query loads — exact for the power-of-two
 * sizes the generator builds cleanly and possibly over-counting a lower bracket
 * shortened by first-round byes. Over-counting is the safe direction: a key no
 * encounter carries is inert, while a missing row is a round the organizer
 * cannot configure at all. `maxRounds` is the last-resort fallback for a
 * bracket whose team count is still unknown — it is an independent admin
 * planning field, not the real round count.
 */
export function stageBestOfRoundSections({
  stageType,
  maxRounds,
  bracketTeamCount = 0,
  lowerBracketTeamCount = 0,
  configuredRounds = [],
  plannedRounds,
  formatRound = bracketRoundLabelEn,
  finals
}: StageBestOfShape): BestOfRoundSection[] {
  const flatRounds = Math.max(1, Math.floor(maxRounds) || 1);
  // `planned-rounds` is signed the same way the generator is, so the two halves
  // read independently: an empty half means "the engine does not know yet".
  const plannedUpper = (plannedRounds ?? []).filter((round) => round > 0);
  const plannedLower = (plannedRounds ?? []).filter((round) => round < 0);

  if (stageType !== "double_elimination") {
    // A single elimination's round count is `ceil(log2(teams))`
    // (`services/bracket/single_elimination.py`), NOT `max_rounds` — a 5-team
    // and a 32-team bracket carry different depths a shared planning default
    // cannot express. Swiss / round-robin play a flat `1..max_rounds` the
    // caller already knows.
    // A Swiss pairs one round at a time: its generated rounds are only the ones played so far.
    const swiss = stageType === "swiss" || stageType === "individual_swiss";
    const depth = swiss
      ? Math.max(flatRounds, ...plannedUpper)
      : plannedUpper.length > 0
        ? Math.max(...plannedUpper)
        : stageType === "single_elimination" && bracketTeamCount >= 2
          ? Math.ceil(Math.log2(bracketTeamCount))
          : flatRounds;
    const shape: BracketRoundShape = {
      rounds: countUp(depth),
      finalRounds: [],
      singleElimination: stageType === "single_elimination"
    };
    return withUnlistedRounds(
      [{ key: "rounds", label: null, rounds: labelRounds(shape.rounds, shape, formatRound) }],
      configuredRounds,
      shape,
      formatRound
    );
  }

  // The highest planned positive round is the grand final: the engine never
  // predicts the lazily-created reset. Known edge: once a reset HAS been played
  // it is in the list, which reads one upper round too many — an inert extra
  // row, never a missing one.
  // Without planned rounds, `maxRounds` counts the grand final and the
  // bracket's rounds do not.
  // With `finals: "with_reset"` a played reset is told apart by the team count: it sits two rounds past the upper
  // bracket, where the grand final sits one past it.
  const resetPlayed =
    finals === "with_reset" &&
    plannedUpper.length > 0 &&
    bracketTeamCount >= 2 &&
    Math.max(...plannedUpper) === Math.ceil(Math.log2(bracketTeamCount)) + 2;
  const upperRounds =
    plannedUpper.length > 0
      ? Math.max(1, Math.max(...plannedUpper) - (resetPlayed ? 2 : 1))
      : bracketTeamCount >= 2
        ? Math.ceil(Math.log2(bracketTeamCount))
        : Math.max(1, flatRounds - 1);

  // Each upper round after the first drops losers into a lower round and the
  // survivors play a reduction round; lower-bracket seeds add an opening round
  // plus the reduction that merges them with the upper bracket's first losers.
  // That formula cannot see an uneven split, so it only stands in until the
  // engine's own rounds arrive.
  const lowerRounds =
    plannedLower.length > 0
      ? -Math.min(...plannedLower)
      : Math.max(0, 2 * (upperRounds - 1) + (lowerBracketTeamCount > 0 ? 2 : 0));

  // The grand final is `upperRounds + 1` and its reset the round after
  // (`double_elimination.generate`). Neither is an editable row — `final` owns
  // the grand final — but both belong to the shape, so a `by_round` key on one
  // reads by name and the round below them reads "UB Final" rather than as bare
  // numbers. A stage with no reset simply never carries that round.
  const upper = countUp(upperRounds);
  const lower = countUp(lowerRounds).map((depth) => -depth);
  const grandFinal = upperRounds + 1;
  const shape: BracketRoundShape = {
    rounds: [...upper, ...lower, grandFinal, grandFinal + 1],
    finalRounds: [grandFinal, grandFinal + 1]
  };

  const sections: BestOfRoundSection[] = [
    { key: "upper", label: "Upper bracket", rounds: labelRounds(upper, shape, formatRound) }
  ];
  if (lowerRounds > 0) {
    sections.push({ key: "lower", label: "Lower bracket", rounds: labelRounds(lower, shape, formatRound) });
  }
  if (finals) {
    const rounds = finals === "with_reset" ? [grandFinal, grandFinal + 1] : [grandFinal];
    sections.push({ key: "final", label: "Grand final", rounds: labelRounds(rounds, shape, formatRound) });
  }
  return withUnlistedRounds(sections, configuredRounds, shape, formatRound);
}

function countUp(count: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => index + 1);
}

function labelRounds(
  rounds: number[],
  shape: BracketRoundShape,
  formatRound: RoundLabelFormatter
): BestOfRoundOption[] {
  return rounds.map((round) => ({ round, label: formatRound(round, shape) }));
}

/**
 * Append any configured round the sections above do not offer.
 *
 * The offered depth is derived, so a stage whose bracket is a different shape
 * than the derivation assumed (or one configured before this editor grouped its
 * rounds) can carry a `by_round` key with nowhere to render. Such a key still
 * changes matches, so it gets a row rather than becoming an invisible override.
 */
function withUnlistedRounds(
  sections: BestOfRoundSection[],
  configuredRounds: number[],
  shape: BracketRoundShape,
  formatRound: RoundLabelFormatter
): BestOfRoundSection[] {
  const offered = new Set(sections.flatMap((section) => section.rounds.map((row) => row.round)));
  const unlisted = [...new Set(configuredRounds)]
    .filter((round) => !offered.has(round))
    .sort((left, right) => right - left);
  if (unlisted.length === 0) return sections;
  return [
    ...sections,
    {
      key: "other",
      label: "Other configured rounds",
      rounds: labelRounds(unlisted, shape, formatRound)
    }
  ];
}
