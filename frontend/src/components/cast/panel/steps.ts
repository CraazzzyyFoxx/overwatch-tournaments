import { OBS_LEVEL } from "@/lib/cast/obs";
import { castEnding } from "@/lib/cast/result";
import type { CastGame } from "@/lib/cast/series";
import type { CastObs, CastSceneKey, CastState, CastUpdate } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";
import type { PickBanKind } from "@/types/tournament.types";

import { sceneBlock, shownScene, type AirMatch, type MatchGroup, type MatchOption, type MatchStage } from "./model";

const BREAK_MINUTES = 5;

type StageKind = MatchStage["kind"];
type WaitingKind = "upcoming" | "waiting" | "waitingBoth";

/** One sentence of the hint, a key of `cast.panel.step`. */
export interface StepText {
  key:
    | `offer.${StageKind}`
    | `warned.${WaitingKind}`
    | `before.${WaitingKind}`
    | `choosing.${PickBanKind}`
    | `none.${"shown" | "unknown"}`
    | "unseen"
    | "unseenBoth"
    | "playing"
    | "disputed"
    | "mapWon"
    | "mapDrawn"
    | "awaitBans"
    | "waitBans"
    | "backToGame"
    | "won"
    | "drawn"
    | "thenBracket"
    | "mayEnd"
    | "byHand"
    | "onScreen";
  values?: Record<string, string | number>;
}

export type StepLabel =
  | "onAirRosters"
  | "onAir"
  | "warn"
  | "rosters"
  | "bans"
  | "match"
  | "mapResult"
  | "result"
  | "bracket"
  | "endPause"
  | "endTimer";

/** What the panel says and offers now. Nothing of it happens without a press. */
export interface Step {
  hint: StepText[];
  action: { label: StepLabel; update: CastUpdate } | null;
}

// ── nothing on air: which match ───────────────────────────────────────────

/** Ready teams wait for nobody but the caster; a match in play has already lost its start. */
const OFFER_ORDER: Record<StageKind, number> = {
  ready: 0,
  maps: 1,
  bans: 1,
  playing: 1,
  disputed: 1,
  score: 1,
  waiting: 2,
  waitingBoth: 2,
  upcoming: 2,
  done: 3
};

export interface Offer {
  match: MatchOption;
  /** The caster has picked it as next, so its teams know. */
  warned: boolean;
  /** Its teams that have not been on air yet, once others have. */
  unseen: string[];
}

/** The match picked as next, else the best one that has not been on air. */
export function offerMatch(
  { open, finished }: { open: MatchGroup[]; finished: MatchOption[] },
  nextId: number | null,
  aired: readonly number[]
): Offer | null {
  const playable = open.flatMap((group) => group.matches);
  const all = [...playable, ...finished];
  const shown = new Map<number, number>();
  for (const { teamIds } of all.filter(({ id }) => aired.includes(id))) {
    for (const team of teamIds) shown.set(team, (shown.get(team) ?? 0) + 1);
  }
  const timesShown = ({ teamIds }: MatchOption) => teamIds.reduce((sum, team) => sum + (shown.get(team) ?? 0), 0);

  const picked = all.find(({ id, selectable }) => selectable && id === nextId);
  const match =
    picked ??
    playable
      .filter(({ id, selectable }) => selectable && !aired.includes(id))
      .sort(
        (left, right) =>
          OFFER_ORDER[left.stage.kind] - OFFER_ORDER[right.stage.kind] ||
          timesShown(left) - timesShown(right) ||
          left.order - right.order
      )
      .at(0);
  if (!match) return null;
  return {
    match,
    warned: picked !== undefined,
    unseen: shown.size === 0 ? [] : match.names.flatMap((name, seat) => (name && !shown.has(match.teamIds[seat]) ? name : []))
  };
}

// ── the step ──────────────────────────────────────────────────────────────

interface Known {
  state: Pick<CastState, "scene">;
  obs: CastObs | null;
  /** The match on air as the scenes draw it, marks included; `null` while nothing is. */
  match: AirMatch | null;
  /** The same match as the site has it: a decision may give the series to the team with fewer maps. */
  encounter: Pick<Encounter, "status" | "teams" | "matches"> | undefined;
  /** The results of its last map have been on screen. */
  resultsShown: boolean;
  /** Its stage by the rooms; `undefined` when the list does not have it. */
  stage: MatchStage | undefined;
  /** For when nothing is on air. */
  offer: Offer | null;
  open: MatchGroup[];
}

export function nextStep(known: Known): Step {
  const { match } = known;
  if (!match) return offerStep(known);
  const { hint, action } = airStep(match, known);
  // Another operator may have put the next match on air meanwhile: this press is about the one shown here.
  return { hint, action: action && { ...action, update: { ...action.update, seen_encounter_id: match.encounterId } } };
}

function offerStep({ obs, offer, open }: Known): Step {
  if (!offer) {
    const rest = open.flatMap((group) => group.matches);
    // An empty or finished tournament says so itself, in the list.
    if (rest.length === 0) return { hint: [], action: null };
    return { hint: [{ key: rest.some((match) => match.selectable) ? "none.shown" : "none.unknown" }], action: null };
  }

  const { match, warned, unseen } = offer;
  const { kind, ...values } = match.stage;
  const waiting = kind === "upcoming" || kind === "waiting" || kind === "waitingBoth";
  if (waiting && warned) return { hint: [{ key: `warned.${kind}`, values }], action: null };

  const hint: StepText[] = [{ key: `offer.${kind}`, values }];
  if (unseen.length === 1) hint.push({ key: "unseen", values: { team: unseen[0] } });
  if (unseen.length === 2) hint.push({ key: "unseenBoth" });
  if (waiting) return { hint, action: { label: "warn", update: { next_encounter_id: match.id } } };
  return {
    hint,
    action:
      sceneBlock(obs, "rosters") === null
        ? { label: "onAirRosters", update: { encounter_id: match.id, seen_encounter_id: null, scene: "rosters" } }
        : { label: "onAir", update: { encounter_id: match.id, seen_encounter_id: null } }
  };
}

