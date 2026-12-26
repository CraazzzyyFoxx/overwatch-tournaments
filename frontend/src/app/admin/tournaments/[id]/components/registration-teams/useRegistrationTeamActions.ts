"use client";

import { useState } from "react";
import { useMutation, useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { translateRegistrationTeamError } from "@/lib/registration/team-errors";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { invalidateTournamentWorkspace } from "@/lib/tournament/workspace-query-keys";
import registrationTeamService from "@/services/registration-team.service";
import type {
  RegistrationTeam,
  RegistrationTeamExportResult
} from "@/types/registration-team.types";

/**
 * Every read and write the organizer's teams browser performs, in one place.
 *
 * The screen's writes all land on the same three caches, so the invalidation
 * belongs to the data layer rather than to each caller: a mutation added beside
 * the others cannot forget the public roster the way a hand-written
 * `invalidateQueries` in a click handler did.
 */

/** Both admin variants plus the public roster: a reject or an export changes
 *  every one of them, and the two admin flags are separate cache entries. */
function invalidateRegistrationTeams(
  queryClient: QueryClient,
  workspaceId: number,
  tournamentId: number,
  registrationNodeIds: readonly number[]
) {
  for (const registrationNodeId of registrationNodeIds) {
    for (const flag of [false, true]) {
      void queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.registrationTeamsAdmin(workspaceId, tournamentId, registrationNodeId, flag)
      });
    }
    void queryClient.invalidateQueries({
      queryKey: tournamentQueryKeys.registrationsList(workspaceId, tournamentId, registrationNodeId)
    });
    void queryClient.invalidateQueries({
      queryKey: tournamentQueryKeys.registrationTeams(workspaceId, tournamentId, registrationNodeId)
    });
  }
}

export interface RegistrationTeamActions {
  teams: RegistrationTeam[];
  unassignedPlayers: number;
  isFetching: boolean;
  error: unknown;
  refetch: () => void;
  /** The last refusal of the open dialog, in the organizer's language. */
  actionError: string | null;
  setActionError: (message: string | null) => void;
  /** The last export's report (added, replaced, skipped with reasons): kept on
   *  the page until dismissed, because a skipped team needs a fix, not a toast. */
  exportResult: RegistrationTeamExportResult | null;
  dismissExportResult: () => void;
  /** Any write in flight. One flag, because every control on the screen is
   *  disabled by any of them. */
  busy: boolean;
  isExporting: boolean;
  isRejecting: boolean;
  reject: (input: { teamId: number; withdrawMembers: boolean; reason: string }) => void;
  exportTeams: (teamIds: number[], onSuccess?: () => void) => void;
  revokeInvite: (input: { team: RegistrationTeam; inviteId: number }) => void;
  resetCap: (team: RegistrationTeam) => void;
  unlock: (team: RegistrationTeam) => void;
  setAdmission: (input: {
    team: RegistrationTeam;
    admission: "pending" | "accepted" | "waitlisted";
  }) => void;
  setNotes: (input: { team: RegistrationTeam; notes: string | null }) => void;
  isRenaming: boolean;
  rename: (input: { teamId: number; name: string }) => void;
  isPlacing: boolean;
  placeMember: (input: {
    teamId: number;
    registrationId: number;
    slot_code: string;
    is_substitute: boolean;
  }) => void;
  attachMember: (input: {
    teamId: number;
    handle: string;
    slot_code: string;
    is_substitute: boolean;
  }) => void;
  notesDraft: Record<number, string>;
  setNotesDraft: React.Dispatch<React.SetStateAction<Record<number, string>>>;
}

