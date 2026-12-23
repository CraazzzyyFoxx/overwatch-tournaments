import Link from "next/link";
import { Trophy } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { MoreLink, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { getFormatter } from "@/lib/datetime/server";
import { canonicalDisplay } from "@/lib/player";
import type { FinishedTournament } from "@/lib/tournament/finished";
import { pictureOf } from "@/lib/tournament/picture";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import type { WorkspaceListItem } from "@/types/workspace.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { homeFeed } from "./home-feed";

const TITLE_ID = "home-champions-title";
const CHAMPIONS_GRID = "grid grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-4";

/** The cards' grid: four in a row, or three across the same width where there are only three. In a phone's pairs the
    third would stand beside a hole, so it waits for the wider screen. */
export const championsGrid = (count: number) =>
  cn(CHAMPIONS_GRID, count === 3 && "max-lg:[&>:last-child]:hidden lg:grid-cols-3");

/** The last finished tournaments by who won them: the news of a finished tournament is its champion, not its dates. */
export async function Champions() {
  const t = await getTranslations("nav.app");
  const feed = await homeFeed().catch(() => null);
  if (feed?.champions?.length === 0) return null;
  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead
        title={t("champions")}
        titleId={TITLE_ID}
        aside={<MoreLink href="/tournaments">{t("allTournaments")}</MoreLink>}
      />
      {feed?.champions ? (
        <ul className={championsGrid(feed.champions.length)}>
          {feed.champions.map((row) => (
            <li key={row.tournament.id} className="min-w-0">
              <ChampionCard
                row={row}
                workspace={feed.workspaces.get(row.tournament.workspace_id)}
              />
            </li>
          ))}
        </ul>
      ) : (
        <OpenLoadError what={t("champions")} dashed />
      )}
    </Section>
  );
}

/** One finished tournament by its champion. A community's own page passes no `workspace`: every card is its own. */
export async function ChampionCard({
  row,
  workspace
}: Readonly<{ row: FinishedTournament; workspace: WorkspaceListItem | undefined }>) {
  const { tournament, winner } = row;
  const [format, picture] = await Promise.all([getFormatter(), pictureOf(tournament)]);
  const end = new Date(tournament.end_date);
  return (
    <Link
      href={tournamentHref(tournament)}
      prefetch={false}
      className="group block rounded-xl focus-visible:outline-offset-4"
    >
      <span className="relative isolate flex aspect-video items-end overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] p-3 transition-colors duration-300 group-hover:border-[color:color-mix(in_srgb,var(--aqt-medal-gold)_60%,transparent)] sm:p-4">
        {picture ? (
          <Image
            src={picture}
            alt=""
            fill
            sizes="(min-width: 1024px) 320px, 50vw"
            className="aqt-zoom -z-10 object-cover"
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] via-[color:color-mix(in_srgb,var(--aqt-bg)_66%,transparent)] via-55% to-transparent"
        />
        {winner ? (
          <span className="flex min-w-0 items-center gap-2">
            <Trophy aria-hidden className="size-5 shrink-0 text-[color:var(--aqt-medal-gold)]" />
            <b className="line-clamp-2 font-display text-heading font-extrabold leading-tight wrap-anywhere text-[color:var(--aqt-fg)] sm:text-title">
              {winner.team}
            </b>
          </span>
        ) : null}
      </span>
      <span className="mt-3 line-clamp-2 text-ui font-semibold wrap-anywhere text-[color:var(--aqt-fg)]">
        {tournament.name}
      </span>
      {winner ? (
        <span className="mt-0.5 block truncate text-caption text-[color:var(--aqt-fg-muted)] max-sm:hidden">
          {winner.players.map((name) => canonicalDisplay(name).name).join(", ")}
        </span>
      ) : null}
      <span className="mt-2 flex items-center gap-2 text-caption text-[color:var(--aqt-fg-dim)]">
        {workspace ? (
          <>
            <WorkspaceAvatar workspace={workspace} size={18} />
            <span className="truncate">{workspace.name}</span>
          </>
        ) : null}
        <time dateTime={end.toISOString()} className="ml-auto shrink-0">
          {format.dateTime(end, { day: "numeric", month: "short", timeZone: "UTC" })}
        </time>
      </span>
    </Link>
  );
}

export function ChampionsSkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="mb-4 h-6 w-52" />
      <div className={CHAMPIONS_GRID}>
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-60 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
