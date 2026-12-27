"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { PageStateCard } from "@/components/ui/page-state-card";
import type { SlotProps } from "@/disciplines/types";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { characterClass } from "@/lib/catalog/attrs";

import { defaultMinGames, parseMinGames, rankEntries, searchEntries } from "./board";
import HeroLeaderboardTable from "./HeroLeaderboardTable";
import { COL, NUM_COLUMNS, getLiveColumnKeys, getSignatureKey, type StatKey } from "./stat-columns";
import { useCharacterLeaderboard } from "./useCharacterLeaderboard";

/** Rows on screen at first, and how many each "show more" adds. */
const PAGE_SIZE = 25;
/** The board's own URL state; "Reset columns" drops all of it. */
const BOARD_PARAMS = [...Array.from({ length: NUM_COLUMNS }, (_, i) => `col${i}`), "sort", "dir"];

/**
 * Overwatch's character comparison board (the `characterCompare` slot): one table with the fixed per-10 column
 * catalog, the hero class's default columns, five user-picked columns and one shared sort, all kept in the URL
 * (`col0..4`, `sort`, `dir`, and the sample floor in `min_games`). Without `?sort=` the board is ordered by the class's
 * signature stat. The floor decides who is ranked; the name search narrows the rows without renumbering them. A
 * signed-in reader finds their own row over the first place.
 */
const CharacterCompare = (props: SlotProps["characterCompare"]) => {
  const { character, tournamentId, metadata, filterSlot } = props;
  const t = useTranslations("users.heroesCompare");
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useAuthProfile();
  const { rows, grids, divisionGrid, isLoading, error, refetch } = useCharacterLeaderboard(props);
  // A transient "find me" filter over the loaded board: local, not worth a history entry per keystroke.
  const [query, setQuery] = useState("");

  const updateParams = (updates: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) params.delete(key);
      else params.set(key, String(value));
    }
    router.replace(`${pathname}?${params.toString()}`);
  };

  const heroClass = characterClass(character);
  const defaultKeys = useMemo(() => getLiveColumnKeys(heroClass, rows), [heroClass, rows]);

  // Memoized so the table's per-column scales and its memoized rows stay
  // stable across renders that only change hover state.
  const columnKeys = useMemo<StatKey[]>(
    () =>
      Array.from({ length: NUM_COLUMNS }, (_, i) => {
        const v = searchParams.get(`col${i}`);
        return v && COL[v] ? v : (defaultKeys[i] ?? defaultKeys[0]);
      }),
    [searchParams, defaultKeys]
  );

  // A single active column drives the shared row order of the whole board: `?sort=`, else the column showing the
  // class's signature stat; damage for a hero without one (or a reader who swapped it out), else the first column.
  const sortParam = searchParams.get("sort");
  const rawSortIndex = sortParam === null ? Number.NaN : Number(sortParam);
  const sortIndex =
    Number.isInteger(rawSortIndex) && rawSortIndex >= 0 && rawSortIndex < NUM_COLUMNS
      ? rawSortIndex
      : ([getSignatureKey(heroClass), "per10_damage"].map((key) => columnKeys.indexOf(key)).find((index) => index >= 0) ?? 0);

  const dirParam = searchParams.get("dir");
  const naturalDir = (key: StatKey) => ((COL[key]?.ascending ?? false) ? "asc" : "desc");
  const sortDir: "asc" | "desc" = dirParam === "asc" || dirParam === "desc" ? dirParam : naturalDir(columnKeys[sortIndex]);
  const sortDef = COL[columnKeys[sortIndex]];

  const naturalFloor = useMemo(() => defaultMinGames(rows, tournamentId), [rows, tournamentId]);
  const minGames = parseMinGames(searchParams.get("min_games")) ?? naturalFloor;

  const ranked = useMemo(() => rankEntries(rows, minGames, sortDef, sortDir), [rows, minGames, sortDef, sortDir]);
  const matches = useMemo(() => searchEntries(ranked, query), [ranked, query]);

  // Rows a reader asked to see last as long as the board they asked on: another hero, scope, floor or search
  // starts from the first page again; a re-sort keeps the depth.
  const boardKey = `${character?.id}|${tournamentId}|${minGames}|${query}`;
  const [shown, setShown] = useState({ boardKey, count: PAGE_SIZE });
  const count = shown.boardKey === boardKey ? shown.count : PAGE_SIZE;

  const handleColumnSelect = (colIndex: number, key: StatKey) => {
    // Swapping the stat the sorted column shows resets to that stat's natural direction.
    updateParams({ [`col${colIndex}`]: key, ...(colIndex === sortIndex ? { dir: naturalDir(key) } : {}) });
  };

  const handleSortChange = (colIndex: number) => {
    if (colIndex === sortIndex) {
      updateParams({ dir: sortDir === "asc" ? "desc" : "asc" });
      return;
    }
    updateParams({ sort: colIndex, dir: naturalDir(columnKeys[colIndex]) });
  };

  const ownIds = useMemo(() => new Set(user?.linkedPlayers.map((player) => player.playerId)), [user?.linkedPlayers]);
  const own = rows.find((row) => ownIds.has(row.user_id));
  const ownRank = ranked.find(({ entry }) => entry === own)?.rank ?? null;
  // Over the first place, unless that place is the reader's.
  const pinned = own && !query.trim() && ownRank !== 1 ? { entry: own, rank: ownRank } : null;

  const viewerId = own?.user_id ?? user?.primaryLinkedPlayer?.playerId;
  const compareHref = (userId: number) => {
    if (viewerId === undefined || !character) return null;
    const params = new URLSearchParams({
      discipline: metadata.discipline.code,
      scope: "hero",
      user_id: String(viewerId),
      target_user_id: String(userId),
      left_hero_id: String(character.id),
      right_hero_id: String(character.id)
    });
    if (tournamentId !== undefined) params.set("tournament_id", String(tournamentId));
    return `/users/compare?${params}`;
  };

  if (error && rows.length === 0) {
    return <PageStateCard state="error" error={error} onAction={refetch} />;
  }

  return (
    <HeroLeaderboardTable
      label={t("table.label", { name: character?.name ?? "" })}
      discipline={metadata.discipline.code}
      tournamentId={tournamentId}
      filterSlot={filterSlot}
      ranked={ranked}
      rows={matches.slice(0, count)}
      pinned={pinned}
      ownIds={ownIds}
      compareHref={compareHref}
      matchCount={matches.length}
      hiddenCount={rows.length - ranked.length}
      minGames={minGames}
      grids={grids}
      divisionGrid={divisionGrid}
      query={query}
      onQueryChange={setQuery}
      isLoading={isLoading}
      columnKeys={columnKeys}
      sortIndex={sortIndex}
      sortDir={sortDir}
      moreCount={Math.min(PAGE_SIZE, Math.max(matches.length - count, 0))}
      onMinGamesChange={(value) => updateParams({ min_games: value === naturalFloor ? undefined : value })}
      onColumnSelect={handleColumnSelect}
      onSortChange={handleSortChange}
      onResetColumns={
        BOARD_PARAMS.some((param) => searchParams.has(param))
          ? () => updateParams(Object.fromEntries(BOARD_PARAMS.map((param) => [param, undefined])))
          : undefined
      }
      onShowMore={() => setShown({ boardKey, count: count + PAGE_SIZE })}
    />
  );
};

export default CharacterCompare;
