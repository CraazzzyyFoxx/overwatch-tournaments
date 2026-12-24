import type { NotificationItem } from "@/types/notification.types";

export interface FavoritePlayers {
  /** Canonical `players.user.name`s (`Name#1234`), in the server's order; ten at most. */
  names: string[];
  /** Everyone the event covers; can exceed `names`. */
  count: number;
  /** `favorite.placed` only: each name's place, in the same order. */
  places: number[] | null;
}

/** The players of a `favorite.*` payload, or null when it names nobody. */
export function favoritePlayers(payload: NotificationItem["payload"]): FavoritePlayers | null {
  const { player_names, count, places } = payload;
  if (!Array.isArray(player_names) || player_names.length === 0) return null;
  if (!player_names.every((name): name is string => typeof name === "string" && name !== "")) return null;

  return {
    names: player_names,
    count: typeof count === "number" ? Math.max(count, player_names.length) : player_names.length,
    places:
      Array.isArray(places) &&
      places.length === player_names.length &&
      places.every((place): place is number => typeof place === "number")
        ? places
        : null
  };
}
