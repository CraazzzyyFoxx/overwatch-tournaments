"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ConfirmDialog, type ConfirmIntent } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { WizardShell, type WizardStep } from "@/components/kit/WizardShell";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useDivisionGrid } from "@/hooks/useCurrentWorkspace";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type { RosterShape } from "@/lib/roster/shape";
import { roleOf, toRoleRef } from "@/lib/roster/role-ref";
import { nodeDraftFormat } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import draftService from "@/services/draft.service";
import type {
  DraftBoard,
  DraftRole,
  DraftSeedRequest,
  DraftSeedResponse,
  DraftSession
} from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { useHubTournamentQuery } from "../../hubQueries";

import { DraftCaptainsStep } from "./DraftCaptainsStep";
import { DraftConfigStep } from "./DraftConfigStep";
import { DraftOrderStep } from "./DraftOrderStep";
import { DraftPoolStep } from "./DraftPoolStep";
import { DraftReadyStep } from "./DraftReadyStep";
import { DraftReseedDiff } from "./DraftReseedDiff";
import { DraftReviewStep } from "./DraftReviewStep";
import {
  canCancelDraftSetup,
  captainPrefill,
  derivePoolReadiness,
  effectiveTeamCount,
  MAX_DRAFT_TEAM_COUNT,
  maxDraftTeamCount,
  MIN_DRAFT_TEAM_COUNT,
  orderCaptainIds,
  previousSetupStep,
  resolveDraftFormat,
  SETUP_STEPS,
  type DraftSetupStep,
  validateSetupStep
} from "./setup-model";
import { configFromSession, createEmptyCaptainSetup, formatFromSession } from "./setup-session";
import type { DraftCaptainSetup, DraftSetupConfig } from "./setup-types";
import {
  UnlinkedRegistrationsNotice,
  countUnlinkedRegistrations
} from "@/components/kit/UnlinkedRegistrationsNotice";
import { captainSeat, isInDraftPool, poolRegistrationSummary } from "./setup-types";
import { usePoolRegistrations } from "@/hooks/usePoolRegistrations";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import adminService from "@/services/admin.service";

interface DraftSetupWizardProps {
  tournamentId: number;
  formationNodeId: number;
  /** Every registration node whose entries make the pool, newest first. */
  registrationNodeIds: readonly number[];
  board: DraftBoard | null;
  /** Resolved tournament roster shape; a live session's own shape wins over it. */
  rosterShape: RosterShape;
  /** Rail slot (F5 ·4): past sessions, secondary to the session being set up. */
  aside?: ReactNode;
}

