import type { useTranslations } from "next-intl";

import type { CastData } from "@/hooks/cast/useCastData";
import { castClock } from "@/lib/cast/clock";
import { DRAFT_PLACEHOLDERS, draftWords } from "@/lib/cast/draft";
import { RESULT_PLACEHOLDERS, resultWords } from "@/lib/cast/result";
import { shownCastGame } from "@/lib/cast/series";
import type { CastSide } from "@/types/cast.types";

/**
 * What `{…}` in a text layer can stand for, in the order the editor offers
 * them. The names people read are `cast.render.placeholders.<name>`.
 */
export const CAST_PLACEHOLDERS = [
  "tournament",
  "community",
  "stage",
  "round",
  "format",
  "map",
  "map_number",
  "mode",
  "team_a",
  "team_b",
  "score_a",
  "score_b",
  "turn",
  "turn_time",
  // One side's half of the pick/ban, so each can stand in its own colour.
  "turn_a",
  "turn_b",
  "turn_time_a",
  "turn_time_b",
  "last_a",
  "last_b",
  "back_in",
  "timer",
  "countdown",
  "next_up",
  "next_team_a",
  "next_team_b",
  "next_round",
  "next_pair",
  "next_label",
  "first_label",
  "soon",
  "casters_title",
  "teams_title",
  ...RESULT_PLACEHOLDERS,
  ...DRAFT_PLACEHOLDERS
] as const;

export type CastPlaceholder = (typeof CAST_PLACEHOLDERS)[number];
export type CastTranslator = ReturnType<typeof useTranslations<"cast.render">>;

const TOKEN = /\{([a-z_]+)\}/g;

/** Texts that count down: the only ones that need a clock. */
export const hasCastTimer = (text: string) => /\{(timer|countdown|back_in|turn_time(_[ab])?|draft_time)\}/.test(text);

/** Texts whose digits change in place and must not make the line jump. */
export const hasCastDigits = (text: string) =>
  /\{(timer|countdown|turn_time(_[ab])?|score_[ab]|result_score|draft_time)\}/.test(text);

/** "first to 3 wins"; an even series has no such number, so it is told in maps. */
export const castFormat = (bestOf: number, t: CastTranslator) =>
  bestOf % 2 === 1 ? t("wins", { count: (bestOf + 1) / 2 }) : t("maps", { count: bestOf });

export function castTextValues(data: CastData, t: CastTranslator, now: number): Record<CastPlaceholder, string> {
  const { match, next, tournament, stage, pauseUntil } = data;
  const game = match && shownCastGame(match.games);
  const turn = match?.turn ?? null;
  const turnTime = turn?.deadline ? castClock(Date.parse(turn.deadline) - now) : "";
  const acts = (side: CastSide) => turn?.sides.includes(side) ?? false;
  const paused = pauseUntil !== null && pauseUntil > now;
  const nextFormat = next && castFormat(next.bestOf, t);

  return {
    tournament: tournament?.name ?? "",
    community: data.workspace.name,
    stage,
    round: match ? (match.upNext ? t("upNext", { round: match.round }) : match.round) : "",
    format: match ? castFormat(match.bestOf, t) : "",
    map: game?.mapName ?? "",
    map_number: game ? t("map", { number: game.position }) : "",
    mode: game?.mode ?? "",
    team_a: match?.teams.a.name ?? "",
    team_b: match?.teams.b.name ?? "",
    score_a: match && !match.upNext ? String(match.score.a) : "",
    score_b: match && !match.upNext ? String(match.score.b) : "",
    turn: turn?.text ?? "",
    turn_time: turnTime,
    turn_a: acts("a") ? (match?.actions.a ?? "") : "",
    turn_b: acts("b") ? (match?.actions.b ?? "") : "",
    turn_time_a: acts("a") ? turnTime : "",
    turn_time_b: acts("b") ? turnTime : "",
    last_a: acts("a") ? "" : (match?.actions.a ?? ""),
    last_b: acts("b") ? "" : (match?.actions.b ?? ""),
    back_in: paused ? t("backIn") : t("backSoon"),
    timer: paused ? castClock(pauseUntil - now) : "",
    // Before the start zero is the news itself, so it stays.
    countdown: pauseUntil === null ? "" : castClock(pauseUntil - now),
    next_up: next ? t("nextUp", { round: next.round, format: nextFormat! }) : "",
    next_team_a: next?.teams.a.name ?? "",
    next_team_b: next?.teams.b.name ?? "",
    next_round: next?.round ?? "",
    next_pair: next ? t("pair", { a: next.teams.a.name, b: next.teams.b.name }) : "",
    next_label: next ? t(next.now ? "nowMatch" : "nextMatch") : "",
    first_label: next ? t("firstMatch") : "",
    soon: t("soon"),
    casters_title: t("castersTitle", { count: data.casters.length }),
    teams_title: data.teams.length > 0 ? t("teamsTitle", { count: data.teams.length }) : "",
    ...resultWords(data, t),
    ...draftWords(data.draft, t, now)
  };
}

/**
 * A layer's text with the values in. `null` when there is nothing to draw: the
 * text is blank, or it names values and every one of them is empty. A name
 * nobody knows is left out like an empty one.
 */
export function fillCastText(text: string, values: Record<CastPlaceholder, string> | null): string | null {
  let named = 0;
  let filled = 0;
  const result = text.replace(TOKEN, (_, name: string) => {
    named += 1;
    const value = (values as Record<string, string> | null)?.[name] ?? "";
    if (value) filled += 1;
    return value;
  });
  return (named > 0 && filled === 0) || result.trim() === "" ? null : result.trim();
}
