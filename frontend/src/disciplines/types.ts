import type { Messages } from "next-intl";
import type { ComponentType, LazyExoticComponent, ReactNode } from "react";

import type { PickBanClassGroup, PickBanClassItem } from "@/components/pick-ban/pick-ban-model";
import type { PickBanItemLike } from "@/components/pick-ban/PickBanGrid";
import type { CastLiveReport, CastLiveState } from "@/types/cast.types";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type {
  DisciplineCapabilities,
  DisciplineMetadata,
  NativeTier
} from "@/types/discipline.types";
import type { EncounterTeam, MatchWithStats } from "@/types/encounter.types";
import type {
  CharacterSummary,
  CharacterWithUserStats,
  MatchWithUserStats,
  UserMapCharacterStats,
  UserMapRead,
  UserTournamentEntry
} from "@/types/user.types";
import type { UserTournamentStat } from "@/types/statistics.types";
import type { DivisionGridVersion } from "@/types/workspace.types";

import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import type { StatsScope } from "@/lib/site/stats-scope";

export type { DisciplineCapabilities };

/** A run of native ranks as indices into the discipline's native ladder (0 = top rank), `from <= to`. */
export type NativeRankRange = { from: number; to: number };

/** One committed action of a round's character-ban phase, resolved against the catalog. */
export interface PregameCharacterAction {
  itemId: number;
  /** Catalog name, or the room's `#id` fallback while it loads. */
  name: string;
  /** Undefined until the character catalog resolves — the thumb falls back to initials. */
  item: PickBanItemLike | undefined;
  /** The character's class (`attrs.class`), only used to order a team's rows; null when the catalog knows none. */
  group: string | null;
  action: "ban" | "protect";
  /** The participation (`EncounterTeam.id`) that committed it. */
  teamId: number;
  /**
   * The earlier map this ban was spent on, when its `lifetime` still covers
   * this one. Nobody acted on it here, so it is badged with its origin rather
   * than read as a ban of this round.
   */
  carriedFromRound: number | null;
}

/** One character off on a map, as the final bans list shows it. */
interface PregameBannedCharacter extends PickBanClassItem {
  /** Undefined until the character catalog resolves — the thumb falls back to initials. */
  item: PickBanItemLike | undefined;
}

/** One map's character board: who banned what, and the final bans. */
export interface PregameCharacterBoard {
  /** Null for a flat (round-less) pool: one set of bans covered every map. */
  round: number | null;
  actions: PregameCharacterAction[];
  /** Every ban in force on this map, class-grouped — what the lobby disables. */
  banned: PickBanClassGroup<PregameBannedCharacter>[];
}

/** One map's worth of character actions, for replaying a finished series. */
export interface PregameCharacterRound extends PregameCharacterBoard {
  /** Null alongside a null round — there is no single map to name. */
  mapName: string | null;
  /** The map's catalog entry, for its still. Undefined until the catalog loads. */
  mapItem: PickBanItemLike | undefined;
}

/** What the character-comparison slot is given (the host's checked selection and read scope). */
export interface CharacterCompareProps {
  character: CatalogEntityRead | undefined;
  tournamentId: number | undefined;
  axis: WorkspaceAxis;
  metadata: DisciplineMetadata;
}

/** What a game's analytics board hands back to the host's tournament hero (slice 9 amendment). */
export interface AnalyticsHeroParts {
  /** The loaded result's team and player counts, for the hero's meta line; absent until it has loaded. */
  counts?: { teams: number; players: number } | null;
  /** The board's one-paragraph reading of the result and the link to its guide: the hero's lede. */
  lede?: ReactNode;
  /** The board's headline figures, under the hero's text. */
  stats?: ReactNode;
  /** The board's own controls (its ranking picker), on the hero's line of facts. */
  controls?: ReactNode;
}

