"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { useTranslations } from "next-intl";

import { PlayerAvatar } from "@/components/PlayerAvatar";
import { NextStepCard } from "@/components/registration/NextStepCard";
import { MoreLink, SectionHead } from "@/components/site/open-layout";
import { useActiveTournaments } from "@/components/site/SidebarNow";
import { useSidebar } from "@/components/ui/sidebar";
import { ResTag } from "@/components/match/cells";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useFavoritePlayers } from "@/hooks/useFavoritePlayers";
import { useNextSteps, type ViewerNextStep } from "@/hooks/useNextStep";
import { useFormatter } from "@/lib/datetime/client";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { duelSeats } from "@/lib/encounter/seats";
import { getEncounterWinner } from "@/lib/encounter/status";
import { getPlayerSlug, splitHandle } from "@/lib/player";
import { cn } from "@/lib/utils";
import encounterService from "@/services/encounter.service";
import type { Encounter } from "@/types/encounter.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { NewcomerPanel } from "./NewcomerPanel";

const LAST = 4;
const STEPS = 2;
const CELL_CLASS =
  "flex h-full min-w-0 flex-col px-4 py-3.5 outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-3)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:px-5";
const OPPONENT_CLASS =
  "mt-2 truncate font-display text-heading font-bold text-[color:var(--aqt-fg)]";
const NOTE_CLASS = "mt-0.5 truncate text-caption text-[color:var(--aqt-fg-dim)]";
const ENTITIES = ["tournament", "stage", "teams", "teams.players"];

/** A deadline first, then a match to be at; everything else can wait. */
const urgency = ({ step }: ViewerNextStep) =>
  step?.kind === "checkIn" ? 0 : step?.kind === "match" ? 1 : 2;

/**
 * The reader's own line in the feed. A guest has none: the sidebar asks them to sign in. `leadId` is the tournament
 * that opens the feed above it.
 */
export function MyPanel({ leadId }: Readonly<{ leadId: Promise<number | null> }>) {
  const { user, status } = useAuthProfile();
  if (status === "idle" || status === "loading")
    return <Skeleton className="h-36 w-full rounded-xl" />;
  return user ? (
    <MyMatches playerId={user.primaryLinkedPlayer?.playerId ?? null} leadId={leadId} />
  ) : null;
}

const mine = (status: "upcoming" | "completed", count: number) => () =>
  encounterService
    .getAll(
      1,
      "",
      null,
      count,
      status === "upcoming" ? "scheduled_at" : "played_at",
      status === "upcoming" ? "asc" : "desc",
      "all",
      {
        scope: "my_team",
        status,
        entities: ENTITIES
      }
    )
    .then((page) => page.results);

