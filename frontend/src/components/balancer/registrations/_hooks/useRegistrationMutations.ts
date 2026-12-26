"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslations } from "next-intl";

import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { settleAll } from "@/lib/settle-all";
import balancerAdminService from "@/services/balancer-admin.service";
import type {
  AdminRegistration,
  AdminRegistrationCreateInput,
  AdminRegistrationUpdateInput
} from "@/types/balancer-admin.types";

interface UseRegistrationMutationsInput {
  tournamentId: number | null;
  /** The registration node whose entries the screen edits; every write names it. */
  registrationNodeId: number | null;
  /** The row being edited, read at submit time by the update mutation. */
  editingRegistration: AdminRegistration | null;
  /** Dialogs the table owns and a successful write closes. */
  onCreated: () => void;
  onUpdated: () => void;
  onRejected: () => void;
  onDeleted: () => void;
}

/**
 * Every write this screen issues, plus the cache surgery that keeps one edited
 * row in sync without re-reading the whole pool.
 */
export function useRegistrationMutations({
  tournamentId,
  registrationNodeId,
  editingRegistration,
  onCreated,
  onUpdated,
  onRejected,
  onDeleted
}: UseRegistrationMutationsInput) {
  const queryClient = useQueryClient();
  const t = useTranslations("registrationsAdmin.mutations");
  const tActions = useTranslations("registrationsAdmin.actions");

  // Patch a single row across every cached filter variant. The PATCH endpoints
  // already return the fully-serialized registration, so we never need to
  // re-fetch the whole pool just to reflect one edit.
  const patchRegistrationInCache = useCallback(
    (row: AdminRegistration) => {
      queryClient.setQueriesData<AdminRegistration[]>(
        { queryKey: balancerQueryKeys.registrations(tournamentId, registrationNodeId) },
        // History is list-only enrichment: the write's response carries none, so keep the row's.
        (old) =>
          old
            ? old.map((r) =>
                r.id === row.id
                  ? { ...row, tournament_history: r.tournament_history, tournament_history_count: r.tournament_history_count }
                  : r
              )
            : old
      );
    },
    [queryClient, tournamentId, registrationNodeId]
  );

  const removeRegistrationFromCache = (registrationId: number) => {
    queryClient.setQueriesData<AdminRegistration[]>(
      { queryKey: balancerQueryKeys.registrations(tournamentId, registrationNodeId) },
      (old) => (old ? old.filter((r) => r.id !== registrationId) : old)
    );
  };

  // Fire-and-forget reconcile. NOT awaited, so the spinner/modal closes
  // immediately after the mutation itself resolves.
  const revalidateRegistrations = () => {
    void queryClient.invalidateQueries({
      queryKey: balancerQueryKeys.registrations(tournamentId, registrationNodeId)
    });
  };

  const createMutation = useMutation({
    mutationFn: (payload: AdminRegistrationCreateInput) =>
      balancerAdminService.createManualRegistration(tournamentId as number, registrationNodeId as number, payload),
    onSuccess: () => {
      onCreated();
      notify.success(t("created"));
      revalidateRegistrations();
    },
    // `RegistrationSchemaForm` shows a refusal: on the field it names, or by its own toast.
    meta: { suppressErrorToast: true }
  });

  const updateMutation = useMutation({
    mutationFn: (payload: AdminRegistrationUpdateInput) => {
      if (!editingRegistration) {
        throw new Error("No registration selected");
      }
      return balancerAdminService.updateRegistration(editingRegistration.id, editingRegistration.registration_node_id, payload);
    },
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      onUpdated();
      notify.success(t("updated"));
      revalidateRegistrations();
    },
    meta: { suppressErrorToast: true }
  });

  const approveMutation = useMutation({
    mutationFn: (registrationId: number) =>
      balancerAdminService.approveRegistration(registrationId, registrationNodeId as number),
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      notify.success(t("approved"));
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.approve"), errorRow: (registrationId: number) => registrationId }
  });

  const rejectMutation = useMutation({
    // The row's own node, as an edit sends: the page may have moved to another one under the open dialog.
    mutationFn: ({ registration, reason }: { registration: AdminRegistration; reason: string }) =>
      balancerAdminService.rejectRegistration(registration.id, registration.registration_node_id, reason),
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      onRejected();
      notify.success(t("rejected"));
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.reject"), errorRow: (registrationId: number) => registrationId }
  });

  const withdrawMutation = useMutation({
    mutationFn: (registrationId: number) =>
      balancerAdminService.withdrawRegistration(registrationId, registrationNodeId as number),
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      notify.success(t("withdrawn"));
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.withdraw"), errorRow: (registrationId: number) => registrationId }
  });

  const restoreMutation = useMutation({
    mutationFn: (registrationId: number) =>
      balancerAdminService.restoreRegistration(registrationId, registrationNodeId as number),
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      notify.success(t("restored"));
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.restore"), errorRow: (registrationId: number) => registrationId }
  });

  const deleteMutation = useMutation({
    mutationFn: (registrationId: number) => balancerAdminService.deleteRegistration(registrationId, registrationNodeId as number),
    onSuccess: (_, registrationId) => {
      removeRegistrationFromCache(registrationId);
      onDeleted();
      notify.success(t("deleted"));
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.delete"), errorRow: (registrationId: number) => registrationId }
  });

  const bulkApproveMutation = useMutation({
    mutationFn: (registrationIds: number[]) =>
      balancerAdminService.bulkApproveRegistrations(tournamentId as number, registrationNodeId as number, registrationIds),
    onSuccess: (result, registrationIds) => {
      notify.success(t("bulkApproved", { approved: result.approved, skipped: result.skipped }), {
        duration: 8000,
        action: {
          label: tActions("undo"),
          onClick: () => {
            // Only pending rows are selectable, so `pending` is the prior
            // status of every id in the batch.
            void settleAll(
              registrationIds.map((id) =>
                balancerAdminService.updateRegistration(id, registrationNodeId as number, { status: "pending" })
              )
            )
              .then(() => {
                revalidateRegistrations();
                notify.success(t("approvalUndone"));
              })
              .catch((error: unknown) => {
                // One request per player: some are back to pending already.
                revalidateRegistrations();
                notify.apiError(error, { title: t("failed.undoApprove") });
              });
          }
        }
      });
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.bulkApprove") }
  });

  const balancerInclusionMutation = useMutation({
    mutationFn: ({ registrationId, include }: { registrationId: number; include: boolean }) =>
      include
        ? balancerAdminService.includeInBalancer(registrationId, registrationNodeId as number)
        : balancerAdminService.setBalancerStatus(
            registrationId,
            registrationNodeId as number,
            "excluded",
            "manual_exclusion"
          ),
    onSuccess: (updated) => {
      patchRegistrationInCache(updated);
      notify.success(t("balancerUpdated"));
      revalidateRegistrations();
    },
    meta: {
      errorTitle: t("failed.balancer"),
      errorRow: ({ registrationId }: { registrationId: number }) => registrationId
    }
  });

  const checkInMutation = useMutation({
    mutationFn: ({ registrationId, checkedIn }: { registrationId: number; checkedIn: boolean }) =>
      balancerAdminService.checkInRegistration(registrationId, registrationNodeId as number, checkedIn),
    onSuccess: (updated, variables) => {
      patchRegistrationInCache(updated);
      notify.success(variables.checkedIn ? t("checkedIn") : t("checkInRemoved"));
      revalidateRegistrations();
    },
    meta: {
      errorTitle: ({ checkedIn }: { checkedIn: boolean }) => t(checkedIn ? "failed.checkIn" : "failed.checkInRemove"),
      errorRow: ({ registrationId }: { registrationId: number }) => registrationId
    }
  });

  const bulkAddToBalancerMutation = useMutation({
    // `previouslyExcluded` travels with the call because the undo needs the
    // pre-mutation inclusion state, which the refetched rows no longer carry.
    mutationFn: ({ ids }: { ids: number[]; previouslyExcluded: number[] }) =>
      balancerAdminService.bulkAddToBalancer(tournamentId as number, registrationNodeId as number, ids),
    onSuccess: (result, { previouslyExcluded }) => {
      notify.success(t("bulkAdded", { updated: result.updated, skipped: result.skipped }), {
        duration: 8000,
        action: {
          label: tActions("undo"),
          onClick: () => {
            void (previouslyExcluded.length > 0
              ? balancerAdminService.bulkSetBalancerStatus(tournamentId as number, registrationNodeId as number, {
                  registration_ids: previouslyExcluded,
                  balancer_status: "excluded",
                  exclude_reason: "manual_exclusion"
                })
              : Promise.resolve()
            )
              .then(() => {
                revalidateRegistrations();
                notify.success(t("balancerUndone"));
              })
              .catch((error: unknown) => notify.apiError(error, { title: t("failed.undoBalancer") }));
          }
        }
      });
      revalidateRegistrations();
    },
    meta: { errorTitle: t("failed.bulkAdd") }
  });

  return {
    patchRegistrationInCache,
    createMutation,
    updateMutation,
    approveMutation,
    rejectMutation,
    withdrawMutation,
    restoreMutation,
    deleteMutation,
    bulkApproveMutation,
    balancerInclusionMutation,
    checkInMutation,
    bulkAddToBalancerMutation
  };
}
