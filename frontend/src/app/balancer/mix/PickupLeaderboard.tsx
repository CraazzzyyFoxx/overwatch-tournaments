"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import PlayerName from "@/components/PlayerName";
import { formatRelative } from "@/components/kit/format-time";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import type { ResTagKind } from "@/components/match/cells";
import { FormStreak } from "@/components/profile/atoms";
import { NumbersReveal } from "@/components/site/NumbersReveal";
import { MoreLink, Section, SectionHead } from "@/components/site/open-layout";
import { PODIUM, Podium, PodiumRows } from "@/components/site/Podium";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { DataPagination } from "@craazzzyyfoxx/admin-kit/ui/data-pagination";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { PageStateCard } from "@/components/ui/page-state-card";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { LOW_SAMPLE_GAMES, winrateColor } from "@/lib/colors";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import { getPlayerSlug } from "@/lib/player";
import type { RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { MixOutcome } from "@/services/custom-game.service";

import {
  LEADERBOARD_MIN_GAMES,
  STATS_PERIODS,
  formatStreak,
  winsToPass,
  type RatedPlayer,
  type StatsPeriodKey
} from "./pickup-stats";

/** The podium and the rows under it. */
const SHOWN = 7;
/** The reader's own row between three above and three below. */
const NEAR = 7;
/** The reader's own row: the tint takes the faintest grey below AA, so it steps up there. */
const YOU_CLASS =
  "bg-[color:color-mix(in_srgb,var(--aqt-teal)_9%,transparent)] [--aqt-fg-dim:var(--aqt-fg-muted)] [--aqt-fg-faint:var(--aqt-fg-muted)]";
const TABLE_PAGE_SIZE = 50;
const RESULT: Record<MixOutcome, ResTagKind> = { win: "w", loss: "l", draw: "d" };

type BoardProps = {
  /** Eligible players (at least `LEADERBOARD_MIN_GAMES`), best first. */
  ranked: RatedPlayer[];
  /** The signed-in reader's own row, ranked or not; `null` when they have none. */
  viewer: RatedPlayer | null;
  loading: boolean;
  /** Why the matches could not be read; `null` when they were. */
  error: Error[] | null;
  onRetry: () => void;
  period: StatsPeriodKey;
  onPeriodChange: (period: StatsPeriodKey) => void;
  /** The board joins several communities. */
  allCommunities: boolean;
  /** The one game's roles; `null` across games, where nobody has one main role. */
  ontology: RoleOntology | null;
};

function PeriodToggle({
  period,
  onPeriodChange,
  className
}: Readonly<{ period: StatsPeriodKey; onPeriodChange: (period: StatsPeriodKey) => void; className?: string }>) {
  const t = useTranslations("mixes.leaderboard");
  return (
    <ToggleGroup
      variant="pill"
      size="sm"
      value={period}
      onValueChange={(value) => onPeriodChange(value as StatsPeriodKey)}
      aria-label={t("period")}
      className={className}
    >
      {STATS_PERIODS.map(({ key }) => (
        <ToggleGroupItem key={key} value={key} className="flex-1 whitespace-nowrap">
          {t(`periods.${key}`)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** The role with the most games: the one icon a row has room for. */
function mainRole(player: RatedPlayer): string | null {
  let best: string | null = null;
  let games = 0;
  for (const [role, tally] of Object.entries(player.byRole ?? {})) {
    if (tally.games > games) {
      best = role;
      games = tally.games;
    }
  }
  return best;
}

function RatedName({
  player,
  ontology,
  you
}: Readonly<{ player: RatedPlayer; ontology: RoleOntology | null; you: boolean }>) {
  const t = useTranslations("mixes.leaderboard");
  const role = ontology ? mainRole(player) : null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      {role ? <PlayerRoleIcon role={role} ontology={ontology} size={16} /> : null}
      <PlayerName display={player.display} className="text-body text-[color:var(--aqt-fg)]" />
      {you ? (
        <span className="shrink-0 text-caption font-semibold text-[color:var(--aqt-teal)]">{t("you")}</span>
      ) : null}
    </div>
  );
}

/** `12/18` reads as a record at a glance; a screen reader gets the two numbers named. */
function WinsOf({ player }: Readonly<{ player: RatedPlayer }>) {
  const t = useTranslations("mixes.leaderboard");
  const format = useFormatter();
  return (
    <>
      <span aria-hidden="true">
        <span className="font-semibold text-[color:var(--aqt-fg)]">{format.number(player.wins)}</span>
        <span className="text-[color:var(--aqt-fg-faint)]">/{format.number(player.games)}</span>
      </span>
      <span className="sr-only">{t("winsOf", { wins: player.wins, games: player.games })}</span>
    </>
  );
}

function WinRate({ player }: Readonly<{ player: RatedPlayer }>) {
  const t = useTranslations("mixes.leaderboard");
  const format = useFormatter();
  const low = player.games < LOW_SAMPLE_GAMES;
  return (
    <span
      title={low ? t("lowSample", { games: LOW_SAMPLE_GAMES }) : undefined}
      className="font-semibold tabular-nums"
      style={{ color: winrateColor(player.winRate * 100, low) }}
    >
      {formatPercent(format, player.winRate)}
    </span>
  );
}

function Form({ player, count }: Readonly<{ player: RatedPlayer; count: number }>) {
  if (player.form.length === 0) return null;
  return <FormStreak results={player.form.slice(0, count).map((outcome) => RESULT[outcome])} />;
}

function Streak({ player }: Readonly<{ player: RatedPlayer }>) {
  const t = useTranslations("mixes.leaderboard");
  const letter = useTranslations("tournamentDetail.result.letter");
  const label = formatStreak(player.streak, letter, player.streakOpen);
  if (!label) return null;
  const count = Math.abs(player.streak);
  return (
    <IconTooltip
      label={t(player.streak > 0 ? "winStreak" : "lossStreak", { count })}
      className={cn(
        "justify-end font-semibold tabular-nums",
        player.streak > 0 ? "text-[color:var(--aqt-emerald)]" : "text-[color:var(--aqt-rose)]"
      )}
    >
      <span aria-hidden="true">{label}</span>
    </IconTooltip>
  );
}

/** Why there is no board: it did not load, or nobody qualifies in the period. */
function BoardState({
  error,
  onRetry,
  period,
  onPeriodChange
}: Readonly<Pick<BoardProps, "error" | "onRetry" | "period" | "onPeriodChange">>) {
  const t = useTranslations("mixes.leaderboard");
  const common = useTranslations("common");
  if (error) {
    return (
      <PageStateCard
        state="error"
        title={t("errorTitle")}
        error={error}
        actionLabel={common("retry")}
        onAction={onRetry}
        className="border-0 bg-transparent px-4 py-10"
      />
    );
  }
  return (
    <PageStateCard
      state={period === "all" ? "empty" : "filtered-empty"}
      title={t("emptyTitle")}
      description={t("emptyDescription", { minGames: LEADERBOARD_MIN_GAMES })}
      actionLabel={t("allTime")}
      onAction={period === "all" ? undefined : () => onPeriodChange("all")}
      className="border-0 bg-transparent px-4 py-10"
    />
  );
}

/**
 * One ranked player as a line: the place, the name, the last five results and the record. The results give way to the
 * name where the card is narrow, whatever the window.
 */
function RankedLine({
  rank,
  player,
  you,
  ontology
}: Readonly<{ rank: number; player: RatedPlayer; you: boolean; ontology: RoleOntology | null }>) {
  return (
    <div className="@container">
      <div
        className={cn(
          "grid min-h-11 grid-cols-[1.625rem_minmax(0,1fr)_auto] items-center gap-3 rounded-[10px] px-2.5 @md:grid-cols-[1.625rem_minmax(0,1fr)_auto_3.5rem]",
          you && YOU_CLASS
        )}
      >
        <span className="text-center text-caption font-semibold tabular-nums text-[color:var(--aqt-fg-faint)]">{rank}</span>
        <RatedName player={player} ontology={ontology} you={you} />
        <span className="hidden @md:flex">
          <Form player={player} count={5} />
        </span>
        <span className="text-right text-body tabular-nums">
          <WinsOf player={player} />
        </span>
      </div>
    </div>
  );
}

/**
 * Who wins the most: the top three on the podium and the next four in rows. The whole board is one link away
 * (`fullHref`).
 */
export function MixLeaders({
  ranked,
  viewer,
  loading,
  error,
  onRetry,
  period,
  onPeriodChange,
  ontology,
  fullHref
}: Readonly<Omit<BoardProps, "allCommunities"> & { fullHref: string }>) {
  const t = useTranslations("mixes.leaderboard");
  const format = useFormatter();
  const id = useId();
  const podium = ranked.slice(0, PODIUM);
  const rows = ranked.slice(PODIUM, SHOWN);

  return (
    <Section labelledBy={id} className="flex min-w-0 flex-col">
      <SectionHead title={t("best")} titleId={id} aside={<MoreLink href={fullHref}>{t("full")}</MoreLink>} />
      <Card className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-4">
          <PeriodToggle period={period} onPeriodChange={onPeriodChange} />
          <p className="text-caption text-[color:var(--aqt-fg-dim)]">
            {t("rules", { minGames: LEADERBOARD_MIN_GAMES })}
          </p>
        </div>
        <p role="status" className="sr-only">
          {loading ? t("loading") : ""}
        </p>
        {loading ? (
          <div className="p-4">
            <Skeleton className="h-[30rem] w-full rounded-xl motion-reduce:animate-none" />
          </div>
        ) : podium.length > 0 ? (
          <NumbersReveal
            // The reveal holds on to the figures it found: another period's are another podium.
            key={podium.map((player) => `${player.key}:${player.wins}`).join()}
            className="flex flex-1 flex-col justify-end px-4 pb-2 pt-3"
          >
            <Podium
              low
              places={podium.map((player) => ({
                key: player.key,
                href: player.display.canonical ? `/users/${getPlayerSlug(player.display.canonical)}` : null,
                title: `${player.display.name}${player.display.tag ?? ""}`,
                name: player.display.name,
                tag: player.key === viewer?.key ? t("you") : null,
                note: t("winRateOf", { rate: formatPercent(format, player.winRate), games: player.games }),
                count: player.wins,
                shown: format.number(player.wins),
                unit: t("winsUnit", { count: player.wins })
              }))}
            />
            {rows.length > 0 ? (
              <PodiumRows>
                {rows.map((player, index) => (
                  <RankedLine
                    key={player.key}
                    rank={PODIUM + 1 + index}
                    player={player}
                    you={player.key === viewer?.key}
                    ontology={ontology}
                  />
                ))}
              </PodiumRows>
            ) : null}
          </NumbersReveal>
        ) : (
          <BoardState
            error={error}
            onRetry={onRetry}
            period={period}
            onPeriodChange={onPeriodChange}
          />
        )}
      </Card>
    </Section>
  );
}

/** The three steps into a mix, for whoever has not played one. */
const STEPS = ["signup", "teams", "rating"] as const;

/**
 * The reader in the mixes: their place, record and form, and the players around them when the podium's rows stop short
 * of them. Whoever has never played reads how to get in instead; a guest can sign in right there.
 */
export function MyMixes({
  ranked,
  viewer,
  loading,
  ontology,
  onAllTime,
  onSignIn
}: Readonly<
  Pick<BoardProps, "ranked" | "viewer" | "loading" | "ontology"> & {
    /** Set for a reader who has played, only not in the period on screen: goes back to all time. */
    onAllTime: (() => void) | null;
    /** Set for a guest: opens the sign-in. */
    onSignIn: (() => void) | null;
  }
>) {
  const t = useTranslations("mixes.me");
  const board = useTranslations("mixes.leaderboard");
  const id = useId();
  const pending = loading && onSignIn === null;

  return (
    <Section labelledBy={id} className="flex min-w-0 flex-col">
      <SectionHead
        title={t(pending || viewer || onAllTime ? "title" : "howTitle")}
        titleId={id}
        // As tall as the link in the head beside it, so the two cards start on one line.
        aside={<span aria-hidden className="h-8" />}
      />
      {pending ? (
        <Skeleton className="h-64 w-full flex-1 rounded-xl motion-reduce:animate-none" />
      ) : viewer ? (
        <MyRecord ranked={ranked} viewer={viewer} ontology={ontology} />
      ) : onAllTime ? (
        <Card className="flex flex-col items-start gap-3 p-5">
          <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("quiet")}</p>
          <Button variant="outline" size="sm" onClick={onAllTime}>
            {board("allTime")}
          </Button>
        </Card>
      ) : (
        <Card className="p-5">
          <ol className="grid gap-3.5">
            {STEPS.map((step, index) => (
              <li
                key={step}
                className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-3 text-body text-[color:var(--aqt-fg-muted)]"
              >
                <span
                  aria-hidden
                  className="grid size-7 place-items-center rounded-lg bg-[color:var(--aqt-overlay-4)] font-display text-caption font-bold text-[color:var(--aqt-fg)]"
                >
                  {index + 1}
                </span>
                <span className="pt-0.5">{t(`how.${step}`)}</span>
              </li>
            ))}
          </ol>
          {onSignIn ? (
            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button onClick={onSignIn}>{t("signIn")}</Button>
              <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("signInHint")}</p>
            </div>
          ) : null}
          <MoreLink href="/docs/players/mixes" className="mt-3">
            {t("guide")}
          </MoreLink>
        </Card>
      )}
    </Section>
  );
}

function MyRecord({
  ranked,
  viewer,
  ontology
}: Readonly<{ ranked: RatedPlayer[]; viewer: RatedPlayer; ontology: RoleOntology | null }>) {
  const t = useTranslations("mixes.me");
  const board = useTranslations("mixes.leaderboard");
  const letter = useTranslations("tournamentDetail.result.letter");
  const format = useFormatter();
  const rank = ranked.findIndex((player) => player.key === viewer.key) + 1;
  const above = rank > 1 ? ranked[rank - 2] : null;
  // At the foot of the board, whoever is above.
  const from = Math.max(0, Math.min(rank - 1 - Math.floor(NEAR / 2), ranked.length - NEAR));
  const near = rank > SHOWN ? ranked.slice(from, from + NEAR) : [];
  const streak = formatStreak(viewer.streak, letter, viewer.streakOpen);

  return (
    <Card className="flex min-w-0 flex-1 flex-col p-5">
      {rank > 0 ? (
        <p className="flex items-center gap-4">
          <b className="font-display text-display font-extrabold tabular-nums text-[color:var(--aqt-fg)]">
            {format.number(rank)}
          </b>
          <span className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("place", { total: ranked.length })}
            <br />
            {above ? t("next", { place: rank - 1, wins: winsToPass(viewer, above) }) : t("first")}
          </span>
        </p>
      ) : (
        <p className="text-body text-[color:var(--aqt-fg-muted)]">
          {board("unranked", { games: viewer.games, minGames: LEADERBOARD_MIN_GAMES })}
        </p>
      )}
      <dl className="mt-5 grid grid-cols-3 gap-3 border-y border-[color:var(--aqt-border)] py-3.5">
        <MyFact label={board("wins")}>{t("winsOf", { wins: viewer.wins, games: viewer.games })}</MyFact>
        <MyFact label={t("winRate")}>{formatPercent(format, viewer.winRate)}</MyFact>
        {streak ? (
          <MyFact
            label={board("streak")}
            className={viewer.streak > 0 ? "text-[color:var(--aqt-emerald)]" : "text-[color:var(--aqt-rose)]"}
          >
            {streak}
          </MyFact>
        ) : null}
      </dl>
      <h3 className="mb-2 mt-4 text-caption text-[color:var(--aqt-fg-muted)]">{t("form")}</h3>
      <Form player={viewer} count={10} />
      {near.length > 0 ? (
        <div className="mt-auto pt-5">
          <h3 className="mb-1.5 text-caption text-[color:var(--aqt-fg-muted)]">{t("near")}</h3>
          <ol start={from + 1} className="-mx-2.5">
            {near.map((player, index) => (
              <li key={player.key}>
                <RankedLine
                  rank={from + 1 + index}
                  player={player}
                  you={player.key === viewer.key}
                  ontology={ontology}
                />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </Card>
  );
}

function MyFact({ label, className, children }: Readonly<{ label: string; className?: string; children: ReactNode }>) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-[color:var(--aqt-fg-muted)]">{label}</dt>
      <dd className={cn("mt-0.5 font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]", className)}>
        {children}
      </dd>
    </div>
  );
}

/**
 * The whole board, for `?view=rating`: every ranked player with their form,
 * streak and last match, searchable by name and paged. The page's own `h1`
 * names it.
 */
export function PickupRatingTable({
  ranked,
  viewer,
  loading,
  error,
  onRetry,
  period,
  onPeriodChange,
  allCommunities,
  ontology
}: Readonly<BoardProps>) {
  const t = useTranslations("mixes.leaderboard");
  const format = useFormatter();
  const now = useMinuteClock();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const needle = search.trim().toLocaleLowerCase();
  const ranks = new Map(ranked.map((player, index) => [player.key, index + 1]));
  const shown = needle ? ranked.filter((player) => player.display.name.toLocaleLowerCase().includes(needle)) : ranked;
  const totalPages = Math.max(1, Math.ceil(shown.length / TABLE_PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const rows = shown.slice((current - 1) * TABLE_PAGE_SIZE, current * TABLE_PAGE_SIZE);

  let body: ReactNode;
  if (loading) {
    body = (
      <div aria-hidden="true" className="divide-y divide-[color:var(--aqt-border)]">
        {Array.from({ length: 10 }, (_, row) => (
          <div key={row} className="flex items-center gap-3 px-4 py-3">
            <Skeleton className="h-4 w-5 shrink-0 motion-reduce:animate-none" />
            <Skeleton className="h-4 flex-1 motion-reduce:animate-none" />
            <Skeleton className="h-4 w-16 shrink-0 motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    );
  } else if (error || ranked.length === 0) {
    body = <BoardState error={error} onRetry={onRetry} period={period} onPeriodChange={onPeriodChange} />;
  } else if (rows.length === 0) {
    body = (
      <PageStateCard
        state="filtered-empty"
        title={t("noResultsTitle")}
        description={t("noResultsDescription", { q: search.trim() })}
        actionLabel={t("clearSearch")}
        onAction={() => setSearch("")}
        className="border-0 bg-transparent px-4 py-10"
      />
    );
  } else {
    body = (
      <div role="region" aria-label={t("title")} tabIndex={0} className="overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]">
        <Table className="min-w-[34rem] border-collapse" wrapperClassName="overflow-visible">
          <caption className="sr-only">{t("ranking")}</caption>
          <TableHeader>
            <TableRow className="whitespace-nowrap">
              <TableHead scope="col" className="w-14 py-2.5 ps-4 pe-0 text-start">
                <span className="sr-only">{t("rank")}</span>
              </TableHead>
              <TableHead scope="col" className="px-0 py-2.5 text-start">
                {t("player")}
              </TableHead>
              <TableHead scope="col" className="hidden py-2.5 ps-3 pe-0 text-start lg:table-cell">
                {t("form")}
              </TableHead>
              <TableHead scope="col" className="w-20 py-2.5 text-end">
                {t("wins")}
              </TableHead>
              <TableHead scope="col" className="w-20 py-2.5 text-end">
                {t("winRate")}
              </TableHead>
              <TableHead scope="col" className="hidden w-20 py-2.5 text-end md:table-cell">
                {t("streak")}
              </TableHead>
              <TableHead scope="col" className="hidden w-32 py-2.5 pe-4 text-end md:table-cell">
                {t("lastPlayed")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((player) => {
              const you = player.key === viewer?.key;
              return (
                <TableRow
                  key={player.key}
                  className={cn("text-body", you && YOU_CLASS)}
                >
                  <TableCell className="py-3 ps-4 pe-0 text-caption tabular-nums text-[color:var(--aqt-fg-faint)]">
                    {String(ranks.get(player.key) ?? 0).padStart(2, "0")}
                  </TableCell>
                  <TableHead
                    scope="row"
                    className="min-w-0 max-w-[16rem] px-0 py-3 text-start text-body font-normal normal-case tracking-normal"
                  >
                    <RatedName player={player} ontology={ontology} you={you} />
                  </TableHead>
                  <TableCell className="hidden py-3 ps-3 pe-0 lg:table-cell">
                    <Form player={player} count={10} />
                  </TableCell>
                  <TableCell className="py-3 text-end tabular-nums">
                    <WinsOf player={player} />
                  </TableCell>
                  <TableCell className="py-3 text-end">
                    <WinRate player={player} />
                  </TableCell>
                  <TableCell className="hidden py-3 text-end md:table-cell">
                    <Streak player={player} />
                  </TableCell>
                  <TableCell
                    title={
                      player.lastPlayedAt
                        ? format.dateTime(new Date(player.lastPlayedAt), { dateStyle: "medium", timeStyle: "short" })
                        : undefined
                    }
                    className="hidden py-3 pe-4 text-end text-caption tabular-nums text-[color:var(--aqt-fg-dim)] md:table-cell"
                  >
                    {now !== null ? formatRelative(format, player.lastPlayedAt, now) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  }

  return (
    <Card asChild>
      <section aria-label={t("title")} className="w-full min-w-0">
        <div className="flex flex-col gap-3 border-b border-[color:var(--aqt-border)] px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between">
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t(allCommunities ? "rulesAll" : "rules", { minGames: LEADERBOARD_MIN_GAMES })}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {ranked.length > 0 ? (
              <SearchField
                label={t("search")}
                placeholder={t("searchPlaceholder")}
                value={search}
                onValueChange={(value) => {
                  setSearch(value);
                  setPage(1);
                }}
                containerClassName="w-full sm:w-56"
              />
            ) : null}
            <PeriodToggle period={period} onPeriodChange={onPeriodChange} />
          </div>
        </div>
        <p role="status" className="sr-only">
          {loading ? t("loading") : ""}
        </p>
        {body}
        {!loading && !error && totalPages > 1 ? (
          <DataPagination
            page={current}
            totalPages={totalPages}
            onPageChange={setPage}
            className="border-t border-[color:var(--aqt-border)] px-4 py-3"
          />
        ) : null}
      </section>
    </Card>
  );
}