export type SlotProps = {
  /**
   * A character's hover card on the Maps tab (8b amendment: the host passes the figures it already read — the map's
   * per-character records and the player's winrate on the whole map — and the module draws its game's presentation).
   */
  characterPopover: {
    entity: CatalogEntityRead;
    mapStats: UserMapCharacterStats;
    /** Every character the player played on this map, `mapStats`' own included. */
    mapCharacters: UserMapCharacterStats[];
    /** The player's winrate (0..1) on the whole map. */
    mapWinRate: number;
    metadata: DisciplineMetadata;
  };
  /**
   * The profile's characters tab (8b amendment: the host reads the player's characters and maps once, in the
   * profile's game, and owns the tournament filter it passes as `filterSlot`).
   */
  characterStats: {
    characters: CharacterWithUserStats[];
    /** The player's maps with their per-character records; `undefined` while the read is in flight. */
    maps: UserMapRead[] | undefined;
    /** Why the maps read failed. */
    mapsError?: unknown;
    /** Set when the maps read failed: retries it. */
    retryMaps?: () => void;
    filterSlot?: ReactNode;
    metadata: DisciplineMetadata;
  };
  /**
   * The overview's most-played characters (8b addition). `characters` carry their game record and one career-best
   * `record`, but no per-stat best records.
   */
  topCharacters: {
    characters: CharacterSummary[];
    userSlug: string;
    metadata: DisciplineMetadata;
  };
  /** Under the overview's role split: one signature character per listed rated-dimension role code (8b addition). */
  roleSignatures: {
    characters: CharacterSummary[];
    roles: string[];
    metadata: DisciplineMetadata;
  };
  /** An extra cell of a tournament (or league) dossier's summary strip, over the player's entries and their runs (8b
   *  addition). */
  tournamentSummary: { entries: UserTournamentEntry[]; metadata: DisciplineMetadata };
  /**
   * The lobby-rank tiles of the overview's tournament card (slice 11): the game's own selection, order and
   * presentation of the ranked tournament `stats` (keyed by stat code); `onOpen` opens the lobby leaderboard of one.
   */
  lobbyRankTiles: {
    stats: Record<string, UserTournamentStat | undefined>;
    onOpen: (stat: string, label: string) => void;
    metadata: DisciplineMetadata;
  };
  /**
   * The character comparison (`/users/heroes-compare`), 8b fix amendment: the host owns the browsed game, the
   * checked character (`undefined` until one is picked and found in that game) and the tournament scope, whose picker
   * it passes as `filterSlot`; the module reads that character's leaderboard itself (its wire and column catalog are
   * the module's) and draws the board, sample floor included. A game without a renderer gets the host's explicit
   * "not available" state and no read.
   */
  characterCompare: CharacterCompareProps & { filterSlot?: ReactNode };
  /** The line under the character's name on the same page: how many play it, off the read the board is drawn from. */
  characterFacts: CharacterCompareProps;
  /**
   * The profile's game-career tab (a game that collects its players' career from the game itself): the host passes the
   * player and the stats scope of the tournament side; the module reads and draws the rest.
   */
  careerTab: { userId: number; scope: StatsScope; metadata: DisciplineMetadata };
  sessionsTab: { userId: number; metadata: DisciplineMetadata };
  /** A compact career card on the overview; draws nothing without career data. */
  careerOverview: { userId: number; userSlug: string; metadata: DisciplineMetadata };
  matchStats: { match: MatchWithStats; metadata: DisciplineMetadata };
  /** `view`: `overview` compares the observed sides; `players` is the totals grouped by participation (8a amendment). */
  seriesStats: { matches: MatchWithStats[]; metadata: DisciplineMetadata; view: "overview" | "players" };
  matchRowBadge: { match: MatchWithUserStats; metadata: DisciplineMetadata };
  /** The characters one player (by global `userId`) played in a match; the pick/ban target board's previous-map list (8a addition). */
  matchCharacters: { match: MatchWithStats; userId: number | null; metadata: DisciplineMetadata };
  /**
   * One tournament's analytics board (slice 9 amendment): the host resolves the owner tournament, its workspace and
   * game metadata and the viewer's analytics permissions; the module reads its own analytics wire, owns the ranking
   * choice (`?algorithm=`) and renders the host's tournament hero through `hero`, so the page keeps one header.
   */
  analytics: {
    tournamentId: number;
    workspaceId: number;
    metadata: DisciplineMetadata;
    /** The tournament's own division grid, which every division here is a number on. */
    tournamentGrid: DivisionGridVersion | null | undefined;
    /** The viewer may read the permission-gated ML reads of the owner workspace. */
    canReadV2: boolean;
    /** The viewer may recalculate / edit analytics. */
    canUpdate: boolean;
    /** The viewer may update analytics in the owner workspace: the server sends the players' flags to nobody else. */
    canSeeFlags: boolean;
    /** The tournament has ended: its places 1–3 are medals (DESIGN.md §2). */
    ended: boolean;
    hero: (parts: AnalyticsHeroParts) => ReactNode;
  };
  nativeRankEditor: {
    ladder: NativeTier[];
    value: NativeRankRange | null;
    onChange(value: NativeRankRange | null): void;
    disabled?: boolean;
    /** Per ladder rank, the name of the division that already holds it (`null` = unlinked). Display only. */
    owners?: readonly (string | null)[];
    /** Accessible name of the division being edited. */
    label?: string;
  };
  rankHistory: {
    userId: number;
    axis: WorkspaceAxis;
    discipline: string;
    /** `false` inside a card that already frames the chart: no tiles or chart box of its own. */
    framed?: boolean;
  };
  /**
   * The room's character bans for one map (or the whole series when the pool is flat). Class order comes
   * from `metadata.discipline.character_classes`.
   */
  pregameCharacterBans: {
    encounterId: number;
    metadata: DisciplineMetadata;
    board: PregameCharacterBoard;
    /** The encounter's live seats: a column each, with the source team's logo when the read carried it. */
    teams: EncounterTeam[];
    /** The map is behind: a row of the series' record, with no lobby left to set up. */
    record?: boolean;
  };
};

