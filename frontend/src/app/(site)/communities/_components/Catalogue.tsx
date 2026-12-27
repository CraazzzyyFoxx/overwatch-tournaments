import { cache } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowRight, Plus, Trophy } from "lucide-react";

import { getFirstTournamentYear } from "@/app/(site)/workspace/_components/community.data";
import { communityLinks } from "@/lib/workspace/community-links";
import { OpenLoadError } from "@/components/site/open-layout";
import { FEATURED_GLOW } from "@/components/site/Stage";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { GLASS_CLASS } from "@/components/tournaments/TournamentFacts";
import Image from "@/components/ui/image";
import { GameMark } from "@/components/workspace/GameMark";
import { TrustedBadge } from "@/components/workspace/TrustedBadge";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { formatDateRange } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import {
  getActiveTournaments,
  getPublicCommunities,
  type PublicCommunity
} from "@/lib/site/public-data";
import { getFinishedTournaments, type FinishedTournament } from "@/lib/tournament/finished";
import { registrationClosesAt } from "@/lib/tournament/flow-nodes";
import { pictureOf } from "@/lib/tournament/picture";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import { cn } from "@/lib/utils";
import disciplineService from "@/services/discipline.service";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { Tournament } from "@/types/tournament.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

const GRID_CLASS = "grid gap-4 sm:grid-cols-[repeat(auto-fill,minmax(280px,1fr))]";
const CARD_CLASS = cn(
  "relative flex h-full flex-col overflow-hidden rounded-2xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] transition-[border-color,box-shadow] duration-200 focus-within:border-[color:var(--aqt-border-3)]",
  FEATURED_GLOW
);

export interface CommunityEntry extends PublicCommunity {
  /** What it has on now: a tournament being played first, else the nearest to start. */
  active: Tournament | null;
  last: FinishedTournament | null;
  since: number | null;
}

const isLive = (tournament: Tournament) =>
  getTournamentStatusMeta(displayStatus(tournament)).variant === "live";
/** Something on now, then whoever played last; a community that has not started closes the list. */
const recency = ({ active, last }: CommunityEntry) =>
  active
    ? isLive(active)
      ? 2e15
      : 1e15
    : last
      ? new Date(last.tournament.start_date).getTime()
      : 0;

/** Every public community with what it has on now or had last. The organizer page reads it from two sections. */
export const communityEntries = cache(async (): Promise<CommunityEntry[]> => {
  const [communities, active] = await Promise.all([getPublicCommunities(), getActiveTournaments()]);
  const entries = await Promise.all(
    communities.map(async (community): Promise<CommunityEntry> => {
      const workspaceId = community.workspace.id;
      const mine = active.results.filter((tournament) => tournament.workspace_id === workspaceId);
      // shortcut: two reads per community, put its last tournament on the directory read past a few dozen of them
      const [finished, since] = await Promise.all([
        getFinishedTournaments({ workspaceId, limit: 1 }).catch(() => []),
        getFirstTournamentYear(workspaceId).catch(() => null)
      ]);
      return {
        ...community,
        active: mine.find(isLive) ?? mine[0] ?? null,
        last: finished[0] ?? null,
        since
      };
    })
  );
  return entries.sort((left, right) => recency(right) - recency(left));
});

export async function Catalogue() {
  const [t, entries, games] = await Promise.all([
    getTranslations("home.directory"),
    communityEntries().catch(() => null),
    disciplineService.list("all").catch((): DisciplineDescriptor[] => [])
  ]);
  if (entries === null) return <OpenLoadError what={t("error")} dashed />;
  return (
    <ul className={GRID_CLASS}>
      {entries.map((entry) => (
        <li key={entry.workspace.id} className="min-w-0">
          <CommunityCard
            entry={entry}
            games={games.filter((game) => entry.workspace.disciplines_enabled.includes(game.code))}
          />
        </li>
      ))}
      <li className="min-w-0">
        <JoinCard />
      </li>
    </ul>
  );
}

/**
 * One community under its latest tournament's picture: how big it is, then the one thing happening there. The name's
 * link covers the card; its outside links stand above it.
 */
