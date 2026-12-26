"use client";

import { useCallback, useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult
} from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/alert-dialog";
import { getApiErrorMessage } from "@/lib/api/error";
import { formatAdmissionRefusal } from "@/lib/registration/admission";
import { registrationNodeConfig } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { tournamentRegistrationFormQueryOptions } from "@/lib/tournament/registrations-query";
import registrationService from "@/services/registration.service";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Registration } from "@/types/registration.types";
import type { Tournament } from "@/types/tournament.types";

import CheckInSubscriptionProof from "./CheckInSubscriptionProof";

type EntryTournament = Pick<Tournament, "id" | "workspace_id">;

/** The viewer's own check-in: whether its dialog is open, and the request behind it. */
export interface CheckInFlow {
  tournament: EntryTournament;
  node: TournamentFlowNode | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  mutation: UseMutationResult<Registration, Error, void>;
}

export function useCheckIn(
  tournament: EntryTournament,
  node: TournamentFlowNode | null
): CheckInFlow {
  const queryClient = useQueryClient();
  const nodeId = node?.id ?? null;
  // Opened for one entry: when the viewer's node changes under the dialog, it closes rather than act on the other.
  const [openFor, setOpenFor] = useState<number | null>(null);
  const open = nodeId !== null && openFor === nodeId;
  const setOpen = useCallback((next: boolean) => setOpenFor(next ? nodeId : null), [nodeId]);
  const mutation = useMutation({
    // Said in the check-in dialog.
    meta: { suppressErrorToast: true },
    mutationFn: () => registrationService.checkInMyRegistration(tournament.id, nodeId!),
    onSuccess: (updated) => {
      setOpen(false);
      // The response IS the updated registration: write it into the cache
      // instead of refetching. The list refetch is fire-and-forget — our own
      // commit just invalidated the gateway entry, so awaiting it kept the
      // button spinning through the post-invalidation rebuild (and the WS
      // structure_changed event refreshes the list anyway).
      queryClient.setQueryData(
        tournamentQueryKeys.registration(
          tournament.workspace_id,
          tournament.id,
          updated.registration_node_id
        ),
        updated
      );
      void queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.registrationsList(tournament.workspace_id, tournament.id)
      });
      // The team panel counts who checked in, and off the tournament's pages no subscription refreshes it.
      void queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.registrationTeams(tournament.workspace_id, tournament.id)
      });
    }
  });
  return { tournament, node, open, setOpen, mutation };
}

export function CheckInDialog({
  checkIn: { tournament, node, open, setOpen, mutation }
}: Readonly<{ checkIn: CheckInFlow }>) {
  const t = useTranslations();
  const asksProof = open && registrationNodeConfig(node).require_subscription;
  const formQuery = useQuery({
    ...tournamentRegistrationFormQueryOptions(tournament),
    enabled: asksProof
  });

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // A stale refusal from the previous attempt must not greet the next one:
        // the whole point of the phrase field is that the answer changes.
        if (!next) mutation.reset();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("common.confirmCheckIn")}</AlertDialogTitle>
          <AlertDialogDescription>{t("common.checkInDesc")}</AlertDialogDescription>
        </AlertDialogHeader>
        {/* The subscription requirement is enforced by THIS action, so the last
            manual proof it accepts — the phrase from a subscriber-only post —
            belongs here and nowhere else. */}
        <CheckInSubscriptionProof
          tournamentId={tournament.id}
          requirement={formQuery.data?.subscription_requirement_json}
          registrationNodeId={node?.id ?? null}
          active={asksProof}
        />
        {mutation.isError && (
          <p role="alert" className="text-sm text-[color:var(--aqt-rose)]">
            {formatAdmissionRefusal(t, mutation.error) ??
              getApiErrorMessage(mutation.error, t("common.checkInFailed"))}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              mutation.mutate();
            }}
            disabled={mutation.isPending}
            variant="positive"
          >
            {mutation.isPending ? t("common.checkingIn") : t("common.checkIn")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
