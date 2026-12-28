"use client";

import { useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { HandleLabel } from "@/components/HandleLabel";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Combobox, ComboboxCheck } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  poolRoleColumns,
  roleMarket,
  type PlayerFit,
  type QueueControls,
  type RoleMarket,
  type RoomSelection,
  type TeamView
} from "@/lib/draft/room-model";
import {
  allPlayerHeroes,
  DRAFT_POOL_TABS,
  type DraftPoolRoleFilter,
  type DraftPoolTab,
  type DraftPoolView,
  type DraftViewParams
} from "@/lib/draft/workspace-model";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { tint } from "@/lib/colors";
import { roleTint, showsRoles, slotCodeOrder, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import { cn } from "@/lib/utils";
import type { DraftBoard, DraftPick, DraftPickOptionsResponse, DraftPlayer, DraftRole } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { getHeroIconUrl } from "@/lib/player";

import { POOL_GRID, poolLayout, PoolRow } from "./pool/PoolRow";
import { SortHead } from "./SortHead";

interface PlayerPoolProps {
  board: DraftBoard;
  pool: DraftPoolView;
  viewParams: DraftViewParams;
  onViewParamsChange: (patch: Partial<DraftViewParams>) => void;
  teamViews: ReadonlyMap<number, TeamView>;
  /** Team the viewer selects for; null → read-only rows and no fit column. */
  actingTeam: TeamView | null;
  /** The acting team is the viewer's own, not one an organizer picks for. */
  actingIsMine: boolean;
  selection: RoomSelection | null;
  profileId: number | null;
  onSelect: (playerId: number, role: DraftRole) => void;
  onOpenProfile: (playerId: number) => void;
  /** Warms a player's card before a click opens it; `null` cancels. */
  onPrefetchCard: (userId: number | null) => void;
  queue: QueueControls | null;
  /** fitByPlayer for the acting team; null while unavailable. */
  fit: ReadonlyMap<number, PlayerFit> | null;
  /** Server safety for the current pick; only meaningful when `safetyRequired`. */
  options: DraftPickOptionsResponse | null;
  safetyRequired: boolean;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary: names, glyphs and colours of every role chip, column and market bar. */
  ontology: RoleOntology | null;
  headingId: string;
  /** px of bottom padding for the list so the floating layer never hides the last rows. */
  bottomInset: number;
}

interface Tile {
  key: DraftPoolRoleFilter;
  label: string;
  count: number;
  role: DraftRole | null;
  market?: RoleMarket;
}

/** A role as a filter and as a market: who is left on it against the seats still open for it. */
function RoleTile({
  tile,
  active,
  ontology,
  onPress,
  className
}: Readonly<{ tile: Tile; active: boolean; ontology: RoleOntology | null; onPress: () => void; className?: string }>) {
  const t = useTranslations("draftRedesign");
  const { market } = tile;
  const hue = tile.role ? roleTint(ontology, tile.role) : "var(--aqt-teal)";
  const supply = market ? market.primary + market.secondary : 0;
  const reach = market ? Math.max(market.openSlots, supply, 1) : 1;
  const barColor = market?.deficit ? "var(--aqt-rose)" : hue;
  // Shortage is a fact, not a hue: the title carries it in words, the colour only repeats it.
  const shortage = market?.deficit ? "deficit" : market?.tight ? "tight" : null;
  const title = market
    ? `${t("pool.market.title", {
        role: tile.label,
        open: market.openSlots,
        primary: market.primary,
        secondary: market.secondary
      })}${shortage ? ` ${t(`pool.market.${shortage}`)}` : ""}`
    : undefined;
  return (
    <RowButton
      aria-pressed={active}
      aria-label={t("pool.chip.aria", { label: tile.label, count: tile.count })}
      title={title ?? tile.label}
      onClick={onPress}
      className={cn(
        "relative flex h-10 w-auto min-w-0 flex-auto items-center gap-2 overflow-hidden whitespace-nowrap rounded-lg bg-[color:var(--aqt-overlay-3)] px-3 max-sm:h-11 max-sm:gap-1.5 max-sm:px-2",
        active && "ring-[1.5px] ring-inset ring-[color:var(--tile-hue)]",
        className
      )}
      style={{ "--tile-hue": hue, background: active ? tint(hue, 16) : undefined } as CSSProperties}
    >
      {tile.role && <PlayerRoleIcon role={tile.role} ontology={ontology} size={18} decorative />}
      <b className="text-ui font-semibold tabular-nums text-[color:var(--aqt-fg)]">{tile.count}</b>
      <span
        className={cn(
          "min-w-0 truncate text-caption tabular-nums",
          market?.deficit
            ? "text-[color:var(--aqt-rose-text)]"
            : market?.tight
              ? "text-[color:var(--aqt-amber)]"
              : "text-[color:var(--aqt-fg-muted)]"
        )}
      >
        {market ? (
          <>
            <span className="@max-[600px]/tiles:hidden">{t("pool.tile.slots", { count: market.openSlots })}</span>
            <span className="hidden @max-[600px]/tiles:inline">{t("pool.tile.slotsShort", { count: market.openSlots })}</span>
          </>
        ) : (
          tile.label
        )}
      </span>
      {market ? (
        <span aria-hidden className="absolute inset-x-0 bottom-0 flex h-[3px] bg-[color:var(--aqt-overlay-3)]">
          <span style={{ width: `${(market.primary / reach) * 100}%`, background: barColor }} />
          <span style={{ width: `${(market.secondary / reach) * 100}%`, background: tint(barColor, 45) }} />
        </span>
      ) : null}
    </RowButton>
  );
}

/** A finished draft as it happened: every pick in order, whom it brought, on what rating, to which team. */
function PickList({
  rows,
  picks,
  filtered,
  teamViews,
  profileId,
  divisionGrid,
  ontology,
  onOpenProfile
}: Readonly<{
  rows: readonly DraftPlayer[];
  picks: ReadonlyMap<number, DraftPick>;
  /** A filtered list has gaps, so it drops the round heads. */
  filtered: boolean;
  teamViews: ReadonlyMap<number, TeamView>;
  profileId: number | null;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  onOpenProfile: (playerId: number) => void;
}>) {
  const t = useTranslations("draftRedesign");
  const named = showsRoles(ontology);
  return (
    <ol aria-label={t("stage.results.picks")}>
      {rows.map((player, index) => {
        const pick = picks.get(player.id);
        const previous = index > 0 ? picks.get(rows[index - 1].id) : undefined;
        const opensRound = !filtered && pick != null && pick.round_no !== previous?.round_no;
        const team = player.drafted_by_team_id == null ? undefined : teamViews.get(player.drafted_by_team_id)?.team;
        const how = pick?.is_admin_override ? t("badge.override") : pick?.is_autopick ? t("badge.auto") : null;
        return (
          <li key={player.id}>
            {opensRound ? (
              <h3 className="border-b border-[color:var(--aqt-border)] px-4 pb-2 pt-4 text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
                {t("stage.round", { n: pick.round_no })}
              </h3>
            ) : null}
            <RowButton
              data-player-name={player.id}
              aria-current={profileId === player.id ? "true" : undefined}
              title={t("pool.row.open")}
              onClick={() => onOpenProfile(player.id)}
              // On a phone the team stands under the name: side by side both were cut to a letter.
              className="grid min-h-13 w-full grid-cols-[28px_20px_minmax(0,1fr)_72px] items-center gap-x-2.5 border-b border-[color:var(--aqt-border)] px-4 py-1.5 text-left sm:min-h-11 sm:grid-cols-[28px_20px_minmax(0,1.1fr)_72px_minmax(0,1fr)] sm:py-0"
            >
              <span className="text-caption tabular-nums text-[color:var(--aqt-fg-dim)] max-sm:row-span-2">
                {pick?.overall_no ?? "—"}
              </span>
              <span className="flex max-sm:row-span-2">
                {named && pick?.target_role ? (
                  <PlayerRoleIcon role={roleOf(pick.target_role)} ontology={ontology} size={18} />
                ) : null}
              </span>
              <span className="flex min-w-0 items-baseline gap-2">
                <PersonLabel display={player.display} tag="hidden" className="text-body font-semibold" />
                {how ? (
                  <span
                    title={pick?.is_admin_override ? t("teams.history.overrideTitle") : t("teams.history.autoTitle")}
                    className="shrink-0 text-label text-[color:var(--aqt-fg-dim)]"
                  >
                    {how}
                  </span>
                ) : null}
              </span>
              <RankCrest
                rank={pick?.target_rank_value ?? player.effective_rank}
                grid={divisionGrid}
                size={20}
                showValue
                className="text-caption text-[color:var(--aqt-fg-muted)] max-sm:row-span-2"
              />
              <HandleLabel
                handle={team?.name ?? t("unknownTeam")}
                className="text-body text-[color:var(--aqt-fg-muted)] max-sm:col-start-3 max-sm:row-start-2 max-sm:text-caption"
              />
            </RowButton>
          </li>
        );
      })}
    </ol>
  );
}

export function PlayerPool({
  board,
  pool,
  viewParams,
  onViewParamsChange,
  teamViews,
  actingTeam,
  actingIsMine,
  selection,
  profileId,
  onSelect,
  onOpenProfile,
  onPrefetchCard,
  queue,
  fit,
  options,
  safetyRequired,
  divisionGrid,
  ontology,
  headingId,
  bottomInset
}: Readonly<PlayerPoolProps>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  // A one-role game keeps its rank column (the cell is the pick) but no role chip, role strip or role head.
  const named = showsRoles(ontology);
  const [heroFilter, setHeroFilter] = useState<ReadonlySet<string>>(() => new Set());
  // Uncontrolled: the URL is written asynchronously, so an input bound to it
  // snaps back to the last committed query on every keystroke and eats both the
  // characters typed in between and every space (the URL keeps it trimmed).
  const searchRef = useRef<HTMLInputElement>(null);
  const { session } = board;
  const tab = viewParams.pool;
  const finished = session.status === "completed";
  const queueEditable = queue != null && !finished && session.status !== "cancelled";

  const columns = useMemo(
    () => poolRoleColumns(session.roster_shape, board.players, slotCodeOrder(ontology)),
    [session.roster_shape, board.players, ontology]
  );
  const market = useMemo(() => (named ? roleMarket(board, teamViews) : []), [named, board, teamViews]);
  const heroOptions = useMemo(() => {
    const seen = new Map<string, string | null>();
    for (const player of pool.filtered) {
      for (const hero of allPlayerHeroes(player)) {
        if (!seen.has(hero.slug)) seen.set(hero.slug, hero.imagePath);
      }
    }
    return [...seen]
      .map(([slug, imagePath]) => ({ slug, imagePath }))
      .sort((left, right) => left.slug.localeCompare(right.slug));
  }, [pool.filtered]);
  const matching = useMemo(
    () =>
      heroFilter.size === 0
        ? pool.filtered
        : pool.filtered.filter((player) => allPlayerHeroes(player).some((hero) => heroFilter.has(hero.slug))),
    [pool.filtered, heroFilter]
  );
  // Once the draft is over the list is its picks, in the order they were made.
  const pickByPlayer = useMemo(
    () =>
      new Map(
        board.picks.flatMap((pick) => (pick.picked_player_id == null ? [] : [[pick.picked_player_id, pick] as const]))
      ),
    [board.picks]
  );
  const rows = useMemo(() => {
    if (!finished) return matching;
    const order = (player: DraftPlayer) => pickByPlayer.get(player.id)?.overall_no ?? Number.MAX_SAFE_INTEGER;
    return [...matching].sort((left, right) => order(left) - order(right));
  }, [finished, matching, pickByPlayer]);

  const tabCounts: Record<DraftPoolTab, number> = {
    available: pool.available.length,
    shortlist: pool.shortlist.length,
    all: pool.all.length
  };
  const marketByRole = new Map(market.map((entry) => [entry.role, entry]));
  // "Who is left per role"; once the draft is over nobody is, and the tiles are plain filters. A second press lifts one.
  const needTile: Tile | null = actingTeam
    ? {
        key: "need",
        label: actingIsMine ? t("pool.tile.fits") : t("pool.chip.need", { team: actingTeam.team.name }),
        count: pool.needCount ?? 0,
        role: null
      }
    : null;
  const roleTiles: Tile[] = named
    ? columns.map((role) => ({
        key: role,
        label: slotLabel(role),
        count: finished
          ? board.picks.filter((pick) => pick.picked_player_id != null && roleOf(pick.target_role) === role).length
          : (pool.roleCounts[role] ?? 0),
        role,
        market: finished ? undefined : marketByRole.get(role)
      }))
    : [];
  const renderTile = (tile: Tile, className?: string) => (
    <RoleTile
      key={tile.key}
      tile={tile}
      active={viewParams.role === tile.key}
      ontology={ontology}
      onPress={() => onViewParamsChange({ role: viewParams.role === tile.key ? "all" : tile.key })}
      className={className}
    />
  );
  const layout = poolLayout(columns.length, actingTeam != null, queueEditable);
  // The captain's list keeps its own order: nothing there is sorted.
  const sortable = tab !== "shortlist";
  // Filtered to one role the list is sorted by the rating on it, so the arrow stands at that role.
  const sortedRole = columns.find((role) => role === viewParams.role) ?? null;
  // One role needs no head of its own: the rating's is it.
  const roleHeads = layout.columned && named && columns.length > 1;
  const filtersOn = viewParams.role !== "all" || viewParams.query !== "" || heroFilter.size > 0;
  const resetFilters = () => {
    setHeroFilter(new Set());
    if (searchRef.current) searchRef.current.value = "";
    onViewParamsChange({ role: "all", query: "" });
  };
  const toggleHero = (slug: string) =>
    setHeroFilter((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onViewParamsChange({ pool: value as DraftPoolTab })}
      asChild
    >
      <Card asChild className="flex min-w-0 flex-col overflow-clip xl:h-full">
        <section aria-labelledby={headingId}>
          <h2 id={headingId} className="sr-only">
            {t("pool.title")}
          </h2>
          <div className="flex flex-wrap items-center gap-x-3 border-b border-[color:var(--aqt-border)] px-4">
            <TabsList aria-label={t("pool.tabsLabel")} className="-ms-3 w-auto">
              {DRAFT_POOL_TABS.filter((entry) =>
                // A finished draft has nobody available and nothing left to queue: only everyone remains.
                finished ? entry === "all" : entry !== "shortlist" || queue != null
              ).map((entry) => (
                <TabsTrigger key={entry} value={entry} badge={tabCounts[entry]} className="h-12">
                  {finished ? t("stage.results.picks") : t(`pool.tab.${entry}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="ms-auto flex min-w-0 flex-[1_1_190px] items-center justify-end gap-1.5 py-2 xl:max-w-72">
              <SearchField
                ref={searchRef}
                label={t("pool.search")}
                defaultValue={viewParams.query}
                onChange={(event) => onViewParamsChange({ query: event.target.value })}
                placeholder={t("pool.search")}
                containerClassName="min-w-0 flex-1"
                className="max-sm:h-11"
              />
              {heroOptions.length > 0 ? (
                /* Uncontrolled: it stays open while heroes are toggled. */
                <Combobox
                  trigger={
                    <Button
                      type="button"
                      variant={heroFilter.size > 0 ? "accent" : "outline"}
                      size="sm"
                      className="shrink-0 max-sm:h-11"
                    >
                      {t("heroFilter")}
                      {heroFilter.size > 0 && <span className="tabular-nums">{heroFilter.size}</span>}
                    </Button>
                  }
                  align="end"
                  searchPlaceholder={t("heroFilter")}
                  emptyMessage={t("pool.heroEmpty")}
                  clear={
                    heroFilter.size > 0
                      ? { label: t("heroFilterClear"), value: "__clear__", onSelect: () => setHeroFilter(new Set()) }
                      : undefined
                  }
                >
                  <CommandGroup>
                    {heroOptions.map((hero) => (
                      <CommandItem key={hero.slug} value={hero.slug} onSelect={() => toggleHero(hero.slug)}>
                        <CatalogEntityImage
                          entity={{ name: hero.slug, image_path: getHeroIconUrl(hero.slug, hero.imagePath) }}
                          size={20}
                          decorative
                        />
                        <span className="min-w-0 flex-1 truncate capitalize">{hero.slug.replace(/-/g, " ")}</span>
                        {/* cmdk's aria-selected follows the highlighted row, not the
                            filter, so the filter state is spelled out. */}
                        {heroFilter.has(hero.slug) && <span className="sr-only">{t("heroFilterOn")}</span>}
                        <ComboboxCheck selected={heroFilter.has(hero.slug)} />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </Combobox>
              ) : null}
              {/* On a phone the roles keep their row to themselves. */}
              {needTile ? renderTile(needTile, "max-w-[45%] flex-none sm:hidden") : null}
            </div>
          </div>

          {needTile || roleTiles.length > 0 ? (
            <div
              className={cn(
                "@container/tiles border-b border-[color:var(--aqt-border)] px-4 py-3",
                roleTiles.length === 0 && "max-sm:hidden"
              )}
            >
              <div role="group" aria-label={t("pool.roleFilter")} className="flex flex-wrap gap-2 max-sm:gap-1.5">
                {needTile ? renderTile(needTile, "max-sm:hidden") : null}
                {roleTiles.map((tile) => renderTile(tile))}
              </div>
            </div>
          ) : null}

          <TabsContent
            value={tab}
            // `relative` keeps the rows' screen-reader text inside the box: unanchored it would stretch the page.
            className="@container/pool relative mt-0 min-h-0 flex-1 ring-offset-0 focus-visible:ring-inset focus-visible:ring-[color:var(--aqt-teal)] focus-visible:ring-offset-0 xl:scroll-pb-[var(--draft-layer-h,0px)] xl:overflow-y-auto"
            style={{ ...layout.vars, paddingBottom: bottomInset }}
          >
            {finished || rows.length === 0 ? null : (
              <div
                data-pinned=""
                className={cn(
                  POOL_GRID,
                  "sticky top-[var(--draft-tabs-h,0px)] z-10 min-h-10 items-center border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-4 text-caption text-[color:var(--aqt-fg-dim)]",
                  roleHeads && "@[540px]/pool:grid-rows-[22px_25px] @[540px]/pool:py-1"
                )}
              >
                {/* Each head stands on the left edge of its own values: the header reads the rows' grid. */}
                {sortable ? (
                  <SortHead
                    label={t("pool.col.player")}
                    active={viewParams.sort === "name"}
                    ascending
                    onPress={() => onViewParamsChange({ sort: "name" })}
                    className={cn("col-start-1 justify-self-start", roleHeads && "@[540px]/pool:row-start-2")}
                  />
                ) : (
                  <span className={cn("col-start-1", roleHeads && "@[540px]/pool:row-start-2")}>{t("pool.col.player")}</span>
                )}
                {layout.columned ? (
                  <span className={cn("hidden @[540px]/pool:col-start-2 @[540px]/pool:block", roleHeads && "@[540px]/pool:row-start-2")}>
                    {t("heroFilter")}
                  </span>
                ) : null}
                <span
                  className={cn(
                    "col-start-2 row-start-1 flex justify-end",
                    layout.columned && "@[540px]/pool:col-start-3 @[540px]/pool:col-end-[var(--pool-roles-end)] @[540px]/pool:ms-1.5 @[540px]/pool:justify-start",
                    roleHeads && "@[540px]/pool:me-3 @[540px]/pool:self-stretch @[540px]/pool:border-b @[540px]/pool:border-[color:var(--aqt-border-2)]"
                  )}
                >
                  {sortable ? (
                    <SortHead
                      label={t("rank")}
                      title={sortedRole && named ? t("pool.col.rankOn", { role: slotLabel(sortedRole) }) : t("pool.col.rankTitle")}
                      active={viewParams.sort === "rank"}
                      onPress={() => onViewParamsChange({ sort: "rank" })}
                    />
                  ) : (
                    t("rank")
                  )}
                </span>
                {roleHeads
                  ? columns.map((role, index) => (
                      <span
                        key={role}
                        className={cn(
                          // Centred over the 24px crest that opens every cell of the column.
                          "row-start-2 hidden h-full items-center ps-[9px] @[540px]/pool:flex",
                          sortedRole != null && sortedRole !== role && "opacity-50"
                        )}
                        style={{ gridColumnStart: 3 + index }}
                      >
                        <PlayerRoleIcon role={role} ontology={ontology} size={18} label={slotLabel(role)} />
                      </span>
                    ))
                  : null}
                {actingTeam ? (
                  <span
                    className={cn(
                      "col-start-3 row-start-1 text-right",
                      layout.columned && "@[540px]/pool:col-start-[var(--pool-fit)]",
                      roleHeads && "@[540px]/pool:row-start-2"
                    )}
                  >
                    {t("pool.col.fit")}
                  </span>
                ) : null}
              </div>
            )}

            {rows.length > 0 ? (
              finished ? (
                <PickList
                  rows={rows}
                  picks={pickByPlayer}
                  filtered={filtersOn}
                  teamViews={teamViews}
                  profileId={profileId}
                  divisionGrid={divisionGrid}
                  ontology={ontology}
                  onOpenProfile={onOpenProfile}
                />
              ) : (
                <div role="list" aria-label={t("pool.title")}>
                  {rows.map((player) => (
                    <PoolRow
                      key={player.id}
                      player={player}
                      columns={columns}
                      columned={layout.columned}
                      tab={tab}
                      roleFilter={viewParams.role}
                      teamViews={teamViews}
                      actingTeam={actingTeam}
                      selectedRole={selection?.playerId === player.id ? selection.role : null}
                      isProfile={profileId === player.id}
                      fit={fit?.get(player.id)}
                      queue={queue}
                      queueEditable={queueEditable}
                      options={options}
                      safetyRequired={safetyRequired}
                      divisionGrid={divisionGrid}
                      ontology={ontology}
                      idPrefix={headingId}
                      onSelect={onSelect}
                      onOpenProfile={onOpenProfile}
                      onPrefetchCard={onPrefetchCard}
                    />
                  ))}
                </div>
              )
            ) : (
              <PoolEmpty
                kind={
                  // A filter miss offers a reset; an exhausted list must not promise players that do not exist.
                  filtersOn && tabCounts[tab] > 0 ? "filtered" : tab === "shortlist" ? "shortlist" : "none"
                }
                onReset={resetFilters}
              />
            )}
          </TabsContent>
        </section>
      </Card>
    </Tabs>
  );
}

function PoolEmpty({ kind, onReset }: Readonly<{ kind: "filtered" | "shortlist" | "none"; onReset: () => void }>) {
  const t = useTranslations("draftRedesign");
  return (
    <div className="px-5 py-14 text-center">
      <p className="text-ui font-semibold">{t(`pool.empty.${kind}Title`)}</p>
      <p className="mt-1.5 text-body text-[color:var(--aqt-fg-muted)]">{t(`pool.empty.${kind}Text`)}</p>
      {kind === "filtered" && (
        <Button type="button" variant="outline" className="mt-4 min-h-10" onClick={onReset}>
          {t("resetFilters")}
        </Button>
      )}
    </div>
  );
}
