import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ArrowDown } from "lucide-react";

import { LinkTabs } from "@/components/kit/LinkTabs";
import { OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { winrateColor } from "@/lib/colors";
import type { Formatter } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import { isTenantHost } from "@/lib/site/tenant-host";
import { cn } from "@/lib/utils";
import statisticsService from "@/services/statistics.service";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { PlayerLeaderboardRow, PlayerSort, SeasonLeaderboardRow } from "@/types/statistics.types";

import { PlayerCells } from "./PlayerCells";
import { PlayersNotFound, PlayersPagination, PlayersSearch } from "./PlayersControls";
import { SeasonRow } from "./SeasonRow";
import { boardHref, PER_PAGE, playersSortHref, type StatisticsParams, type StatisticsSearch } from "./statistics.model";
import { readSeason } from "./statistics.reads";

const TITLE_ID = "stats-players-title";

/** A dense data block: framed, and scrolling inside its own labelled region where it does not fit. */
const FRAME_CLASS =
  "overflow-x-auto rounded-[12px] border border-[color:var(--aqt-overlay-border)] bg-[color:var(--aqt-overlay-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]";
const HEAD_ROW_CLASS = "whitespace-nowrap border-[color:var(--aqt-overlay-border)]";
const NUMBER_HEAD_CLASS = "pl-3 pr-3 text-right font-medium lg:pl-8";
const NUMBER_CLASS = "aqt-tnum h-13 whitespace-nowrap py-0 pl-3 pr-3 text-right";
/** A phone keeps the figure the table is ranked by and the win rate. */
const WIDE_ONLY = "hidden sm:table-cell";

/** The all-time table's numeric columns, left to right; each sorts the table by itself. */
const COLUMNS = [
  { sort: "titles", label: "col.titles" },
  { sort: "tournaments", label: "col.tournaments" },
  { sort: "maps_won", label: "col.maps" },
  { sort: "winrate", label: "col.winrate" }
] as const satisfies readonly { sort: PlayerSort; label: string }[];

/** The asked page; past the end of a shorter table the last one, or the first where the server no longer counts there. */
async function readPage<T extends PaginatedResponse<unknown>>(read: (page: number) => Promise<T>, page: number): Promise<T> {
  const found = await read(page);
  return found.results.length === 0 && page > 1 ? read(Math.max(1, Math.ceil(found.total / PER_PAGE))) : found;
}

/**
 * Who is best, in one table: a season by points, or everything ever played by the chosen column. The rank is the
 * server's over the whole population, so a search shows each player's real place. Without a season to show there is
 * no choice of board.
 */
export async function PlayersSection({
  discipline,
  params,
  search
}: Readonly<{ discipline: string | null; params: StatisticsParams; search: StatisticsSearch }>) {
  const { query, sort } = params;
  const skipWorkspace = !(await isTenantHost());
  const readAllTime = () =>
    readPage(
      (page) => statisticsService.getPlayers(discipline, { sort, query, page, perPage: PER_PAGE }, { skipWorkspace }),
      params.page
    ).catch(() => null);
  const [t, tSeason, format, top, asked] = await Promise.all([
    getTranslations("statistics.players"),
    getTranslations("statistics.season"),
    getFormatter(),
    readSeason(discipline, params.year, "", 1).catch(() => null),
    params.board === "season"
      ? readPage((page) => readSeason(discipline, params.year, query, page), params.page).catch(() => null)
      : readAllTime()
  ]);

  const year = top && top.total > 0 ? top.year : null;
  const onSeason = year !== null && params.board === "season";
  const data = params.board === "season" && !onSeason ? await readAllTime() : asked;

  const section = (children: ReactNode, controls: ReactNode = null) => (
    <Section labelledBy={TITLE_ID}>
      <SectionHead
        title={t("title")}
        titleId={TITLE_ID}
        sub={!onSeason && sort === "winrate" ? t("subWinrate") : undefined}
      />
      <div className="mb-3 flex flex-wrap items-center gap-2 empty:hidden">
        {year === null ? null : (
          <LinkTabs
            variant="pill"
            ariaLabel={t("boards")}
            activeKey={onSeason ? "season" : "all"}
            items={[
              { key: "season", label: tSeason("title", { year }), href: boardHref("season", search) },
              { key: "all", label: t("allTime"), href: boardHref("all", search) }
            ]}
            scroll={false}
          />
        )}
        {controls}
      </div>
      {children}
    </Section>
  );

  if (data === null) return section(<OpenLoadError what={t("what")} dashed />);
  if (data.total === 0 && query === "") return section(<OpenEmptyRow>{t("empty")}</OpenEmptyRow>);
  const searchField = <PlayersSearch label={t("search")} placeholder={t("searchPlaceholder")} />;
  if (data.results.length === 0) {
    return section(
      <PlayersNotFound
        title={t("notFoundTitle")}
        description={t("notFound", { query })}
        actionLabel={t("resetSearch")}
      />,
      searchField
    );
  }

  return section(
    <>
      {onSeason ? null : (
        // A phone's table has no room for every column, so their sort links stand above it.
        <div className="mb-3 sm:hidden">
          <LinkTabs
            variant="pill"
            ariaLabel={t("sortBy")}
            activeKey={sort}
            items={COLUMNS.map((column) => ({
              key: column.sort,
              label: t(column.label),
              href: playersSortHref(column.sort, search)
            }))}
            scroll={false}
          />
        </div>
      )}
      <div role="group" aria-labelledby={TITLE_ID} tabIndex={0} className={FRAME_CLASS}>
        {onSeason ? (
          <SeasonTable rows={data.results as SeasonLeaderboardRow[]} />
        ) : (
          <AllTimeTable rows={data.results as PlayerLeaderboardRow[]} sort={sort} search={search} format={format} />
        )}
      </div>
      <PlayersPagination
        page={data.page}
        totalPages={Math.max(1, Math.ceil(data.total / PER_PAGE))}
        summary={t("total", { count: data.total })}
      />
    </>,
    searchField
  );
}

function PlayerHeads() {
  const t = useTranslations("statistics.players");
  return (
    <>
      <TableHead scope="col" className="w-14 pl-3.5 pr-2 font-medium">
        <span className="max-sm:sr-only">{t("col.rank")}</span>
      </TableHead>
      <TableHead scope="col" className="pl-0 pr-3 font-medium">
        {t("col.player")}
      </TableHead>
    </>
  );
}

function SeasonTable({ rows }: Readonly<{ rows: SeasonLeaderboardRow[] }>) {
  const t = useTranslations("statistics.season");
  const tPlayers = useTranslations("statistics.players");
  return (
    <Table wrapperClassName="overflow-visible">
      <TableHeader>
        <TableRow className={HEAD_ROW_CLASS}>
          <PlayerHeads />
          <TableHead scope="col" className={NUMBER_HEAD_CLASS}>
            {t("col.points")}
          </TableHead>
          {[tPlayers("col.tournaments"), tPlayers("col.titles"), t("col.podiums")].map((label) => (
            <TableHead key={label} scope="col" className={cn(NUMBER_HEAD_CLASS, WIDE_ONLY)}>
              {label}
            </TableHead>
          ))}
          <TableHead scope="col" className="w-12 pl-1 pr-3.5">
            <span className="sr-only">{t("col.counted")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <SeasonRow key={row.id} row={row} />
        ))}
      </TableBody>
    </Table>
  );
}

