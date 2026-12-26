"use client";

import type { ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { Badge } from "@/components/ui/badge";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useNextStep, type ViewerNextStep } from "@/hooks/useNextStep";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { useFormatter } from "@/lib/datetime/client";
import { isEncounterLive } from "@/lib/encounter/status";
import type { NextStep } from "@/lib/tournament/next-step";
import { tournamentHref } from "@/lib/tournament/url";
import type { Encounter } from "@/types/encounter.types";
import type { StageSummary, Tournament } from "@/types/tournament.types";

import { CheckInDialog, useCheckIn } from "./CheckInDialog";
import { useWithdraw, WithdrawDialog } from "./WithdrawDialog";

/** What a step says; what to press beside it is the card's. */
function useStepCopy(stages: readonly StageSummary[]) {
  const t = useTranslations("registration.nextStep");
  const tBracket = useTranslations("bracket");
  const format = useFormatter();
  const roundLabel = useBracketRoundLabel();
  const now = useMinuteClock();

  // Only the viewer's own series are read here, too few to know the bracket's depth: the server names the finals.
  const roundOf = (encounter: Encounter) => {
    if (encounter.is_third_place) return tBracket("thirdPlace");
    if (encounter.is_final) {
      const stage = stages.find((item) => item.id === encounter.stage_id);
      return tBracket(stage?.stage_type === "double_elimination" ? "grandFinal" : "final");
    }
    return roundLabel(encounter.round, UNKNOWN_ROUND_SHAPE);
  };
  const dayAndTime = (value: string) =>
    format.dateTime(new Date(value), {
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit"
    });
  /** Today's deadline is an hour; the date would only bury it. */
  const deadline = (value: string) => {
    const day = (moment: number | Date) =>
      format.dateTime(moment, { day: "numeric", month: "numeric", year: "numeric" });
    const at = new Date(value);
    return now !== null && day(at) === day(now)
      ? format.dateTime(at, { hour: "2-digit", minute: "2-digit" })
      : dayAndTime(value);
  };

  return (step: NextStep): { title: string; note: string | null } => {
    switch (step.kind) {
      case "incomplete":
        return { title: t("incomplete.title"), note: step.reason || t("incomplete.note") };
      case "review":
      case "checkInMissed":
      case "noTeam":
        return { title: t(`${step.kind}.title`), note: t(`${step.kind}.note`) };
      case "approved": {
        const startsAt = step.checkIn?.startsAt;
        return {
          title: t("approved.title"),
          note: !step.checkIn
            ? t("waitStart")
            : startsAt
              ? t("approved.checkInAt", { time: dayAndTime(startsAt) })
              : t("approved.checkInLater")
        };
      }
      case "checkIn":
        return {
          title: step.endsAt
            ? t("checkIn.titleUntil", { time: deadline(step.endsAt) })
            : t("checkIn.title"),
          note: step.formsTeams ? t("checkIn.note") : null
        };
      case "waitingTeams":
        return {
          title: t("waitingTeams.title"),
          note: step.formsTeams ? t("waitingTeams.note") : t("waitStart")
        };
      case "team":
        return { title: t("team.title", { team: step.team.name }), note: t("team.note") };
      case "match":
        return {
          title: t("match.title", { team: step.team.name, opponent: step.opponent.name }),
          note: [
            roundOf(step.encounter),
            step.encounter.best_of ? `Bo${step.encounter.best_of}` : null
          ]
            .filter(Boolean)
            .join(", ")
        };
      case "waitingOpponent":
        return { title: t("waitingOpponent"), note: roundOf(step.encounter) };
      case "waitingRound":
        return {
          title: t(`waitingRound.${step.result}`, { score: step.score, opponent: step.opponent }),
          note: t("waitingRound.note")
        };
    }
  };
}

interface NextStepCardProps {
  next: ViewerNextStep;
  /** Says whose step it is: off the tournament's own pages. */
  named?: boolean;
}

/** What the tournament expects from the viewer now, and the button that does it. Nothing without a step. */
export function NextStepCard(props: Readonly<NextStepCardProps>) {
  // A dialog, its refusal and its request belong to one entry: another registration node starts them afresh.
  return <EntryStepCard key={`${props.next.tournament.id}:${props.next.node?.id}`} {...props} />;
}

function EntryStepCard({
  next: { tournament, node, step },
  named = false
}: Readonly<NextStepCardProps>) {
  const t = useTranslations("registration.nextStep");
  const copyOf = useStepCopy(tournament.stages);
  const checkIn = useCheckIn(tournament, node);
  const withdraw = useWithdraw(tournament, node);
  if (!step) return null;

  const { title, note } = copyOf(step);
  const Title = named ? "h3" : "h2";

  let actions: ReactNode = null;
  switch (step.kind) {
    case "review":
    case "incomplete":
    case "approved":
    case "checkInMissed":
      actions = (
        <Button asChild variant="outline">
          <HoverPrefetchLink href={tournamentHref(tournament, "/participants")}>
            {t("openEntry")}
          </HoverPrefetchLink>
        </Button>
      );
      break;
    case "checkIn": {
      const pending = checkIn.mutation.isPending || withdraw.mutation.isPending;
      actions = (
        <>
          <Button
            type="button"
            variant="positive"
            disabled={pending}
            onClick={() => checkIn.setOpen(true)}
          >
            <CheckCircle2 aria-hidden />
            {t("checkIn.action")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => withdraw.setOpen(true)}
          >
            {t("checkIn.cantCome")}
          </Button>
        </>
      );
      break;
    }
    case "team":
      actions = (
        <Button asChild variant="outline">
          <HoverPrefetchLink href={tournamentHref(tournament, "/teams")}>
            {t("team.action")}
          </HoverPrefetchLink>
        </Button>
      );
      break;
    case "match":
      actions = (
        <Button asChild>
          <HoverPrefetchLink href={tournamentHref(tournament, `/pregame/${step.encounter.id}`)}>
            {t("match.room")}
          </HoverPrefetchLink>
        </Button>
      );
      break;
  }

  return (
    <>
      <Card asChild className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 p-4 sm:p-5">
        <section aria-label={named ? `${t("label")}, ${tournament.name}` : t("label")}>
          <div className="min-w-0">
            {named ? (
              <HoverPrefetchLink
                href={tournamentHref(tournament)}
                className="mb-1 block text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere transition-colors hover:text-[color:var(--aqt-teal)]"
              >
                {tournament.name}
              </HoverPrefetchLink>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Title className="min-w-0 font-display text-heading font-bold wrap-anywhere">{title}</Title>
              {step.kind === "match" && isEncounterLive(step.encounter) ? (
                <Badge hue="var(--aqt-status-live)" size="sm">
                  {t("match.live")}
                </Badge>
              ) : null}
            </div>
            {note ? (
              <p className="mt-1 text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere">{note}</p>
            ) : null}
          </div>
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </section>
      </Card>
      <CheckInDialog checkIn={checkIn} />
      <WithdrawDialog withdraw={withdraw} cantCome />
    </>
  );
}

/** The card on the tournament's own Overview. */
export function TournamentNextStep({
  tournament,
  shows
}: Readonly<{
  tournament: Tournament;
  /** Leaves out the steps another block of the page already tells; without it, every step shows. */
  shows?: (kind: NextStep["kind"]) => boolean;
}>) {
  const next = useNextStep(tournament);
  return next.step && (shows?.(next.step.kind) ?? true) ? <NextStepCard next={next} /> : null;
}
