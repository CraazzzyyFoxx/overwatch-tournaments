export type RecapPhase = "preview" | "open" | "frozen";
export type RecapRole = "tank" | "damage" | "support" | "flex" | "none";
export type RecapCardKind = "personal" | "awards" | "duo";
export type RecapScope = { id: string; name: string; personal: boolean };
export type RecapSeason = {
  year: number;
  asOf: string;
  phase: RecapPhase;
  personal: boolean;
  scopes: RecapScope[];
  heroImage?: string | null;
};
export type RecapCatalog = {
  years: RecapSeason[];
  authenticated: boolean;
  admin: boolean;
};
export type RecapAward = { name: string; detail: string; recipients: number; rarity: string };
export type RecapFact = { name: string; value: string; detail: string; map?: string };
export type RecapHero = { name: string; seconds: number; image?: string | null };
export type RecapArena = { name: string; count: number; image?: string | null };
export type RecapPartner = { id: string; name: string; count: number; wins: number };
/** Added after the first snapshots: absent from those, so every reader treats a missing key as zero. */
export type RecapExtraStat =
  | "deaths"
  | "assists"
  | "solo_kills"
  | "objective_kills"
  | "ultimates_used"
  | "multikills"
  | "first_picks"
  | "best_eliminations"
  | "best_final_blows"
  | "best_hero_damage_dealt"
  | "best_damage_blocked"
  | "best_healing_dealt"
  | "best_multikill"
  | "top5"
  | "streak"
  | "mix_streak"
  | "sweeps"
  | "comebacks"
  | "days"
  | "months"
  | "mix_day";
export type RecapStats = Partial<Record<RecapExtraStat, number>> &
  Record<
    | "tournaments"
    | "podiums"
    | "gold"
    | "silver"
    | "bronze"
    | "series"
    | "wins"
    | "draws"
    | "losses"
    | "mixes"
    | "rounds"
    | "mix_wins"
    | "mix_draws"
    | "maps"
    | "seconds"
    | "teammates"
    | "opponents"
    | "heroes"
    | "mvp"
    | "hero_damage_dealt"
    | "final_blows"
    | "eliminations"
    | "healing_dealt"
    | "damage_blocked"
    | "defensive_assists",
    number
  >;
export type RecapPlayer = {
  id: string;
  name: string;
  role: RecapRole;
  title: { name: string; detail: string };
  awards: RecapAward[];
  facts: RecapFact[];
  heroes: RecapHero[];
  arenas: RecapArena[];
  stats: RecapStats;
  partner: RecapPartner | null;
  rival: { name: string; count: number; wins: number } | null;
  bestMatch: { id: string; arena: string; metric: string; value: string; detail: string } | null;
  bestArena: { name: string; wins: number; played: number } | null;
  comparison: {
    metric: string;
    role: string;
    player: number;
    average: number;
    peers: number;
  } | null;
};
export type RecapCommunity = {
  players: number;
  tournaments: number;
  mixes: number;
  maps: number;
  /** Optional from here to `topArenas`: snapshots built before these fields existed still parse. */
  combat?: Partial<
    Record<
      | "hero_damage_dealt"
      | "healing_dealt"
      | "damage_blocked"
      | "eliminations"
      | "deaths"
      | "ultimates_used",
      number
    >
  >;
  series?: number;
  rounds?: number;
  mvp?: number;
  seconds?: number;
  heroes?: number;
  hero: RecapHero | null;
  arena: RecapArena | null;
  topHeroes?: RecapHero[];
  topArenas?: RecapArena[];
  records: Array<{ name: string; player: string; value: string }>;
  final: { id: string; name: string; score: string; home: string; away: string } | null;
  rare: Array<Pick<RecapAward, "name" | "recipients" | "rarity">>;
};
type RecapHeader = Pick<RecapSeason, "year" | "asOf" | "phase"> & {
  scope: Pick<RecapScope, "id" | "name">;
};
export type RecapStory = RecapHeader & {
  player: RecapPlayer;
  /** Players of the same scope, for "13 of 655" rarity lines. */
  playerCount?: number;
  shares: Partial<Record<RecapCardKind, string>>;
};
export type RecapCommunityStory = RecapHeader & { community: RecapCommunity };
/** Optional on every card so snapshots published before these fields existed still parse. */
export type RecapCard = {
  year: number;
  scope: string;
  name: string;
  hero?: Omit<RecapHero, "seconds"> | null;
  mapImage?: string | null;
  asOf?: string;
  role?: RecapRole;
} & (
  | {
      kind: "personal";
      title: string;
      titleDetail?: string;
      role: RecapRole;
      hero: Omit<RecapHero, "seconds"> | null;
      nominations?: Array<Pick<RecapAward, "name" | "rarity">>;
      stats: Pick<
        RecapStats,
        "tournaments" | "series" | "maps" | "rounds" | "wins" | "mix_wins" | "gold" | "mvp"
      > &
        Partial<Pick<RecapStats, "podiums" | "mixes">>;
    }
  | { kind: "awards"; awards: RecapAward[] }
  | { kind: "duo"; partner: Omit<RecapPartner, "id"> }
);
