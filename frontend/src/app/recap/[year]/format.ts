import type { RecapRole } from "@/types/recap.types";

const NBSP = "\u00a0";

export type RarityTier = "mythic" | "legendary" | "epic" | "rare" | "common";

/** The year segment is four digits and nothing else: anything looser is a 404, not a request to the API. */
export function parseYear(raw: string): number | null {
  if (!/^\d{4}$/.test(raw)) return null;
  const year = Number(raw);
  return year >= 2000 && year <= 2100 ? year : null;
}

/** Integer with a no-break space between thousands. Pure, so it renders the same on the server and in tests. */
export function formatInt(value: number): string {
  const rounded = Math.round(value);
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return rounded < 0 ? `-${digits}` : digits;
}

/** Russian plural form for `n`: [1 игрок, 2 игрока, 5 игроков]. */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const abs = Math.abs(Math.trunc(n));
  const last = abs % 10;
  const lastTwo = abs % 100;
  if (last === 1 && lastTwo !== 11) return forms[0];
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return forms[1];
  return forms[2];
}

export function counted(n: number, forms: readonly [string, string, string]): string {
  return `${formatInt(n)}${NBSP}${plural(n, forms)}`;
}

export function splitDuration(seconds: number): { hours: number; minutes: number } {
  const total = Math.max(0, Math.round(seconds / 60));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/** The server names rarity in words (`rarity()` in recap.py); anything unknown is treated as common, never as rare. */
export function rarityTier(rarity: string): RarityTier {
  switch (rarity.trim().toLowerCase()) {
    case "мифическая":
      return "mythic";
    case "легендарная":
      return "legendary";
    case "эпическая":
      return "epic";
    case "редкая":
      return "rare";
    default:
      return "common";
  }
}

export function isRole(role: string): role is Exclude<RecapRole, "none"> {
  return role === "tank" || role === "damage" || role === "support" || role === "flex";
}

export type RecapQuery = { scope: string | null; community: boolean; playerId: string | null };

/** What the page URL says. A value it cannot trust (a non-numeric player id) is dropped, not repaired. */
export function parseQuery(params: Record<string, string | string[] | undefined>): RecapQuery {
  const first = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const scope = first("scope");
  const playerId = first("player_id");
  return {
    scope: scope && /^(all|\d+)$/.test(scope) ? scope : null,
    community: first("community") === "1",
    playerId: playerId && /^\d+$/.test(playerId) ? playerId : null
  };
}

/** Site-relative address of a view; `scope=all` is the default and stays out of the URL. */
export function recapPath(year: number, query: RecapQuery): string {
  const params = new URLSearchParams();
  if (query.scope && query.scope !== "all") params.set("scope", query.scope);
  if (query.community) params.set("community", "1");
  if (query.playerId) params.set("player_id", query.playerId);
  const search = params.toString();
  return `/recap/${year}${search ? `?${search}` : ""}`;
}

/** The public community address for Discord: never carries a player id. */
export function communityPath(year: number, scope: string): string {
  return recapPath(year, { scope, community: true, playerId: null });
}