export function DraftSetupWizard({
  tournamentId,
  formationNodeId,
  registrationNodeIds,
  board,
  rosterShape,
  aside
}: Readonly<DraftSetupWizardProps>) {
  const t = useTranslations("draftAdmin");
  const queryClient = useQueryClient();
  const boardKey = tournamentQueryKeys.draftBoard(tournamentId, formationNodeId);
  const initialSession = board?.session ?? null;
  const [localSession, setLocalSession] = useState<DraftSession | null>(initialSession);
  const session =
    localSession == null
      ? initialSession
      : initialSession == null || localSession.version >= initialSession.version
        ? localSession
        : initialSession;
  const [step, setStep] = useState<DraftSetupStep>(
    initialSession?.status === "ready" ? "ready" : initialSession ? "pool" : "config"
  );
  const [config, setConfig] = useState<DraftSetupConfig>(() => configFromSession(initialSession));
  const [captains, setCaptains] = useState<DraftCaptainSetup>(createEmptyCaptainSetup);
  const [preview, setPreview] = useState<DraftSeedResponse | null>(null);
  const [committedFeasibility, setCommittedFeasibility] = useState<
    DraftSeedResponse["feasibility"] | null
  >(null);
  // One confirmation surface, two interruptions: re-seeding a board that already
  // has picks, and throwing the setup away.
  const [confirming, setConfirming] = useState<"reseed" | "cancel" | null>(null);

  // Tournament grid first, workspace default second — the captains list ranks
  // players on the same grid the draft is seeded and balanced on. The hub shell
  // already mounts this query under the same key, so this is a cache read.
  const tournament = useHubTournamentQuery(tournamentId).data;
  const tournamentGridVersion = tournament?.division_grid_version ?? null;
  const workspaceGrid = useDivisionGrid(tournament?.discipline);
  // The owner game's role dictionary (tournament scope): names, glyphs and the roles a pool can cover.
  const ontology = useDisciplineMetadata(tournament?.workspace_id ?? "all", tournament?.discipline ?? null).data ?? null;
  const divisionGrid: DivisionGrid = useMemo(
    () => (tournamentGridVersion?.tiers ? { tiers: tournamentGridVersion.tiers } : workspaceGrid),
    [tournamentGridVersion, workspaceGrid]
  );

  const resetSetupState = () => {
    setLocalSession(null);
    setConfig(configFromSession(null));
    setCaptains(createEmptyCaptainSetup());
    setPreview(null);
    setCommittedFeasibility(null);
    setConfirming(null);
    setStep("config");
  };

  const poolQuery = usePoolRegistrations({
    tournamentId,
    nodeIds: registrationNodeIds,
    includeDeleted: true,
    queryKey: (nodeId) => balancerQueryKeys.draftSetupPool(tournamentId, nodeId)
  });
  const allRegistrations = useMemo(() => poolQuery.data ?? [], [poolQuery.data]);
  const pool = useMemo(() => allRegistrations.filter(isInDraftPool), [allRegistrations]);

  // A draft that follows an individual Swiss starts from the playoff captains its tables name. Read once,
  // before any session exists; whatever the organizer then changes is theirs.
  const standingsQuery = useQuery({
    queryKey: adminQueryKeys.tournamentPlayerStandings(tournamentId),
    queryFn: () => adminService.listPlayerStandings(tournamentId),
    enabled: initialSession == null
  });
  const [prefilled, setPrefilled] = useState(false);
  if (!prefilled && standingsQuery.data && poolQuery.data) {
    setPrefilled(true);
    const prefill = captainPrefill(standingsQuery.data, new Set(pool.map((registration) => registration.id)));
    if (prefill) {
      setConfig((current) => ({ ...current, teamCount: prefill.teamCount }));
      setCaptains((current) => ({ ...current, ids: prefill.ids, order: prefill.order }));
    }
  }

  const hydrateCaptainsFromBoard = () => {
    if (!board || pool.length === 0 || board.teams.length === 0) return;
    const orderedTeams = [...board.teams].sort(
      (left, right) => left.draft_position - right.draft_position
    );
    const ids = orderedTeams
      .map((team) => pool.find((registration) => registration.user_id === team.captain_user_id)?.id)
      .filter((id): id is number => id != null);
    if (ids.length > 0) {
      setCaptains((current) => ({
        ...current,
        ids,
        order: "manual",
        teamNames: Object.fromEntries(
          orderedTeams.flatMap((team, index) => (ids[index] ? [[ids[index], team.name]] : []))
        ),
        // Only the pins that differ from the lead role: an unpinned captain
        // keeps following their registration's lead role.
        roles: Object.fromEntries(
          board.players.flatMap((player) =>
            player.is_captain &&
            player.captain_role &&
            roleOf(player.captain_role) !== roleOf(player.primary_role)
              ? [[player.registration_id, roleOf(player.captain_role) as DraftRole]]
              : []
          )
        )
      }));
      setConfig((current) => ({ ...current, teamCount: ids.length }));
    }
  };

  const candidates = useMemo(
    () =>
      allRegistrations.map((registration) => {
        const summary = poolRegistrationSummary(registration);
        return {
          id: registration.id,
          roles: summary.roles,
          rank: summary.rank,
          hasAccount: registration.user_id != null,
          excluded: !isInDraftPool(registration)
        };
      }),
    [allRegistrations]
  );
  // A created session froze its own shape; before that the tournament's applies.
  const shape = session?.roster_shape ?? rosterShape;
  const maxTeams = useMemo(() => maxDraftTeamCount(candidates, shape), [candidates, shape]);
  const teamCount = effectiveTeamCount(config.teamCount, maxTeams);
  const readiness = useMemo(
    () => derivePoolReadiness(candidates, teamCount, shape),
    [candidates, teamCount, shape]
  );
  // The session's snapshot once it exists; before that the formation node's rule —
  // the one the server will copy into the session it creates.
  const nodeFormat = nodeDraftFormat(tournament?.flow_nodes?.find((node) => node.id === formationNodeId));
  const draftFormat = useMemo(
    () => resolveDraftFormat(session ? formatFromSession(session) : nodeFormat, shape.draft_rounds),
    [session, nodeFormat, shape.draft_rounds]
  );
  const ranks = useMemo(
    () =>
      new Map(
        pool.map((registration) => [
          registration.id,
          captainSeat(registration, captains.roles[registration.id], shape).rank
        ])
      ),
    [pool, captains.roles, shape]
  );
  const orderedCaptainIds = useMemo(
    () => orderCaptainIds(captains.ids, captains.order, ranks, captains.randomSeed),
    [captains.ids, captains.order, captains.randomSeed, ranks]
  );

  const feasibilityQuery = useQuery({
    queryKey: session
      ? tournamentQueryKeys.draftFeasibility(session.id)
      : ["draft", "feasibility", "none"],
    queryFn: () => draftService.getFeasibility(session!.id),
    enabled: session?.status === "ready"
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: boardKey });
  };

  const ensureSession = async (): Promise<DraftSession> => {
    if (session) return session;
    const created = await draftService.createSession(tournamentId, {
      formation_node_id: formationNodeId,
      pool_source: "balancer_balance",
      pick_time_seconds: config.pickTimeSeconds,
      overtime_seconds: config.overtimeSeconds,
      autopick_strategy: config.autopickStrategy,
      allow_admin_override: config.allowAdminOverride,
      settings: { team_count: teamCount }
    });
    setLocalSession(created);
    await invalidate();
    return created;
  };

  const seedBody = (activeSession: DraftSession, previewOnly: boolean): DraftSeedRequest => ({
    captain_order: captains.order,
    seed: captains.order === "random" ? captains.randomSeed : null,
    pool_captains: captains.ids.map((id) => {
      // A pin is sent only while it still seats the captain (a playable role
      // with a slot); a stale one would be refused by the seed.
      const pinned = captains.roles[id];
      const registration = pool.find((candidate) => candidate.id === id);
      const seated = pinned && registration ? captainSeat(registration, pinned, shape).role : null;
      return {
        registration_id: id,
        name: captains.teamNames[id]?.trim() || null,
        role: pinned && seated === pinned && shape.dimension ? toRoleRef(pinned, null, shape.dimension) : null
      };
    }),
    preview_only: previewOnly,
    expected_version: activeSession.version
  });

  const previewMutation = useMutation({
    meta: { errorTitle: t("previewFailed") },
    mutationFn: async () => {
      const activeSession = await ensureSession();
      return draftService.seed(tournamentId, activeSession.id, seedBody(activeSession, true));
    },
    onSuccess: (result) => {
      setPreview(result);
      setStep("review");
    }
  });

  const commitMutation = useMutation({
    meta: { errorTitle: t("seedFailed") },
    mutationFn: async () => {
      if (!session) throw new Error("Draft session is missing");
      return draftService.seed(tournamentId, session.id, seedBody(session, false));
    },
    onSuccess: async (result) => {
      setLocalSession(result.session);
      setCommittedFeasibility(result.feasibility);
      setPreview(null);
      setConfirming(null);
      setStep("ready");
      notify.success(t("draftSeeded"));
      await invalidate();
    }
  });

  const startMutation = useMutation({
    meta: { errorTitle: t("startFailed") },
    mutationFn: () => draftService.lifecycle(session!.id, "start"),
    onSuccess: async (result) => {
      setLocalSession(result);
      notify.success(t("draftStarted"));
      await invalidate();
    }
  });

  const cancelMutation = useMutation({
    meta: { errorTitle: t("cancelFailed") },
    mutationFn: () => {
      if (!session) throw new Error("Draft session is missing");
      return draftService.lifecycle(session.id, "cancel");
    },
    onSuccess: async (result) => {
      queryClient.setQueryData<DraftBoard | null>(boardKey, (current) =>
        current ? { ...current, session: result } : null
      );
      resetSetupState();
      notify.success(t("controlRoom.actionSuccess.cancel"));
      await invalidate();
    }
  });

  const isReseed =
    session?.status === "ready" ||
    (preview?.diff.teams_before ?? board?.teams.length ?? 0) > 0 ||
    (preview?.diff.picks_before ?? board?.picks.length ?? 0) > 0;
  const captainsHaveAccounts = captains.ids.every(
    (id) => pool.find((registration) => registration.id === id)?.user_id != null
  );
  const reviewReady =
    readiness.blockers.length === 0 &&
    captains.ids.length === teamCount &&
    captainsHaveAccounts &&
    preview?.feasibility.is_feasible === true;
  const currentIndex = SETUP_STEPS.indexOf(step);
  const pending =
    previewMutation.isPending ||
    commitMutation.isPending ||
    startMutation.isPending ||
    cancelMutation.isPending;
  const canCancelSetup = canCancelDraftSetup(step, session?.status ?? null);

  const confirmIntent: ConfirmIntent =
    confirming === "reseed"
      ? {
          title: t("reseedConfirmTitle"),
          description: (
            <>
              {t("reseedConfirmDescription")}
              {preview && <DraftReseedDiff diff={preview.diff} />}
            </>
          ),
          confirmLabel: t("seedDraft"),
          tone: "warning"
        }
      : {
          title: session ? t("controlRoom.confirm.cancel.title") : t("cancelSetupTitle"),
          description: session
            ? t("controlRoom.confirm.cancel.description")
            : t("cancelSetupDescription"),
          confirmLabel: session ? t("actions.cancel") : t("discardSetup"),
          tone: "danger"
        };

  const validationState = {
    pickTimeSeconds: config.pickTimeSeconds,
    captainIds: captains.ids,
    poolReady: readiness.blockers.length === 0,
    previewFeasible: preview?.feasibility.is_feasible === true
  };

  const next = () => {
    if (step === "config") {
      if (validateSetupStep(step, validationState).length > 0) {
        notify.warning(t("fixStepErrors"));
        return;
      }
      // Keep the early setup steps reversible. The server session is only
      // required when generating the seed preview, so creating it here would
      // unnecessarily lock the configuration as soon as the admin continues.
      setStep("pool");
      return;
    }
    if (step === "pool") {
      if (teamCount < MIN_DRAFT_TEAM_COUNT || teamCount > MAX_DRAFT_TEAM_COUNT) {
        notify.warning(t("fixStepErrors"));
        return;
      }
      if (validateSetupStep(step, validationState).length > 0) {
        notify.warning(t("poolBlocked"));
        return;
      }
      setStep("captains");
      return;
    }
    if (step === "captains") {
      if (captains.ids.length !== teamCount) {
        notify.warning(t("captainCountError", { count: teamCount }));
        return;
      }
      setStep("order");
      return;
    }
    if (step === "order") {
      previewMutation.mutate();
      return;
    }
    if (step === "review") {
      if (!reviewReady) {
        notify.warning(t("previewInfeasible"));
        return;
      }
      if (isReseed) setConfirming("reseed");
      else commitMutation.mutate();
    }
  };

  const back = () => {
    // The rail is an indicator in T6, so this is the only way back and must
    // not race a mutation that is about to move the step itself.
    if (pending) return;
    if (step === "review") setPreview(null);
    setStep(previousSetupStep(step));
  };

  const setCaptainsAndReset = (nextValue: DraftCaptainSetup) => {
    setCaptains(nextValue);
    setPreview(null);
  };

  const wizardSteps: WizardStep[] = SETUP_STEPS.map((entry, index) => ({
    key: entry,
    label: t(`steps.${entry}`),
    state: index < currentIndex ? "done" : index === currentIndex ? "current" : "todo"
  }));

  // No "Save draft": the wizard has nothing to save before the seed preview
  // creates the server session, and creating it earlier locks the config.
  // Discarding is a quiet text action; the confirm carries the weight.
  const cancelButton = canCancelSetup ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() => setConfirming("cancel")}
    >
      {session ? t("actions.cancel") : t("discardSetup")}
    </Button>
  ) : null;

  return (
    <>
      <UnlinkedRegistrationsNotice count={countUnlinkedRegistrations(allRegistrations)} />
      <WizardShell
        steps={wizardSteps}
        aside={aside}
        footer={
          // The Ready step carries its own confirmed "Start draft"; a generic
          // Continue beside it would be a second, unlabelled way to go live.
          step === "ready"
            ? { secondary: cancelButton }
            : {
                back: step === "config" ? undefined : back,
                next: {
                  label: step === "review" ? t("seedDraft") : t("continue"),
                  onClick: next,
                  disabled: pending || (step === "review" && !reviewReady)
                },
                secondary: cancelButton
              }
        }
      >
        <h2 className="font-onest text-xl font-semibold">{t(`stepTitles.${step}`)}</h2>
        {(step === "config" || step === "pool") && (
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            {t(`stepDescriptions.${step}`)}
          </p>
        )}
        <div className="mt-6 space-y-6">
          {/* The pool step says it in place of its own numbers; every later one, and a reseed from "ready", would only
              look empty. */}
          {poolQuery.error && step !== "config" && step !== "pool" ? (
            <LoadErrorNote title={t("poolLoadFailed")} error={poolQuery.error} onRetry={poolQuery.refetch} />
          ) : null}
          {step === "config" && (
            <DraftConfigStep
              value={config}
              onChange={setConfig}
              rosterShape={shape}
              ontology={ontology}
              format={draftFormat}
              tournamentId={tournamentId}
              formationNodeId={formationNodeId}
              locked={!!session}
            />
          )}
          {step === "pool" && (
            <DraftPoolStep
              readiness={readiness}
              feasibility={preview?.feasibility ?? feasibilityQuery.data ?? null}
              loading={poolQuery.isLoading}
              error={poolQuery.error}
              onRetry={() => void poolQuery.refetch()}
              teamCount={teamCount}
              maxTeamCount={maxTeams}
              pinned={config.teamCount != null}
              onTeamCountChange={(next) =>
                setConfig((current) => ({ ...current, teamCount: next }))
              }
              locked={!!session}
              ontology={ontology}
            />
          )}
          {step === "captains" && (
            <DraftCaptainsStep
              pool={pool}
              teamCount={teamCount}
              value={captains}
              onChange={setCaptainsAndReset}
              divisionGrid={divisionGrid}
              rosterShape={shape}
              ontology={ontology}
            />
          )}
          {step === "order" && (
            <DraftOrderStep
              value={captains}
              onChange={setCaptainsAndReset}
              pool={pool}
              rounds={shape.draft_rounds}
              format={draftFormat.format}
              roundRules={draftFormat.round_rules}
              rosterShape={shape}
            />
          )}
          {step === "review" && (
            <DraftReviewStep
              config={config}
              teamCount={teamCount}
              format={draftFormat}
              rounds={shape.draft_rounds}
              captains={captains}
              orderedCaptainIds={orderedCaptainIds}
              pool={pool}
              readiness={readiness}
              preview={preview}
              previewPending={previewMutation.isPending}
              previewError={previewMutation.isError}
              isReseed={isReseed}
            />
          )}
          {step === "ready" && session && (
            <DraftReadyStep
              tournamentId={tournamentId}
              formationNodeId={formationNodeId}
              session={session}
              feasibility={committedFeasibility ?? feasibilityQuery.data ?? null}
              // A retry in flight reads as "Checking…" again, not as the stale error.
              feasibilityError={feasibilityQuery.isFetching ? null : feasibilityQuery.error}
              onRetryFeasibility={() => void feasibilityQuery.refetch()}
              pending={pending}
              onStart={() => startMutation.mutate()}
              onReseed={() => {
                hydrateCaptainsFromBoard();
                setPreview(null);
                setStep("captains");
              }}
            />
          )}
        </div>
      </WizardShell>

      <ConfirmDialog
        open={confirming != null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        intent={confirmIntent}
        pending={confirming === "reseed" ? commitMutation.isPending : cancelMutation.isPending}
        onConfirm={() => {
          if (confirming === "reseed") commitMutation.mutate();
          else if (session) cancelMutation.mutate();
          else resetSetupState();
        }}
      />
    </>
  );
}
