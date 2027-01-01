"use client";

import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { isCheckInKind } from "@/components/notifications/notification-kinds";
import { useTeamFailureToast } from "@/hooks/useTeamFailure";
import { cn } from "@/lib/utils";
import { authService } from "@/services/auth.service";
import registrationTeamService from "@/services/registration-team.service";
import registrationService from "@/services/registration.service";
import type { NotificationItem } from "@/types/notification.types";

/** What a resolved row says afterwards — also the message key under `notifications.actions`. */
export type ResolvedAction =
  | "checkedIn"
  | "accepted"
  | "declined"
  | "mergeRequested"
  | "mergeNeedsConfirmation"
  | "mergeDeclined";

interface NotificationActionsProps {
  item: NotificationItem;
  /** Lifted: the bell row and the floating card both outlive this component's mutation. */
  done: ResolvedAction | null;
  onResolved: (action: ResolvedAction) => void;
  /** Wrapper spacing — a row indents the buttons, the urgent card does not. */
  className?: string;
}

/**
 * The one-click answer a notification carries: a check-in, an invite to take
 * or refuse, or whether another profile is the reader's too. The ids travel in the payload (`tournament_id` and
 * `registration_node_id`, `invite_id`, `player_id`), so no action has to resolve anything first; a row missing its id
 * renders no buttons at all.
 */
export function NotificationActions({ item, done, onResolved, className }: NotificationActionsProps) {
  const t = useTranslations("notifications.actions");
  const tTeams = useTranslations("registrationTeams");
  const tCommon = useTranslations("common");
  // A toast, not a line in the row: the bell and the floating card can be gone before the answer.
  const failure = useTeamFailureToast();

  const tournamentId = item.payload.tournament_id;
  const inviteId = item.payload.invite_id;
  // A check-in kind names the node whose window is open; without it there is no entry to check in.
  const registrationNodeId = item.payload.registration_node_id;

  const checkIn = useMutation({
    mutationFn: () => registrationService.checkInMyRegistration(tournamentId as number, registrationNodeId as number),
    ...failure<void>(tCommon("checkInFailed"), () => registrationNodeId as number),
    onSuccess: () => onResolved("checkedIn")
  });
  const thisInvite = () => inviteId as number;
  const answerFailed = {
    accepted: failure(tTeams("offers.acceptFailed"), thisInvite),
    declined: failure(tTeams("accept.declineFailed"), thisInvite)
  };
  const answerInvite = useMutation({
    mutationFn: async (answer: "accepted" | "declined") => {
      if (answer === "accepted") await registrationTeamService.accept({ invite_id: inviteId as number });
      else await registrationTeamService.decline({ invite_id: inviteId as number });
      return answer;
    },
    meta: {
      suppressErrorToast: true,
      errorTitle: (answer: keyof typeof answerFailed) => answerFailed[answer].meta.errorTitle,
      errorRow: thisInvite
    },
    onSuccess: (answer) => onResolved(answer),
    onError: (error, answer) => answerFailed[answer].onError(error, answer)
  });

  const otherPlayerId = item.payload.player_id;
  const requestMerge = useMutation({
    mutationFn: () =>
      authService.requestPlayerMerge(
        otherPlayerId as number,
        item.kind === "profile.merge_confirm" ? item.id : undefined
      ),
    meta: { errorTitle: t("mergeFailed"), errorRow: () => otherPlayerId as number },
    onSuccess: ({ needs_confirmation }) => onResolved(needs_confirmation ? "mergeNeedsConfirmation" : "mergeRequested")
  });

  if (done) {
    return (
      <p
        className={cn(
          "flex items-center gap-1.5 text-caption font-semibold text-[color:var(--aqt-emerald)]",
          className
        )}
      >
        <Check className="size-3.5 shrink-0" aria-hidden />
        {t(done)}
      </p>
    );
  }

  const isCheckIn =
    isCheckInKind(item.kind) && typeof tournamentId === "number" && typeof registrationNodeId === "number";
  const isInvite = item.kind === "team_invite.received" && typeof inviteId === "number";
  const isDuplicate =
    (item.kind === "profile.duplicate" || item.kind === "profile.merge_confirm") && typeof otherPlayerId === "number";
  if (!isCheckIn && !isInvite && !isDuplicate) return null;

  const pending = checkIn.isPending || answerInvite.isPending;

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {isCheckIn ? (
        <Button
          size="sm"
          className="px-3"
          aria-busy={pending}
          disabled={pending}
          onClick={() => checkIn.mutate()}
        >
          {t(pending ? "working" : "checkIn")}
        </Button>
      ) : isDuplicate ? (
        <>
          <Button
            size="sm"
            className="px-3"
            aria-busy={requestMerge.isPending}
            disabled={requestMerge.isPending}
            onClick={() => requestMerge.mutate()}
          >
            {t("mergeYes")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="border-[color:var(--aqt-border-2)] px-3"
            disabled={requestMerge.isPending}
            onClick={() => onResolved("mergeDeclined")}
          >
            {t("mergeNo")}
          </Button>
        </>
      ) : (
        <>
          <Button
            size="sm"
            className="px-3"
            aria-busy={answerInvite.isPending && answerInvite.variables === "accepted"}
            disabled={pending}
            onClick={() => answerInvite.mutate("accepted")}
          >
            {t("accept")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="border-[color:var(--aqt-border-2)] px-3"
            aria-busy={answerInvite.isPending && answerInvite.variables === "declined"}
            disabled={pending}
            onClick={() => answerInvite.mutate("declined")}
          >
            {t("decline")}
          </Button>
        </>
      )}
    </div>
  );
}