export type DisciplineSlot = keyof SlotProps;

/**
 * Slot families. Each family has its own registry and module entrypoint, so a host reaches (and its i18n zone
 * ships) only the code of the slots it can render. A slot's owner adds it to exactly one family; never to a
 * catch-all one.
 */
export type RankSlot = "rankHistory";
export type ProfileSlot =
  | "characterPopover"
  | "characterStats"
  | "topCharacters"
  | "roleSignatures"
  | "tournamentSummary"
  | "lobbyRankTiles"
  | "characterCompare"
  | "characterFacts"
  | "careerTab"
  | "sessionsTab"
  | "careerOverview";
export type MatchSlot = "matchStats" | "seriesStats" | "matchRowBadge" | "matchCharacters";
export type PregameSlot = "pregameCharacterBans";
export type AdminSlot = "nativeRankEditor";
export type AnalyticsSlot = "analytics";

/** The cards of the player comparison (`users.compare.cards`). */
export type CompareCardKey = Exclude<keyof Messages["users"]["compare"]["cards"], "all" | "per10">;
/** Cards in order, each with its stat codes in reading order. */
export type CompareCardLayout = readonly (readonly [CompareCardKey, readonly string[]])[];

/** What a broadcast can tell of a player: it has a message of its own. */
export type CastStat = keyof Messages["cast"]["render"]["result"]["columns"];

/** The players of one finished map, as a broadcast tells them: each team in the order of the match page. */
export interface CastMapPlayers {
  columns: CastStat[];
  players: {
    id: number;
    /** The participation (`EncounterTeam.id`) he played for. */
    encounterTeamId: number;
    name: string;
    /** The hero he spent the most of the map on. */
    heroUrl: string | null;
    /** The site's own best player of the map. */
    best: boolean;
    /** What is said of him when he is the best one. */
    told: CastStat[];
    /** A stat with nothing to say about him is absent. */
    values: Partial<Record<CastStat, number>>;
  }[];
}

type WithoutLog<T> = T extends unknown ? Omit<T, "log"> : never;

export interface LiveLogEvent {
  /** Match time, in seconds. */
  time: number;
  report: WithoutLog<CastLiveReport>;
}

/** Reads the log of one map while the game is still writing it. */
export interface LiveLogReader {
  /** The map as the game names it. */
  readonly map: string | null;
  /** The map is over. */
  readonly finished: boolean;
  /** Match time of the last row. */
  readonly time: number;
  /** Both line-ups and the state; null until each side has a player. */
  readonly standing: (Pick<CastLiveReport, "team" | "opponents"> & { state: CastLiveState }) | null;
  /** The next piece of the file, cut anywhere. */
  push(text: string): LiveLogEvent[];
  /** The file has stopped growing: its end counts even if the game has not closed the last line. */
  settle(): LiveLogEvent[];
}

/** One module's lazy renderers for the slots of family `S`. */
export interface DisciplineUI<S extends DisciplineSlot = DisciplineSlot> {
  code: string;
  slots: Partial<{ [K in S]: LazyExoticComponent<ComponentType<SlotProps[K]>> }>;
}