function AllTimeTable({
  rows,
  sort,
  search,
  format
}: Readonly<{ rows: PlayerLeaderboardRow[]; sort: PlayerSort; search: StatisticsSearch; format: Formatter }>) {
  const t = useTranslations("statistics.players");
  const shown = (column: PlayerSort) => (column === sort || column === "winrate" ? undefined : WIDE_ONLY);
  return (
    <Table wrapperClassName="overflow-visible">
      <TableHeader>
        <TableRow className={HEAD_ROW_CLASS}>
          <PlayerHeads />
          {COLUMNS.map((column) => {
            const active = column.sort === sort;
            return (
              <TableHead
                key={column.sort}
                scope="col"
                aria-sort={active ? "descending" : undefined}
                className={cn(NUMBER_HEAD_CLASS, "last:pr-3.5", shown(column.sort))}
              >
                <Link
                  href={playersSortHref(column.sort, search)}
                  scroll={false}
                  prefetch={false}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-sm transition-colors hover:text-[color:var(--aqt-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]",
                    active && "text-[color:var(--aqt-teal)]"
                  )}
                >
                  {active ? <ArrowDown aria-hidden className="size-3" /> : null}
                  {t(column.label)}
                </Link>
              </TableHead>
            );
          })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="border-[color:var(--aqt-overlay-border)]">
            <PlayerCells row={row} />
            <TableCell
              className={cn(
                NUMBER_CLASS,
                "font-semibold",
                row.titles === 0 && "font-normal text-[color:var(--aqt-fg-faint)]",
                shown("titles")
              )}
            >
              {format.number(row.titles)}
            </TableCell>
            <TableCell className={cn(NUMBER_CLASS, shown("tournaments"))}>{format.number(row.tournaments)}</TableCell>
            <TableCell
              className={cn(NUMBER_CLASS, "text-[color:var(--aqt-fg-muted)]", shown("maps_won"))}
              title={t("mapsRecord", { won: row.maps_won, lost: row.maps_lost })}
            >
              {format.number(row.maps_won)}–{format.number(row.maps_lost)}
            </TableCell>
            <TableCell
              className={cn(NUMBER_CLASS, "pr-3.5 font-semibold")}
              title={row.low_sample ? t("lowSample") : undefined}
              style={{
                color:
                  row.winrate === null ? "var(--aqt-fg-faint)" : winrateColor(row.winrate * 100, row.low_sample)
              }}
            >
              {row.winrate === null
                ? "—"
                : format.number(row.winrate, {
                    style: "percent",
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1
                  })}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PlayersSkeleton() {
  const t = useTranslations("statistics.players");
  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead title={t("title")} titleId={TITLE_ID} />
      <div aria-hidden>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-8 w-full sm:w-64" />
        </div>
        <div className={FRAME_CLASS}>
          <div className="h-10 border-b border-[color:var(--aqt-overlay-border)]" />
          {Array.from({ length: PER_PAGE }, (_, index) => (
            <div
              key={index}
              className="flex h-13 items-center gap-4 border-b border-[color:var(--aqt-overlay-border)] px-3.5 last:border-b-0"
            >
              <Skeleton className="h-5 w-7" />
              <Skeleton className="size-8 rounded-full" />
              <Skeleton className="h-4 w-full max-w-48" />
              <Skeleton className="ml-auto h-4 w-40 max-w-[40%]" />
            </div>
          ))}
        </div>
        <Skeleton className="mt-3 h-8 w-24" />
      </div>
    </Section>
  );
}
