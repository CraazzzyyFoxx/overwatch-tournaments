import type { NotificationItem } from "@/types/notification.types";

/** Which sentence fits what the player actually has — the message branches on it. */
export type RecapReadyVariant =
  "tournamentsSeries" | "tournamentsOnly" | "seriesOnly" | "mixesRounds" | "mixesOnly" | "limited";

export interface RecapReady {
  year: number;
  tournaments: number;
  series: number;
  mixes: number;
  rounds: number;
  variant: RecapReadyVariant;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * The `recap.ready` payload, or null when its year cannot be a route: the year
 * becomes a path segment, so only a four-digit integer passes. Counts the wire
 * got wrong read as zero rather than printing garbage.
 */
export function recapReady(payload: NotificationItem["payload"]): RecapReady | null {
  const year = payload.year;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100)
    return null;

  const tournaments = count(payload.tournaments);
  const series = count(payload.series);
  const mixes = count(payload.mixes);
  const rounds = count(payload.rounds);

  let variant: RecapReadyVariant = "limited";
  if (tournaments > 0) variant = series > 0 ? "tournamentsSeries" : "tournamentsOnly";
  else if (series > 0) variant = "seriesOnly";
  else if (mixes > 0) variant = rounds > 0 ? "mixesRounds" : "mixesOnly";

  return { year, tournaments, series, mixes, rounds, variant };
}
