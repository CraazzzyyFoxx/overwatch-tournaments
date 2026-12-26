"use client";

import { useState } from "react";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import registrationService from "@/services/registration.service";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Tournament } from "@/types/tournament.types";

/** The viewer's own withdrawal: whether its dialog is open, and the request behind it. */
export interface WithdrawFlow {
  open: boolean;
  setOpen: (open: boolean) => void;
  mutation: UseMutationResult<void, Error, void>;
}

export function useWithdraw(
  tournament: Pick<Tournament, "id" | "workspace_id">,
  node: TournamentFlowNode | null
): WithdrawFlow {
  const t = useTranslations();
  const queryClient = useQueryClient();
  // Opened for one entry, as in `useCheckIn`: it never moves on to withdraw another.
  const nodeId = node?.id ?? null;
  const [openFor, setOpenFor] = useState<number | null>(null);
  const open = nodeId !== null && openFor === nodeId;
  const setOpen = (next: boolean) => setOpenFor(next ? nodeId : null);
  const mutation = useMutation({
    meta: { errorTitle: t("common.withdrawFailed") },
    mutationFn: () => registrationService.withdrawMyRegistration(tournament.id, nodeId!),
    onSuccess: async () => {
      setOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registration(tournament.workspace_id, tournament.id)
        }),
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registrationsList(tournament.workspace_id, tournament.id)
        }),
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registrationForm(tournament.workspace_id, tournament.id)
        }),
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registrationTeams(tournament.workspace_id, tournament.id)
        })
      ]);
    }
  });
  return { open, setOpen, mutation };
}

export function WithdrawDialog({
  withdraw: { open, setOpen, mutation },
  cantCome = false
}: Readonly<{
  withdraw: WithdrawFlow;
  /** Worded for a player who answers check-in with "I can't make it". */
  cantCome?: boolean;
}>) {
  const t = useTranslations();
  const copy = cantCome
    ? {
        title: t("registration.nextStep.cantCome.title"),
        description: t("registration.nextStep.cantCome.description"),
        confirmLabel: t("registration.nextStep.cantCome.confirm")
      }
    : {
        title: t("common.withdrawReg"),
        description: t("common.withdrawDesc"),
        confirmLabel: t("common.confirmWithdraw")
      };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      intent={{
        ...copy,
        confirmLabel: mutation.isPending ? t("common.withdrawing") : copy.confirmLabel,
        tone: "danger"
      }}
      pending={mutation.isPending}
      onConfirm={() => mutation.mutate()}
    />
  );
}
