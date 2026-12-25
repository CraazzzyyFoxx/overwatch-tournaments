import type { CastLiveReport } from "@/types/cast.types";

type WithoutLog<T> = T extends unknown ? Omit<T, "log"> : never;

export interface LiveLogEvent {
  /** Match time, in seconds. */
  time: number;
  report: WithoutLog<CastLiveReport>;
}

/** Each kill of a streak comes at most this long after the one before it. */
const STREAK_GAP_S = 6;
const STREAK_KILLS = 3;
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
export class LiveLogReader {
  /** The map as the game names it. */
  map: string | null = null;
  /** The log has its `match_end`. */
  finished = false;
  /** Match time of the last row. */
  time = 0;
  /** An unfinished last line: the game writes the rest of it later. */
  private rest = "";
  private teams: [home: string, away: string] | null = null;
  /** Player to his team; the last row that names him is right. */
  private readonly sides = new Map<string, string>();
  private readonly streaks = new Map<string, { count: number; first: number; last: number }>();

  /** The next piece of the file, cut anywhere. */
  push(text: string): LiveLogEvent[] {
    const lines = (this.rest + text).split("\n");
    this.rest = lines.pop()!;
    return lines.flatMap((line) => this.read(line.replace(/\r$/, "")) ?? []);
  }

  private read(line: string): LiveLogEvent | null {
    const [, type, stamp = "", ...data] = fieldsOf(line);
    const time = Number.parseFloat(stamp);
    // One file is one map: whatever follows its end is not about it.
    if (this.finished || Number.isNaN(time)) return null;
    this.time = time;
    switch (type.trim()) {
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
      case "match_end":
        return this.end(time, Number(data[1]), Number(data[2]));
      default:
        if (TEAMED_ROWS.has(type.trim())) this.join(data[0], data[1]);
        return null;
    }
  }

  private join(team: string | undefined, player: string | undefined) {
    if (team && player && this.teams?.includes(team)) this.sides.set(player, team);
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
