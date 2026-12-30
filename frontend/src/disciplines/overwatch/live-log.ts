import type { CastLiveReport, CastLiveState } from "@/types/cast.types";

import type { LiveLogEvent, LiveLogReader } from "../types";

/** Each kill of a streak comes at most this long after the one before it. */
const STREAK_GAP_S = 6;
const STREAK_KILLS = 3;
const FEED_KILLS = 8;
/** Rows that start with a team and its player. */
const TEAMED_ROWS = new Set([
  "hero_spawn",
  "hero_swap",
  "offensive_assist",
  "defensive_assist",
  "ultimate_charged",
  "ultimate_start",
  "ultimate_end",
  "mercy_rez",
  "echo_duplicate_start",
  "echo_duplicate_end"
]);

/** One CSV row, read as the server's `ingest.py` reads it: a quote means something only at the start of a field. */
function fieldsOf(line: string): string[] {
  return [...`,${line}`.matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
    ([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain
  );
}

/** Log times have two decimals; their difference in binary does not. */
const secondsBetween = (from: number, to: number) => Math.round((to - from) * 100) / 100;

/** Reads a Workshop log while the game is still writing it. The columns are those of `ingest.py` and `event_models.py`. */
export default class WorkshopLogReader implements LiveLogReader {
  map: string | null = null;
  /** The log has its `match_end`. */
  finished = false;
  time = 0;
  /** An unfinished last line: the game writes the rest of it later. */
  private rest = "";
  private teams: [home: string, away: string] | null = null;
  /** Player to his team; the last row that names him is right. */
  private readonly sides = new Map<string, string>();
  private readonly streaks = new Map<string, { count: number; first: number; last: number }>();
  private round = 0;
  private score: CastLiveState["score"] = [0, 0];
  private readonly kills: CastLiveState["kills"] = [0, 0];
  /** Who has a full ultimate. */
  private readonly ready = new Set<string>();
  private readonly feed: CastLiveState["feed"] = [];

  get standing(): LiveLogReader["standing"] {
    if (this.teams === null) return null;
    const rosters = this.rosters(this.teams[0]);
    if (rosters.team.length === 0 || rosters.opponents.length === 0) return null;
    const { time, round, finished, score } = this;
    return {
      ...rosters,
      state: { time, round, finished, score, kills: [...this.kills], ready: [...this.ready], feed: [...this.feed] }
    };
  }

  /** The next piece of the file, cut anywhere. */
  push(text: string): LiveLogEvent[] {
    const lines = (this.rest + text).split("\n");
    this.rest = lines.pop()!;
    return lines.flatMap((line) => this.read(line.replace(/\r$/, "")) ?? []);
  }

  /** Only a `match_end` with its whole score: any other row the game may still go on writing. */
  settle(): LiveLogEvent[] {
    const [, type, , ...data] = fieldsOf(this.rest);
    return type?.trim() === "match_end" && data[2] ? this.push("\n") : [];
  }

  private read(line: string): LiveLogEvent | null {
    const [, type, stamp = "", ...data] = fieldsOf(line);
    const time = Number.parseFloat(stamp);
    // One file is one map: whatever follows its end is not about it.
    if (this.finished || Number.isNaN(time)) return null;
    // Our lobby code writes `owt_state` two minutes late, with the time it was taken at.
    this.time = Math.max(this.time, time);
    const kind = type.trim();
    switch (kind) {
      case "match_start":
        if (this.teams === null && data.length >= 4) {
          this.map = data[0] || null;
          this.teams = [data[2], data[3]];
        }
        return null;
      case "player_joined":
        this.join(data[1], data[0]);
        return null;
      case "player_stat":
        this.join(data[1], data[2]);
        return null;
      case "kill":
        return this.kill(time, data);
      case "round_start":
      case "round_end":
        // Between the round and the score: the side that attacks.
        this.stand(data[0], data[2], data[3]);
        return null;
      case "owt_score":
        this.stand(data[0], data[1], data[2]);
        return null;
      case "match_end":
        this.stand(data[0], data[1], data[2]);
        return this.end(time, Number(data[1]), Number(data[2]));
      default:
        if (!TEAMED_ROWS.has(kind)) return null;
        this.join(data[0], data[1]);
        if (kind === "ultimate_charged") this.ready.add(data[1]);
        else if (kind === "ultimate_start" || kind === "hero_swap") this.ready.delete(data[1]);
        return null;
    }
  }

  private join(team: string | undefined, player: string | undefined) {
    if (team && player && this.teams?.includes(team)) this.sides.set(player, team);
  }

  /** An older lobby code writes a round without its score. */
  private stand(...row: (string | undefined)[]) {
    const [round, home, away] = row.map((field) => Number.parseInt(field ?? "", 10));
    if (!Number.isNaN(round)) this.round = round;
    if (!Number.isNaN(home) && !Number.isNaN(away)) this.score = [home, away];
  }

  private rosters(team: string): Pick<CastLiveReport, "team" | "opponents"> {
    const sides = [...this.sides];
    return {
      team: sides.filter(([, side]) => side === team).map(([player]) => player),
      opponents: sides.filter(([, side]) => side !== team).map(([player]) => player)
    };
  }

  private kill(time: number, [team, player, hero, victimTeam, victim]: string[]): LiveLogEvent | null {
    this.join(team, player);
    this.join(victimTeam, victim);
    // A kill of one's own, or of oneself, neither counts nor breaks a streak.
    if (team === victimTeam || this.sides.get(player) !== team) return null;
    this.kills[team === this.teams?.[0] ? 0 : 1] += 1;
    this.feed.push({ at: time, player, victim });
    if (this.feed.length > FEED_KILLS) this.feed.shift();
    const known = this.streaks.get(player);
    const streak =
      known && secondsBetween(known.last, time) <= STREAK_GAP_S
        ? { count: known.count + 1, first: known.first, last: time }
        : { count: 1, first: time, last: time };
    this.streaks.set(player, streak);
    if (streak.count < STREAK_KILLS) return null;
    return {
      time,
      report: {
        map: this.map,
        ...this.rosters(team),
        kills: {
          player,
          hero: hero || null,
          count: streak.count,
          at: streak.first,
          seconds: secondsBetween(streak.first, time)
        }
      }
    };
  }

  private end(time: number, home: number, away: number): LiveLogEvent | null {
    this.finished = true;
    if (this.teams === null || !(home > away || away > home)) return null;
    const rosters = this.rosters(this.teams[home > away ? 0 : 1]);
    return rosters.team.length > 0 ? { time, report: { map: this.map, ...rosters, won: true } } : null;
  }
}