export async function CommunityCard({
  entry,
  games,
  heading: Heading = "h2"
}: Readonly<{
  entry: CommunityEntry;
  games: readonly DisciplineDescriptor[];
  /** `h3` where the cards stand under a section's title. */
  heading?: "h2" | "h3";
}>) {
  const { workspace, tournaments, players, active, last, since } = entry;
  const shown = active ?? last?.tournament ?? null;
  const [t, format, picture] = await Promise.all([
    getTranslations(),
    getFormatter(),
    shown ? pictureOf(shown) : null
  ]);
  const status = active ? displayStatus(active) : null;
  const closes = status === "registration" ? registrationClosesAt(active) : null;
  const links = communityLinks(workspace);
  const size = [
    tournaments ? t("nav.app.tournamentsCount", { count: tournaments }) : null,
    players ? t("tournamentsList.card.playersCount", { count: players }) : null,
    since === null ? null : t("workspace.since", { year: since }).toLowerCase()
  ].filter(Boolean);

  return (
    <article className={cn(CARD_CLASS, "group")}>
      <div className="relative aspect-[2/1] overflow-hidden bg-[color:var(--aqt-bg-2)]">
        {picture ? (
          <Image
            src={picture}
            alt=""
            fill
            sizes="(min-width: 640px) 420px, 100vw"
            className="aqt-zoom object-cover"
          />
        ) : workspace.icon_url ? (
          <Image
            src={workspace.icon_url}
            alt=""
            fill
            sizes="96px"
            className="scale-150 object-cover opacity-40 blur-2xl saturate-150"
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-[color:var(--aqt-card)] to-transparent to-60%"
        />
        {active && status ? (
          <span className={cn(GLASS_CLASS, "absolute right-3 top-3")}>
            <TournamentStatusPill status={getTournamentStatusMeta(status).variant}>
              {t(`common.statusBadge.${status}`)}
            </TournamentStatusPill>
          </span>
        ) : null}
      </div>
      <div className="relative -mt-9 flex flex-1 flex-col px-4 pb-4">
        <WorkspaceAvatar
          workspace={workspace}
          size={60}
          className="border-0 shadow-[0_0_0_4px_var(--aqt-card)]"
        />
        <Heading className="mt-3.5 flex min-w-0 items-center gap-1.5 font-display text-heading font-extrabold">
          <Link
            href={`/workspace/${workspace.slug}`}
            prefetch={false}
            className="truncate after:absolute after:inset-0 after:rounded-2xl"
          >
            {workspace.name}
          </Link>
          <TrustedBadge status={workspace.verification_status} />
        </Heading>
        <p className="mt-0.5 text-caption text-[color:var(--aqt-fg-muted)]">
          {size.length > 0 ? size.join(", ") : t("communities.none")}
        </p>

        {shown ? (
          <div className="mt-3.5 border-t border-[color:var(--aqt-border)] pt-3">
            <p className="text-pretty text-ui font-semibold">{shown.name}</p>
            <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
              {active ? (
                closes ? (
                  <span className="truncate">
                    {t("workspace.acceptingUntil")}{" "}
                    <time dateTime={closes}>
                      {format.dateTime(new Date(closes), {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                    </time>
                  </span>
                ) : (
                  <span className="truncate">
                    {formatDateRange(format, active.start_date, active.end_date)}
                  </span>
                )
              ) : (
                <>
                  {last?.winner ? (
                    <>
                      <Trophy
                        aria-label={t("nav.app.champion")}
                        role="img"
                        className="size-3.5 shrink-0 text-[color:var(--aqt-medal-gold)]"
                      />
                      <span className="truncate">{last.winner.team}</span>
                    </>
                  ) : null}
                  <time
                    dateTime={new Date(shown.end_date).toISOString()}
                    className="ml-auto shrink-0 text-[color:var(--aqt-fg-dim)]"
                  >
                    {format.dateTime(new Date(shown.end_date), {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                      timeZone: "UTC"
                    })}
                  </time>
                </>
              )}
            </p>
          </div>
        ) : null}

        <div className="mt-auto flex items-center justify-between gap-3 pt-4">
          <span className="flex items-center gap-2">
            {games.map((game) => (
              <GameMark key={game.code} discipline={game} size={18} />
            ))}
          </span>
          {links.length > 0 ? (
            <span className="relative z-10 flex items-center gap-1">
              {links.map((link) => (
                <a
                  key={link.key}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${workspace.name}, ${t(`workspace.links.${link.key}`)}`}
                  title={t(`workspace.links.${link.key}`)}
                  className="grid size-8 place-items-center rounded-lg opacity-70 transition-opacity hover:bg-[color:var(--aqt-overlay-3)] hover:opacity-100"
                >
                  <Image
                    src={link.img}
                    alt=""
                    width={16}
                    height={16}
                    className="size-4 object-contain"
                  />
                </a>
              ))}
            </span>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/** The place a new community takes. */
async function JoinCard() {
  const t = await getTranslations("home");
  return (
    <Link
      href="/get-workspace"
      prefetch={false}
      className={cn(
        CARD_CLASS,
        "border-dashed border-[color:var(--aqt-border-3)] bg-transparent px-4 pb-4 sm:pt-[calc(50%-2.25rem)] max-sm:pt-4"
      )}
    >
      {/* Where the other cards hold their mark: the slot is still empty. */}
      <span
        aria-hidden
        className="grid size-[60px] place-items-center rounded-2xl bg-[color:color-mix(in_srgb,var(--aqt-teal)_14%,transparent)] text-[color:var(--aqt-teal)]"
      >
        <Plus className="size-6" />
      </span>
      <b className="mt-3.5 font-display text-heading font-extrabold">{t("directory.cta.title")}</b>
      <span className="mt-0.5 text-caption text-[color:var(--aqt-fg-muted)]">
        {t("directory.cta.text")}
      </span>
      <span className="mt-auto inline-flex min-h-8 pt-4 items-center gap-1.5 text-caption font-semibold text-[color:var(--aqt-teal)]">
        {t("organizer.cta")}
        <ArrowRight aria-hidden className="size-3.5" />
      </span>
    </Link>
  );
}

export function CatalogueSkeleton() {
  return (
    <div aria-hidden className={GRID_CLASS}>
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-[340px] rounded-2xl" />
      ))}
    </div>
  );
}