function airStep(match: AirMatch, { state, obs, stage, encounter, resultsShown }: Known): Step {
  const scene = shownScene(obs, state);
  const seen = tellsScene(obs);
  const can = (target: CastSceneKey) => sceneBlock(obs, target) === null;
  const show = (target: CastSceneKey, label: StepLabel, hint: StepText): Step => {
    if (scene === target && seen) return { hint: [hint, { key: "onScreen" }], action: null };
    return { hint: [hint], action: can(target) ? { label, update: { scene: target } } : null };
  };

  const current = match.games.find((game) => game.state === "current");
  if (!current) return overStep(match, encounter, scene, can);

  const last = endedGame(match);
  switch (phaseOf(match, current, last, stage)) {
    case "choosing":
      return show("bans", "bans", { key: `choosing.${match.turn?.kind ?? (stage?.kind === "maps" ? "map" : "hero")}` });
    case "playing":
      return show("match", "match", {
        key: stage?.kind === "disputed" ? "disputed" : "playing",
        values: { map: current.position }
      });
    case "before": {
      const { kind, ...values } = stage ?? { kind: "upcoming" };
      return show("rosters", "rosters", {
        key: kind === "waiting" || kind === "waitingBoth" ? `before.${kind}` : "before.upcoming",
        values
      });
    }
    case "ended": {
      const hint: StepText = last?.winner
        ? { key: "mapWon", values: { map: last.position, team: match.teams[last.winner].name } }
        : { key: "mapDrawn", values: { map: last?.position ?? 0 } };
      const onScreen = scene === "result" && seen;
      if (!onScreen && !resultsShown) return show("result", "mapResult", hint);
      const values = { map: current.position };
      // Bans made once for the whole series are on the next map already: nobody will make more.
      if (match.games.some(hasBans) && !hasBans(current)) {
        return { hint: [hint, { key: onScreen ? "awaitBans" : "waitBans", values }], action: null };
      }
      // Where nobody bans, nothing tells that the next map has begun: once the results are off the screen, it is on.
      if (!onScreen) return show("match", "match", { key: "playing", values });
      return {
        hint: [hint, { key: "backToGame", values }],
        action: can("match") ? { label: "match", update: { scene: "match" } } : null
      };
    }
  }
}

/** Whether an OBS says what viewers see. Otherwise the scene is only what was asked for last. */
export const tellsScene = (obs: CastObs | null): obs is CastObs => obs !== null && obs.level >= OBS_LEVEL.readUser;

/** The map before the one in play; `undefined` on the first map and once the series is over. */
export function endedGame({ games }: AirMatch): CastGame | undefined {
  const current = games.find((game) => game.state === "current");
  return current && games.findLast((game) => game.state === "done" && game.position < current.position);
}

/** The results, then the bracket, then the break; a scene this OBS cannot show is passed over. */
function overStep(
  match: AirMatch,
  encounter: Known["encounter"],
  scene: CastSceneKey | null,
  can: (target: CastSceneKey) => boolean
): Step {
  const { a, b } = match.score;
  const ending = encounter && castEnding(encounter, match);
  const winner = ending ? ending.winner : a === b ? null : a > b ? "a" : "b";
  const hint: StepText = winner ? { key: "won", values: { team: match.teams[winner].name } } : { key: "drawn" };
  if (scene !== "result" && scene !== "bracket" && can("result")) {
    return {
      hint: can("bracket") ? [hint, { key: "thenBracket" }] : [hint],
      action: { label: "result", update: { scene: "result" } }
    };
  }
  if (scene !== "bracket" && can("bracket")) {
    return { hint: [hint], action: { label: "bracket", update: { scene: "bracket" } } };
  }
  const end = { encounter_id: null, pause_minutes: BREAK_MINUTES };
  return {
    hint: [hint, { key: scene === "result" || scene === "bracket" ? "mayEnd" : "byHand" }],
    action: can("pause")
      ? { label: "endPause", update: { ...end, scene: "pause" } }
      : { label: "endTimer", update: end }
  };
}

const hasBans = ({ bans }: CastGame) => bans.a.length + bans.b.length > 0;
const banIds = ({ bans }: CastGame) => [bans.a, bans.b].map((side) => side.map((hero) => hero.id).join()).join("|");

/**
 * Where a series that is not over stands. The bans of the map tell it even to a
 * caster who may not see the rooms, and sooner than a poll of them does.
 */
function phaseOf(
  match: AirMatch,
  current: CastGame,
  last: CastGame | undefined,
  stage: MatchStage | undefined
): "before" | "choosing" | "playing" | "ended" {
  if (match.turn || stage?.kind === "maps" || stage?.kind === "bans") return "choosing";
  // Bans made once for the whole series stand on every map and say nothing about this one.
  if (hasBans(current) && !(last && banIds(last) === banIds(current))) return "playing";
  // The captains go on only after an official result, and the rooms still speak of the marked map.
  if (last?.marked) return "ended";
  if (last && hasBans(last) && !hasBans(current)) return "ended";
  if (stage?.kind === "playing" || stage?.kind === "disputed" || (stage?.kind === "score" && !last)) return "playing";
  return last ? "ended" : "before";
}
