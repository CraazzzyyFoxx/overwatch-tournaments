import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { MoreLink, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { bracketRoundLabel } from "@/lib/bracket/round-name";
import { bracketRoundShape } from "@/lib/bracket/view";
import { duelSeats, isLobby } from "@/lib/encounter/seats";
import { getEncounterWinner } from "@/lib/encounter/status";
import { groupDisplayName } from "@/lib/tournament/group";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import encounterService from "@/services/encounter.service";
import type { Encounter } from "@/types/encounter.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { homeFeed, isLive } from "./home-feed";

const TITLE_ID = "home-results-title";
/** The deciding series on top, then the way to it. */
const ROWS = 9;

/**
 * How the last tournament was decided: its deepest series first, the final on top. Ordered by the bracket, not by
 * play date: logs are uploaded in one batch, so the "latest played" ten are any ten group matches.
 */
export async function RecentResults() {
  const t = await getTranslations();
  const feed = await homeFeed().catch(() => null);
  const live = feed?.active.find(isLive);
  const tournament = live ?? feed?.last;
  if (feed && !tournament) return null;

  const all = tournament
    ? await encounterService
        .getAll(1, "", tournament.id, -1, "id", "desc", tournament.workspace_id, {
          entities: ["stage", "stage_item", "teams"]
        })
        .then((page) => page.results.filter((encounter) => !isLobby(encounter)))
        .catch(() => null)
    : null;
  const rows = (all ?? [])
    .filter((encounter) => encounter.status === "completed")
    .sort(
      (left, right) => (right.stage?.order ?? 0) - (left.stage?.order ?? 0) || right.id - left.id
    )
    .slice(0, ROWS);
  if (all && rows.length === 0) return null;

  const stageOf = (encounter: Encounter) => {
    const rounds = (all ?? []).filter((other) => other.stage_id === encounter.stage_id);
    const { key, n } = bracketRoundLabel(
      encounter.round,
      bracketRoundShape(encounter.stage?.stage_type, rounds)
    );
    const round = n === undefined ? t(`bracket.${key}`) : t(`bracket.${key}`, { n: String(n) });
    const stage = encounter.stage_item?.name ?? encounter.stage?.name;
    return key === "round" && stage
      ? `${groupDisplayName(stage, t("common.group"))}, ${round}`
      : round;
  };

  return (
    <Section labelledBy={TITLE_ID} className="flex flex-col">
      <SectionHead
        title={
          tournament
            ? t(live ? "nav.app.resultsLive" : "nav.app.resultsDecided", { name: tournament.name })
            : t("nav.app.results")
        }
        titleId={TITLE_ID}
        aside={
          tournament ? (
            <MoreLink href={tournamentHref(tournament, "/bracket")}>
              {t("workspace.now.bracket")}
            </MoreLink>
          ) : null
        }
      />
      {all === null ? (
        <OpenLoadError what={t("nav.app.results")} dashed />
      ) : (
        <ul className="flex flex-1 flex-col overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
          {rows.map((encounter, index) => (
            <li
              key={encounter.id}
              className={cn(
                "flex flex-1 [&+&]:border-t [&+&]:border-[color:var(--aqt-overlay-border)]",
                index === 0 && "flex-[2]"
              )}
            >
              <SeriesLine
                encounter={encounter}
                stage={stageOf(encounter)}
                tbd={t("common.tbd")}
                lead={index === 0}
              />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Two teams around their score, the winner bright. The leading series is the same line, larger, its stage above it. */
function SeriesLine({
  encounter,
  stage,
  tbd,
  lead
}: Readonly<{ encounter: Encounter; stage: string; tbd: string; lead: boolean }>) {
  const [one, two] = duelSeats(encounter.teams);
  const winner = getEncounterWinner(encounter);
  const name = (won: boolean) =>
    cn(
      "line-clamp-2 leading-tight wrap-anywhere",
      won ? "font-semibold text-[color:var(--aqt-fg)]" : "text-[color:var(--aqt-fg-muted)]"
    );
  const score = (won: boolean) =>
    won ? "text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-fg-muted)]";
  return (
    <Link
      href={`/encounters/${encounter.id}`}
      prefetch={false}
      className={cn(
        "grid min-h-12 w-full grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1fr)] content-center items-center gap-x-3 px-4 py-2 text-body outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-2)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        lead
          ? "grid-cols-[minmax(0,1fr)_5rem_minmax(0,1fr)] gap-y-1.5 bg-[color:var(--aqt-overlay-2)] py-4 font-display text-heading sm:grid-cols-[8.5rem_minmax(0,1fr)_5rem_minmax(0,1fr)] md:text-title"
          : "sm:grid-cols-[8.5rem_minmax(0,1fr)_3.5rem_minmax(0,1fr)]"
      )}
    >
      <span
        className={cn(
          "col-span-3 text-center font-sans text-label leading-tight wrap-anywhere sm:col-span-1 sm:text-left sm:text-caption",
          lead
            ? "font-semibold text-[color:var(--aqt-medal-gold)]"
            : "text-[color:var(--aqt-fg-dim)]"
        )}
      >
        {stage}
      </span>
      <span className={cn(name(winner === 1), "text-right")}>{one?.name ?? tbd}</span>
      <span
        className={cn(
          "text-center font-display font-bold tabular-nums",
          lead ? "text-headline font-extrabold" : "text-ui"
        )}
      >
        <span className={score(winner === 1)}>{one?.score ?? 0}</span>
        <span className="mx-1 text-[color:var(--aqt-fg-faint)]">:</span>
        <span className={score(winner === 2)}>{two?.score ?? 0}</span>
      </span>
      <span className={name(winner === 2)}>{two?.name ?? tbd}</span>
    </Link>
  );
}

export function RecentResultsSkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="mb-4 h-6 w-52" />
      <Skeleton className="h-[31rem] w-full rounded-xl" />
    </div>
  );
}