function MyMatches({
  playerId,
  leadId
}: Readonly<{ playerId: number | null; leadId: Promise<number | null> }>) {
  const t = useTranslations();
  const format = useFormatter();
  const { data: active, isPending: activePending } = useActiveTournaments();
  const checked = useNextSteps(active?.results ?? []);
  const steps = checked
    .filter((item) => item.step !== null)
    .sort((left, right) => urgency(left) - urgency(right))
    .slice(0, STEPS);
  // One more than the cards can take: the first match none of them shows.
  const next = useQuery({
    queryKey: encounterQueryKeys.mine("upcoming"),
    queryFn: mine("upcoming", STEPS + 1)
  });
  const last = useQuery({
    queryKey: encounterQueryKeys.mine("completed"),
    queryFn: mine("completed", LAST)
  });
  const shown = steps.flatMap(({ step }) => (step?.kind === "match" ? [step.encounter.id] : []));
  const upcoming = next.data?.find((encounter) => !shown.includes(encounter.id));

  /** The reader's seat, by their roster place; slot 1 when the rosters do not say. */
  const seats = (encounter: Encounter) => {
    const [one, two] = duelSeats(encounter.teams);
    const own = (seat: typeof one) =>
      (seat?.team?.players ?? []).some((player) => player.user_id === playerId);
    return own(two)
      ? { me: two, them: one, slot: 2 as const }
      : { me: one, them: two, slot: 1 as const };
  };

  const day = (value: string) =>
    format.dateTime(new Date(value), { day: "numeric", month: "short" });
  // Only answers count: a read that failed has not said "no matches", and the panel stays as it is.
  if (next.data?.length === 0 && last.data?.length === 0 && steps.length === 0) {
    if (activePending || checked.some((item) => item.reads === "pending"))
      return <Skeleton className="h-36 w-full rounded-xl" />;
    if (active && checked.every((item) => item.reads === "success"))
      return (
        <section aria-labelledby="home-mine-title">
          <SectionHead
            title={t("home.newcomer.title")}
            titleId="home-mine-title"
            aside={<Favourites />}
          />
          <Suspense fallback={<Skeleton className="h-36 w-full rounded-xl" />}>
            <NewcomerPanel tournaments={active.results} leadId={leadId} />
          </Suspense>
        </section>
      );
  }


  return (
    <section aria-labelledby="home-mine-title">
      <SectionHead
        title={t("nav.app.mine")}
        titleId="home-mine-title"
        aside={
          <span className="flex items-center gap-5">
            <Favourites />
            <MoreLink href="/encounters?scope=my_team">{t("nav.app.allMine")}</MoreLink>
          </span>
        }
      />
      {steps.length > 0 ? (
        <div className={cn("mb-4 grid gap-4", steps.length > 1 && "lg:grid-cols-2")}>
          {steps.map((item) => (
            <NextStepCard key={item.tournament.id} next={item} named />
          ))}
        </div>
      ) : null}
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-border)] lg:grid-cols-[minmax(0,1.5fr)_repeat(4,minmax(0,1fr))]">
        <li className="max-lg:col-span-2 bg-[color:color-mix(in_srgb,var(--aqt-teal)_9%,var(--aqt-card))]">
          {next.isPending ? (
            <Skeleton className="m-4 h-16" />
          ) : upcoming ? (
            <Link href={`/encounters/${upcoming.id}`} className={CELL_CLASS}>
              <span className="flex items-center gap-2 text-caption text-[color:var(--aqt-teal)]">
                <CalendarClock aria-hidden className="size-4" />
                {upcoming.scheduled_at
                  ? format.dateTime(new Date(upcoming.scheduled_at), {
                      weekday: "short",
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit"
                    })
                  : t("nav.app.nextMatch")}
              </span>
              <span className={OPPONENT_CLASS}>
                <span className="font-normal text-[color:var(--aqt-fg-muted)]">
                  {t("common.vs")}
                </span>{" "}
                {seats(upcoming).them?.name ?? t("nav.app.tbd")}
              </span>
              <span className={NOTE_CLASS}>
                {[upcoming.tournament?.name, upcoming.stage?.name].filter(Boolean).join(", ")}
              </span>
            </Link>
          ) : (
            <p className="flex h-full items-center px-4 py-3.5 text-body text-[color:var(--aqt-fg-muted)] md:px-5">
              {t(shown.length > 0 ? "nav.app.noOther" : "nav.app.noNext")}
            </p>
          )}
        </li>
        {/* Four cells always: an empty one keeps the panel closed for a player with fewer matches. */}
        {Array.from({ length: LAST }, (_, index) => {
          const encounter = last.data?.[index];
          if (!encounter) {
            return (
              <li key={index} className="bg-[color:var(--aqt-card)]">
                {last.isPending ? <Skeleton className="m-4 h-16" /> : null}
              </li>
            );
          }
          const { me, them, slot } = seats(encounter);
          const winner = getEncounterWinner(encounter);
          return (
            <li key={encounter.id} className="min-w-0 bg-[color:var(--aqt-card)]">
              <Link href={`/encounters/${encounter.id}`} className={CELL_CLASS}>
                <span className="flex items-center gap-2.5 font-display text-ui font-bold tabular-nums leading-none">
                  <ResTag kind={winner === null ? "d" : winner === slot ? "w" : "l"} />
                  {me?.score ?? 0}:{them?.score ?? 0}
                </span>
                <span className={OPPONENT_CLASS}>{them?.name ?? t("common.tbd")}</span>
                <span className={NOTE_CLASS}>
                  {[
                    encounter.tournament?.name,
                    encounter.played_at ? day(encounter.played_at) : null
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The followed players, only while the sidebar that lists them is folded to its rail (or absent, on a phone). */
function Favourites() {
  const t = useTranslations();
  const { state } = useSidebar();
  const { favoritePlayers } = useFavoritePlayers();
  if (favoritePlayers.length === 0) return null;
  return (
    <ul
      aria-label={t("nav.app.favorites")}
      className={cn("flex gap-1.5", state === "expanded" && "2xl:hidden")}
    >
      {favoritePlayers.slice(0, 5).map((player) => {
        const name = splitHandle(player.name).name;
        return (
          <li key={player.id}>
            <Link
              href={`/users/${getPlayerSlug(player.name)}`}
              aria-label={name}
              title={name}
              className="block rounded-full outline-hidden ring-[color:var(--aqt-teal)] hover:ring-2 focus-visible:ring-2"
            >
              <PlayerAvatar
                user={{ name: player.name, avatar_url: player.avatar_url ?? null }}
                size={28}
              />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