export function useRegistrationTeamActions({
  tournamentId,
  workspaceId,
  registrationNodeIds,
  formationNodeId,
  closeConfirm,
  closeRename,
  closePlace
}: Readonly<{
  tournamentId: number;
  workspaceId: number;
  /** Every registration node whose teams the screen lists. */
  registrationNodeIds: readonly number[];
  /** The formation node the export writes into. */
  formationNodeId: number | null;
  /** A confirmed action that succeeded has nothing left to ask. */
  closeConfirm: () => void;
  closeRename: () => void;
  closePlace: () => void;
}>): RegistrationTeamActions {
  const t = useTranslations("registrationTeams");
  // The team flows' own refusals, shared with the captain's pages; the describer words the rest.
  const tErr = useTranslations("registrationTeams.errors");
  const describeError = useDescribeError();
  const queryClient = useQueryClient();

  const [actionError, setActionError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<RegistrationTeamExportResult | null>(null);
  const [notesDraft, setNotesDraft] = useState<Record<number, string>>({});

  // One list per feeding registration node, merged; a team's writes name the team, so only the reads fan out.
  const teamsQuery = useQueries({
    queries: registrationNodeIds.map((nodeId) => ({
      queryKey: tournamentQueryKeys.registrationTeamsAdmin(workspaceId, tournamentId, nodeId, true),
      queryFn: () => registrationTeamService.listAdmin(tournamentId, nodeId, { includeTerminal: true })
    })),
    combine: (results) => ({
      teams: results.flatMap((result) => result.data?.items ?? []),
      unassigned: results.reduce((sum, result) => sum + (result.data?.unassigned_players ?? 0), 0),
      isFetching: results.some((result) => result.isFetching),
      error: results.find((result) => result.error)?.error ?? null,
      refetch: () => results.forEach((result) => void result.refetch())
    })
  });

  const invalidateTeams = () => {
    setActionError(null);
    invalidateRegistrationTeams(queryClient, workspaceId, tournamentId, registrationNodeIds);
  };

  // Shown in the dialog the act came from. The inspector's own acts toast: it can be closed or moved to another team
  // before the answer.
  const meta = { suppressErrorToast: true };
  const reportError = (error: unknown) =>
    setActionError(translateRegistrationTeamError(tErr, error, describeError(error).message));

  const rejectMutation = useMutation({
    meta,
    mutationFn: (input: { teamId: number; withdrawMembers: boolean; reason: string }) =>
      registrationTeamService.reject(tournamentId, input.teamId, {
        withdrawMembers: input.withdrawMembers,
        reason: input.reason
      }),
    onSuccess: () => {
      invalidateTeams();
      closeConfirm();
      notify.success(t("admin.rejectSuccess"));
    },
    onError: reportError
  });

  const exportMutation = useMutation({
    meta,
    mutationFn: (teamIds: number[]) => {
      if (formationNodeId === null) throw new Error("no formation node");
      return registrationTeamService.exportRegistered(tournamentId, formationNodeId, teamIds);
    },
    onSuccess: (result) => {
      invalidateTeams();
      // The export writes `tournament.team` rows, which the bracket and the
      // public pages read.
      invalidateTournamentWorkspace(queryClient, tournamentId, workspaceId);

      setExportResult(result);
      closeConfirm();
    },
    onError: reportError
  });

  /** A withdrawn invite leaves the live chips AND lands in the ledger as
   *  `revoked_by_organizer`; a cap reset moves the ledger's floor. Both reads go. */
  const invalidateTeamInvites = (teamId: number) => {
    invalidateTeams();
    void queryClient.invalidateQueries({
      queryKey: tournamentQueryKeys.registrationInviteHistory(workspaceId, teamId)
    });
  };

  const revokeInviteMutation = useMutation({
    meta: {
      errorTitle: ({ team }: { team: RegistrationTeam }) => t("admin.revokeInviteFailed", { team: team.name }),
      errorRow: ({ inviteId }: { inviteId: number }) => inviteId
    },
    mutationFn: (input: { team: RegistrationTeam; inviteId: number }) =>
      registrationTeamService.revokeInviteAdmin(tournamentId, input.inviteId),
    onSuccess: (_result, input) => {
      invalidateTeamInvites(input.team.id);
      notify.success(t("admin.revokeInviteSuccess"));
    }
  });

  /**
   * The escape hatch for the total invite cap, which counts every invite the
   * team ever created — so an invite/revoke cycle burns the ceiling on invites
   * nobody can see any more, and the refusal it produces used to name an
   * organizer intervention that no endpoint provided. This is that intervention.
   */
  const resetCapMutation = useMutation({
    meta,
    mutationFn: (team: RegistrationTeam) =>
      registrationTeamService.resetInviteCap(tournamentId, team.id),
    onSuccess: (_result, team) => {
      invalidateTeamInvites(team.id);
      closeConfirm();
      notify.success(t("admin.resetCapSuccess", { team: team.name }));
    },
    onError: reportError
  });

  const unlockMutation = useMutation({
    meta,
    mutationFn: (team: RegistrationTeam) =>
      registrationTeamService.unlockRoster(tournamentId, team.id),
    onSuccess: () => {
      invalidateTeams();
      closeConfirm();
      notify.success(t("admin.unlockSuccess"));
    },
    onError: reportError
  });

  const admissionMutation = useMutation({
    meta: {
      errorTitle: ({ team }: { team: RegistrationTeam }) => t("admin.admissionFailed", { team: team.name })
    },
    mutationFn: (input: { team: RegistrationTeam; admission: "pending" | "accepted" | "waitlisted" }) =>
      registrationTeamService.setAdmission(tournamentId, input.team.id, input.admission),
    onSuccess: () => {
      invalidateTeams();
      notify.success(t("admin.admissionSuccess"));
    }
  });

  const notesMutation = useMutation({
    meta: {
      errorTitle: ({ team }: { team: RegistrationTeam }) => t("admin.notesFailed", { team: team.name })
    },
    mutationFn: (input: { team: RegistrationTeam; notes: string | null }) =>
      registrationTeamService.setNotes(tournamentId, input.team.id, input.notes),
    onSuccess: () => {
      invalidateTeams();
      notify.success(t("admin.notesSuccess"));
    }
  });

  const renameMutation = useMutation({
    meta,
    mutationFn: (input: { teamId: number; name: string }) =>
      registrationTeamService.renameAdmin(tournamentId, input.teamId, input.name),
    onSuccess: () => {
      invalidateTeams();
      closeRename();
      notify.success(t("rename.success"));
    },
    onError: reportError
  });

  /** The placed player is not a free agent any more. */
  const invalidatePlaced = () => {
    invalidateTeams();
    for (const nodeId of registrationNodeIds) {
      void queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.registrationFreeAgents(workspaceId, tournamentId, nodeId)
      });
    }
    closePlace();
    notify.success(t("admin.placeSuccess"));
  };

  const placeAdminMutation = useMutation({
    meta,
    mutationFn: (input: {
      teamId: number;
      registrationId: number;
      slot_code: string;
      is_substitute: boolean;
    }) =>
      registrationTeamService.placeMemberAdmin(tournamentId, input.teamId, input.registrationId, {
        slot_code: input.slot_code,
        is_substitute: input.is_substitute
      }),
    onSuccess: invalidatePlaced,
    onError: reportError
  });

  /** The same act for someone this tournament has never seen: the organizer
   *  types the handle instead of picking a registrant. */
  const attachAdminMutation = useMutation({
    meta,
    mutationFn: (input: {
      teamId: number;
      handle: string;
      slot_code: string;
      is_substitute: boolean;
    }) =>
      registrationTeamService.attachMemberAdmin(tournamentId, input.teamId, {
        handle: input.handle,
        slot_code: input.slot_code,
        is_substitute: input.is_substitute
      }),
    onSuccess: invalidatePlaced,
    onError: reportError
  });

  return {
    teams: teamsQuery.teams,
    unassignedPlayers: teamsQuery.unassigned,
    isFetching: teamsQuery.isFetching,
    error: teamsQuery.error,
    refetch: teamsQuery.refetch,
    actionError,
    setActionError,
    exportResult,
    dismissExportResult: () => setExportResult(null),
    busy:
      rejectMutation.isPending ||
      exportMutation.isPending ||
      revokeInviteMutation.isPending ||
      resetCapMutation.isPending ||
      unlockMutation.isPending ||
      admissionMutation.isPending ||
      notesMutation.isPending ||
      renameMutation.isPending ||
      placeAdminMutation.isPending ||
      attachAdminMutation.isPending,
    isExporting: exportMutation.isPending,
    isRejecting: rejectMutation.isPending,
    reject: rejectMutation.mutate,
    exportTeams: (teamIds, onSuccess) => exportMutation.mutate(teamIds, { onSuccess }),
    revokeInvite: revokeInviteMutation.mutate,
    resetCap: resetCapMutation.mutate,
    unlock: unlockMutation.mutate,
    setAdmission: admissionMutation.mutate,
    setNotes: notesMutation.mutate,
    isRenaming: renameMutation.isPending,
    rename: renameMutation.mutate,
    isPlacing: placeAdminMutation.isPending || attachAdminMutation.isPending,
    placeMember: placeAdminMutation.mutate,
    attachMember: attachAdminMutation.mutate,
    notesDraft,
    setNotesDraft
  };
}
