import Link from "next/link";
import { Trophy } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { hasPoolFormation } from "@/app/(site)/tournaments/[slug]/_views/participants.model";
import { OpenEmptyRow, OpenLoadError, Section } from "@/components/site/open-layout";
import { owtButton } from "@/components/site/owt-button";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { FactsRow, GLASS_CLASS, StageBar, tournamentFacts } from "@/components/tournaments/TournamentFacts";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { getFormatter } from "@/lib/datetime/server";
import { canonicalDisplay } from "@/lib/player";
import type { FinishedTournament } from "@/lib/tournament/finished";
import { listedRegistrationNode } from "@/lib/tournament/flow-nodes";
import { pictureOf } from "@/lib/tournament/picture";
import { stageProgress } from "@/lib/tournament/stage-progress";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import registrationService from "@/services/registration.service";
import tournamentService from "@/services/tournament.service";
import type { Tournament } from "@/types/tournament.types";
import type { WorkspaceListItem } from "@/types/workspace.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { homeFeed, isLive } from "./home-feed";
import { RoleIntake } from "./RoleIntake";

const TITLE_ID = "home-now-title";
/** Other active tournaments listed beside the feature. */
const MORE = 3;

/**
 * A picture card's hover and focus: a teal frame and a soft teal glow under it. One `:is()` variant so the two
 * states cannot drift apart. The community cards glow the same way.
 */
export const FEATURED_GLOW =
  "[&:is(:hover,:focus-visible)]:border-[color:color-mix(in_srgb,var(--aqt-teal)_65%,transparent)] [&:is(:hover,:focus-visible)]:shadow-[0_0_0_1px_color-mix(in_srgb,var(--aqt-teal)_25%,transparent),0_22px_44px_-22px_color-mix(in_srgb,var(--aqt-teal)_55%,transparent)]";

/**
 * The feed's opening: the tournament that matters now across the full width, with what there is to do about it.
 * While it registers, the roles it still needs; with nothing active, the last tournament and who won it. Other
 * active ones stand beside it.
 */
