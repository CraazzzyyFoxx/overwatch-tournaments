import { createLayer } from "@/lib/cast/layer-factory";
import { duelSeats } from "@/lib/encounter/seats";
import { isEncounterCompleted, isEncounterLive } from "@/lib/encounter/status";
import type { CastColor, CastScene, CastTextStyle } from "@/types/cast.types";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";

/** How long the final score of a series stays on the strip. */
const RESULT_MS = 5 * 60_000;

export interface PlayerMatch {
  phase: "live" | "finished" | "next";
  encounter: Encounter;
  own: EncounterTeam;
  /** `null` while the opponent is not known. */
  rival: EncounterTeam | null;
}

/** The list read leaves an unknown time out instead of sending `null`. */
const timeOf = (value: Date | string | null | undefined) => (value == null ? Infinity : new Date(value).getTime());
const finishedAt = (series: Encounter) => timeOf(series.ended_at ?? series.confirmed_at);
/** Two series without a time subtract to NaN, which falls through to the round. */
const bySchedule = (left: Encounter, right: Encounter) =>
  timeOf(left.scheduled_at) - timeOf(right.scheduled_at) ||
  Math.abs(left.round) - Math.abs(right.round) ||
  left.id - right.id;
/** A pending series counts as live from its planned time on, so a late one is told from the one being played. */
const isPlayed = (series: Encounter) =>
  series.started_at != null ||
  series.current_map_index != null ||
  // The room sets neither: a map chosen in it is the sign.
  (series.games ?? []).some((game) => game.map_id != null);
const isPaired = (series: Encounter) => duelSeats(series.teams).every((seat) => seat !== null);

/**
 * The series a player's strip is about: the one they play now, else the one that has just ended, else the next one.
 * An open series counts only while its tournament runs: an abandoned one stays open, even "live", for ever.
 */
export function pickPlayerMatch(all: readonly Encounter[], playerId: number, now: number): PlayerMatch | null {
  const open = all.filter((series) => !isEncounterCompleted(series) && series.tournament?.status === "live");
  const live = open
    .filter(isEncounterLive)
    .sort((left, right) => Number(isPlayed(right)) - Number(isPlayed(left)) || bySchedule(left, right))
    .at(0);
  const finished = all
    .filter((series) => isEncounterCompleted(series) && Math.abs(now - finishedAt(series)) < RESULT_MS)
    .sort((left, right) => finishedAt(right) - finishedAt(left))
    .at(0);
  const next = open
    .filter((series) => !isEncounterLive(series))
    .sort((left, right) => Number(isPaired(right)) - Number(isPaired(left)) || bySchedule(left, right))
    .at(0);

  const encounter = live ?? finished ?? next;
  if (!encounter) return null;
  const seats = duelSeats(encounter.teams);
  const own =
    seats.find((seat) => seat?.team?.players?.some((player) => player.user_id === playerId)) ?? seats[0] ?? seats[1];
  if (!own) return null;
  return {
    phase: live ? "live" : finished ? "finished" : "next",
    encounter,
    own,
    rival: seats.find((seat) => seat !== null && seat !== own) ?? null
  };
}

/** In a solo tournament a team is its one player. */
export function stripName({ name, team }: EncounterTeam): string {
  const players = team?.players ?? [];
  return players.length === 1 ? players[0].display.name : (team?.name ?? name);
}

/** The strip's words, ready to be drawn. */
export interface StripPicture {
  own: string;
  rival: string;
  /** Over the value in the middle; a match being played needs none. */
  label: string | null;
  /** The score, or when the match starts. */
  value: string;
  /** Tournament, round, map. */
  caption: string;
}

/** The size of the browser source the strip is drawn for. */
export const STRIP_SIZE = { w: 600, h: 90 };

const text = (
  id: string,
  value: string,
  [x, y, w, h]: [x: number, y: number, w: number, h: number],
  color: CastColor,
  style: Partial<CastTextStyle>,
  wrap = false
) => {
  const layer = createLayer("text", { id, x, y, w, h, wrap });
  // A brace opens a placeholder: people's own names must not be read as one.
  return { ...layer, text: value.replaceAll("{", "{\u2060"), style: { ...layer.style, color, ...style } };
};

export function stripScene({ own, rival, label, value, caption }: StripPicture): CastScene {
  const plate = createLayer("shape", { id: "plate", x: 0, y: 0, ...STRIP_SIZE });
  return {
    background: null,
    backdrop: null,
    layers: [
      { ...plate, box: { ...plate.box, fill: "event-plate", fill_to: "#0c0d12", radius: 10 } },
      text("own", own, [20, 8, 212, 48], "event", { size: 28 }, true),
      text("rival", rival, [368, 8, 212, 48], "#ffffff", { size: 28, align: "right" }, true),
      ...(label ? [text("label", label, [242, 8, 116, 16], "#c3cad6", { size: 14, weight: 600, align: "center" })] : []),
      text("value", value, label ? [242, 24, 116, 32] : [242, 8, 116, 48], "#ffffff", {
        size: label ? 30 : 40,
        weight: 900,
        align: "center"
      }),
      text("caption", caption, [20, 60, 560, 22], "#c3cad6", { size: 15, weight: 600, align: "center" })
    ]
  };
}