export async function NowOnPlatform() {
  const t = await getTranslations("home.now");
  const feed = await homeFeed().catch(() => null);
  const lead = feed?.active[0] ?? feed?.lead?.tournament;
  const more = feed?.active.slice(1, 1 + MORE) ?? [];

  return (
    <Section id="now" labelledBy={TITLE_ID}>
      {lead ? null : <h2 id={TITLE_ID} className="sr-only">{t("title")}</h2>}
      {feed === null ? (
        <OpenLoadError what={t("error")} dashed />
      ) : !lead ? (
        <OpenEmptyRow>{t("emptyBody")}</OpenEmptyRow>
      ) : (
        <div className={cn("grid gap-4", more.length > 0 && "xl:grid-cols-[minmax(0,1fr)_300px]")}>
          <Feature tournament={lead} winner={feed.lead?.winner ?? null} workspace={feed.workspaces.get(lead.workspace_id)} />
          {more.length > 0 ? (
            <ul className="grid gap-4 sm:grid-cols-3 xl:grid-cols-1">
              {more.map((tournament) => (
                <li key={tournament.id} className="flex">
                  <SmallCard tournament={tournament} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </Section>
  );
}

/** The one event of the page across its full width, with what there is to do about it. */
export async function Feature({
  tournament,
  winner,
  workspace
}: Readonly<{ tournament: Tournament; winner: FinishedTournament["winner"]; workspace: WorkspaceListItem | undefined }>) {
  const [t, format, picture] = await Promise.all([getTranslations(), getFormatter(), pictureOf(tournament)]);
  const status = displayStatus(tournament);
  const variant = getTournamentStatusMeta(status).variant;
  const registering = status === "registration";

  return (
    <article className="relative isolate flex min-h-[22rem] flex-col justify-end overflow-hidden rounded-2xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] lg:min-h-[25rem]">
      {picture ? (
        <Image src={picture} alt="" fill priority sizes="(min-width: 1440px) 1360px, 100vw" className="-z-10 select-none object-cover" />
      ) : null}
      {/* Readable lines over any artwork: from below on a phone, from the left on a wide card. */}
      <span
        aria-hidden
        className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] via-[color:color-mix(in_srgb,var(--aqt-bg)_84%,transparent)] via-70% to-transparent lg:bg-gradient-to-r lg:via-45% lg:via-[color:color-mix(in_srgb,var(--aqt-bg)_70%,transparent)] lg:to-88%"
      />
      <div className="grid gap-6 p-5 pt-28 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-end lg:p-8">
        <div className="flex min-w-0 flex-col items-start gap-3.5">
          {variant === "finished" ? null : (
            <span className={GLASS_CLASS}>
              <TournamentStatusPill status={variant}>{t(`common.statusBadge.${status}`)}</TournamentStatusPill>
            </span>
          )}
          {/* A long name breaks before it leaves the shade for the bright half of the picture. */}
          <div className="min-w-0 max-w-full lg:max-w-[40rem]">
            <h2 id={TITLE_ID} className="text-balance font-display text-display font-extrabold text-[color:var(--aqt-fg)] [overflow-wrap:anywhere]">
              <Link href={tournamentHref(tournament)} prefetch={false} className="after:absolute after:inset-0 after:rounded-2xl">
                {tournament.name}
              </Link>
            </h2>
            {workspace ? (
              <p className="mt-2.5 flex items-center gap-2 text-ui text-[color:var(--aqt-fg-muted)]">
                <WorkspaceAvatar workspace={workspace} size={24} />
                <span className="truncate">{workspace.name}</span>
              </p>
            ) : null}
          </div>
          {variant === "live" ? <StageBar stage={stageProgress(tournament, status, t)} /> : null}
          <FactsRow facts={tournamentFacts(tournament, t, format)} />
          <div className="relative z-10 mt-1 flex flex-wrap gap-2.5">
            {registering ? (
              <Link
                href={tournamentHref(tournament)}
                prefetch={false}
                aria-label={t("workspace.applyTo", { name: tournament.name })}
                className={owtButton({ variant: "primary", size: "md" })}
              >
                {t("workspace.apply")}
              </Link>
            ) : (
              <Link
                href={tournamentHref(tournament, "/bracket")}
                prefetch={false}
                className={owtButton({ variant: variant === "live" ? "primary" : "outline", size: "md" })}
              >
                {t("workspace.now.bracket")}
              </Link>
            )}
          </div>
        </div>
        {registering ? <Intake tournament={tournament} /> : winner ? <Champion winner={winner} /> : null}
      </div>
    </article>
  );
}

/** The roles a player pool still needs. Nothing to say, nothing drawn: a solo field has no roster shape to fill. */
async function Intake({ tournament }: Readonly<{ tournament: Tournament }>) {
  const node = listedRegistrationNode(tournament);
  if (!node || !hasPoolFormation(tournament)) return null;
  // shortcut: the whole list for its role counts, put the counts on the tournament read if a field grows past a few hundred
  const [overview, list] = await Promise.all([
    tournamentService.getPublicOverview(tournament.id),
    registrationService.listRegistrations(tournament.id, node.id)
  ]).catch(() => [null, null]);
  if (!overview?.roster_shape || !list?.role_counts) return null;
  return (
    <RoleIntake
      workspaceId={tournament.workspace_id}
      discipline={tournament.discipline}
      slots={overview.roster_shape.slots}
      counts={list.role_counts}
    />
  );
}

async function Champion({ winner }: Readonly<{ winner: NonNullable<FinishedTournament["winner"]> }>) {
  const t = await getTranslations("nav.app");
  return (
    <div className="rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-bg)_84%,transparent)] p-4 backdrop-blur-md">
      <p className="flex items-center gap-2 text-caption text-[color:var(--aqt-fg-muted)]">
        <Trophy aria-hidden className="size-4 text-[color:var(--aqt-medal-gold)]" />
        {t("champion")}
      </p>
      <p className="mt-1 truncate font-display text-headline font-extrabold">{winner.team}</p>
      {winner.players.length > 1 ? (
        <p className="mt-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
          {winner.players.map((name) => canonicalDisplay(name).name).join(", ")}
        </p>
      ) : null}
    </div>
  );
}

/** One more active tournament beside the feature. */
async function SmallCard({ tournament }: Readonly<{ tournament: Tournament }>) {
  const [t, format, picture] = await Promise.all([getTranslations(), getFormatter(), pictureOf(tournament)]);
  const variant = getTournamentStatusMeta(displayStatus(tournament)).variant;
  const facts = tournamentFacts(tournament, t, format);
  return (
    <Link
      href={tournamentHref(tournament)}
      prefetch={false}
      className={cn(
        "relative isolate flex min-h-[7.5rem] w-full flex-col justify-end gap-1 overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] p-3.5 transition-[border-color,box-shadow]",
        FEATURED_GLOW
      )}
    >
      {picture ? <Image src={picture} alt="" fill sizes="300px" className="-z-10 object-cover" /> : null}
      <span aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] to-transparent" />
      <span className={cn("text-label font-semibold", isLive(tournament) ? "text-[color:var(--aqt-status-live)]" : "text-[color:var(--aqt-status-upcoming)]")}>
        {t(`common.statusBadge.${displayStatus(tournament)}`)}
      </span>
      <b className="truncate font-display text-ui font-bold">{tournament.name}</b>
      <span className="truncate text-label text-[color:var(--aqt-fg-muted)]">
        {(variant === "live" ? facts.slice(1) : facts).map((fact) => fact.text).join(", ")}
      </span>
    </Link>
  );
}

export function NowSkeleton() {
  return <Skeleton className="h-[22rem] w-full rounded-2xl lg:h-[25rem]" />;
}
