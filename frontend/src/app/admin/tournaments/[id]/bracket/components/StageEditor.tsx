"use client";

import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { usePathname, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import {
  CheckCircle2,
  Crown,
  Eraser,
  Flag,
  GitMerge,
  MoreHorizontal,
  PlayCircle,
  RotateCcw,
  Shuffle,
  Trash2,
  Undo2,
  Wand2,
  Link2,
  type LucideIcon
} from "lucide-react";

import { useFfaErrorMessage } from "@/components/admin/ffa/FfaGameResultsDialog";
import { LinkTabs, type LinkTabItem } from "@/components/kit/LinkTabs";
import { ConfirmDialog, type ConfirmIntent } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { EntityHubHeader } from "@/components/kit/EntityHubHeader";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { SettingsGrid } from "@/components/kit/SettingRow";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { useFlowPath } from "@/hooks/useFlowPath";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { stepsTo } from "@/lib/tournament/flow-path";
import adminService from "@/services/admin.service";
import { NODE_TRANSITIONS } from "@/lib/tournament/lifecycle";
import type { Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import type { Stage, StageNodeStatus, Tournament } from "@/types/tournament.types";
import type { Team } from "@/types/team.types";

import {
  BRACKET_STAGE_TYPES,
  FFA_STAGE_TYPES,
  getDefaultMergedStageName,
  GROUP_STAGE_TYPES,
  isMergeableGroupStage,
  normalizeMaxRounds,
  projectStage,
  type StageProgress
} from "@/lib/bracket/projection";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import {
  buildStageUpdatePayload,
  stageFormChanges,
  stageFormFromStage,
  type StageForm
} from "../stageForm";
import { BracketTab } from "./BracketTab";
import { FfaScoringSection, ffaRefusedFields } from "./FfaScoringSection";
import { RoundScheduleSection, useRoundSchedule } from "./RoundScheduleSection";
import { StageItemsSection } from "./StageItemsSection";
import { BestOfSection } from "./stage-settings/BestOfSection";
import { ScoringSection } from "./stage-settings/ScoringSection";
import { GeneralSection } from "./stage-settings/GeneralSection";
import { FeedSeatsSection } from "./stage-settings/FeedSeatsSection";
import { SeedingSection } from "./stage-settings/SeedingSection";
import { SwissSection } from "./stage-settings/SwissSection";
import { TiebreakersSection } from "./stage-settings/TiebreakersSection";
import { AdvancementRows } from "./stage-settings/AdvancementRows";
import { useStageFeed } from "./stage-settings/useStageFeed";
import { tabFallback, useHubEncountersQuery } from "../../hubQueries";
import { useTabAccess } from "../../sub-tabs";
import { useStageOperations } from "./stage-editor/useStageOperations";
import { NextStageTimeDialog } from "./stage-editor/NextStageTimeDialog";
import { StageMapsWarning, StageNextStep } from "./stage-editor/StageNextStep";
import { MatchesView } from "../../matches/MatchesView";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";

// The standings tables are the heaviest thing the editor can show and only one
// tab of four needs them, so they are split out of the Bracket tab's bundle.
const StandingsBrowser = dynamic(
  () =>
    import("@/components/admin/StandingsBrowser").then((module) => ({
      default: module.StandingsBrowser
    })),
  { loading: () => tabFallback }
);
const PlayerStandingsSection = dynamic(
  () => import("./PlayerStandingsSection").then((module) => ({ default: module.PlayerStandingsSection })),
  { loading: () => tabFallback }
);

/** The tabs, each named by its own key in `adminBracket.editor`. */
const BRACKET_SECTIONS = ["settings", "layout", "standings", "items"] as const;
type BracketSection = (typeof BRACKET_SECTIONS)[number];

/** What the action menu calls each `from>to` step of a stage node, keyed by `NODE_TRANSITIONS.stage`. */
const STAGE_MOVES: Record<
  string,
  { label: "markReady" | "start" | "revert" | "complete" | "reopen"; icon: LucideIcon }
> = {
  "draft>ready": { label: "markReady", icon: Flag },
  "ready>live": { label: "start", icon: PlayCircle },
  "ready>draft": { label: "revert", icon: Undo2 },
  "live>completed": { label: "complete", icon: CheckCircle2 },
  "completed>live": { label: "reopen", icon: RotateCcw }
};

const STAGE_STATUS_TONE: Record<string, Tone> = { draft: "neutral", ready: "info", live: "accent", completed: "success" };

interface StageEditorProps {
  stage: Stage;
  stages: Stage[];
  tournament: Tournament | undefined;
  teams: Team[];
  isTeamsLoading: boolean;
  progressByStageId: ReadonlyMap<number, StageProgress>;
  /** `Matches › Encounters` scoped to this stage. */
  encountersHref: string;
  onChanged: () => void;
  /** After a delete or a merge the selected stage is gone. */
  onSelect: (stageId: number | null) => void;
}

/**
 * The detail column of the Bracket tab: one stage, four tabs, one save.
 *
 * The pre-redesign screen put all of this behind an `Advanced` disclosure and
 * spread seven separate delete-confirmation dialogs around it. Here every
 * setting of the stage, round times included, sits on one Settings page under
 * the bracket preview and is saved by one `SaveBar`; the bracket layout, the
 * standings and the items are tabs of their own (`?section=`). Every
 * destructive operation goes through the single `ConfirmDialog` below with a
 * swapped `intent`.
 *
 * Mount with `key={stage.id}`: the drafts are per-stage, and remounting is how
 * they reset when the selection changes.
 */
export function StageEditor({
  stage,
  stages,
  tournament,
  teams,
  isTeamsLoading,
  progressByStageId,
  encountersHref,
  onChanged,
  onSelect
}: Readonly<StageEditorProps>) {
  const reportUnsaved = useUnsavedReporter();
  const queryClient = useQueryClient();
  const t = useTranslations("adminBracket.editor");
  const tRoot = useTranslations("adminBracket");
  const formatRound = useBracketRoundLabel();
  const tr = (key: string, values?: Record<string, unknown>) => tRoot(key as never, values as never);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [form, setForm] = useState<StageForm>(() => stageFormFromStage(stage));
  const describeError = useFfaErrorMessage();

  const progress = progressByStageId.get(stage.id);
  const hasEncounters = (progress?.total ?? 0) > 0;
  const hasNewGroups =
    (GROUP_STAGE_TYPES.includes(stage.stage_type) || FFA_STAGE_TYPES.includes(stage.stage_type)) &&
    progress?.items.some((item) => item.total === 0);
  const changes = stageFormChanges(stage, form);
  // The engine's own round list: the shape the bracket will actually be
  // generated in, including an uneven upper/lower split (and, later, a custom
  // bracket template) that no team-count formula can derive. Keyed on the whole
  // `stage` the way the bracket preview is, so a save refetches it.
  const plannedRoundsQuery = useQuery({
    queryKey: adminQueryKeys.stagePlannedRounds(stage.id, stage),
    queryFn: () => adminService.getStagePlannedRounds(stage.id),
    enabled: BRACKET_STAGE_TYPES.includes(stage.stage_type)
  });
  // The engine answered for the SAVED format. With another one picked and not
  // yet saved, its rounds describe a stage that is about to stop existing, so
  // the projection falls back to the team-count formula until the save lands.
  const plannedRounds =
    form.stageType === stage.stage_type ? plannedRoundsQuery.data : undefined;

  const projection = useMemo(
    () =>
      projectStage({
        stage,
        stageType: form.stageType,
        maxRounds: normalizeMaxRounds(form.maxRounds, stage.max_rounds ?? 5),
        bestOf: form.bestOf,
        plannedRounds,
        formatRound
      }),
    [stage, form.stageType, form.maxRounds, form.bestOf, plannedRounds, formatRound]
  );

  const mergeCandidates = isMergeableGroupStage(stage)
    ? stages.filter(
        (candidate) =>
          candidate.id !== stage.id &&
          candidate.stage_type === stage.stage_type &&
          isMergeableGroupStage(candidate)
      )
    : [];
  const mergedName = getDefaultMergedStageName(stage);
  const {
    pendingOp,
    setPendingOp,
    intent,
    opPending,
    runPendingOp,
    transitionMutation,
    generateMutation,
    applyBestOfMutation
  } = useStageOperations({ stage, teams, hasEncounters, mergeCandidates, mergedName, onChanged, onSelect });

  const isFfaForm = FFA_STAGE_TYPES.includes(form.stageType);
  // Standings presets and tiebreakers rank the stages that produce a table:
  // a group, and an FFA league (whose lobby IS its table).
  const ranksTable = GROUP_STAGE_TYPES.includes(form.stageType) || isFfaForm;
  // An elimination bracket sets its best-of on the Bracket tab's round headers; every other format here.
  const isEliminationForm = BRACKET_STAGE_TYPES.includes(form.stageType);
  const requested = searchParams?.get("section") ?? "";
  const activeSection: BracketSection = (BRACKET_SECTIONS as readonly string[]).includes(requested)
    ? (requested as BracketSection)
    : "settings";

  const sectionHref = (key: BracketSection) => {
    const next = new URLSearchParams(searchParams?.toString() ?? "");
    next.set("stage", String(stage.id));
    next.set("section", key);
    return `${pathname}?${next.toString()}`;
  };

  const updateMutation = useMutation({
    // The `SaveBar` says it.
    meta: { suppressErrorToast: true },
    mutationFn: () => adminService.updateStage(stage.id, buildStageUpdatePayload(stage, form)),
    onSuccess: (saved) => {
      setForm(stageFormFromStage(saved));
      if ((saved.third_place_match ?? false) !== (stage.third_place_match ?? false)) {
        void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stageBracketTemplate(stage.id) });
      }
      onChanged();
    }
  });
  const saveError = updateMutation.error;
  // A refused FFA rule is explained at its field while that field is on screen; the bar then only says the save failed.
  const saveErrorText = !saveError
    ? null
    : activeSection === "settings" && isFfaForm && ffaRefusedFields(saveError).any
      ? t("saveError")
      : describeError(saveError);
  const patchForm = (patch: Partial<StageForm>) => {
    if (updateMutation.isError) updateMutation.reset();
    setForm((current) => ({ ...current, ...patch }));
  };

  // Round times are matches, not stage fields, but they are drafts of the same
  // `SaveBar`: the editor owns them so a save sees them from any tab.
  const schedule = useRoundSchedule({
    stage,
    bracketTeamCount: projection.bracketTeams.count,
    lowerBracketTeamCount: projection.lowerBracketTeamCount,
    plannedRounds,
    onChanged
  });
  // Who advances into this stage lives in the flow graph, but is edited and saved here with the rest of the stage.
  const { canUpdateTournament } = useTabAccess(tournament);
  const advancement = useStageFeed({
    stage,
    stages,
    stageType: form.stageType,
    tournament,
    canUpdate: canUpdateTournament,
    onChanged
  });
  const tSchedule = useTranslations("adminBracket.roundSchedule");
  const [confirmingSchedule, setConfirmingSchedule] = useState(false);
  const movedRounds = [...new Set(schedule.moved.map((write) => write.round))].join(", ");
  const scheduleIntent: ConfirmIntent = {
    title: tSchedule("confirmTitle", { count: schedule.moved.length }),
    description: tSchedule("confirmDescription", {
      count: schedule.moved.length,
      round: movedRounds
    }),
    confirmLabel: tSchedule("confirmLabel"),
    tone: "warning"
  };

  /**
   * The stage first, then its round times: a refused stage sends no match
   * write. A save that would overwrite individually moved matches asks first;
   * the answer comes back here as `overwriteMoved`.
   */
  const save = async (overwriteMoved?: boolean) => {
    if (overwriteMoved === undefined && schedule.moved.length > 0) {
      setConfirmingSchedule(true);
      return;
    }
    setConfirmingSchedule(false);
    if (changes.length > 0) {
      try {
        await updateMutation.mutateAsync();
      } catch {
        return; // The `SaveBar` says why, here and below.
      }
    }
    if (advancement.dirty && !(await advancement.save())) return;
    // The round drafts stay to retry.
    if (schedule.dirty) await schedule.save(overwriteMoved ?? false).catch(() => undefined);
  };

  const isBracket = BRACKET_STAGE_TYPES.includes(stage.stage_type);
  // `/generate` seats the seeds in a preview nobody was seated in or played, keeping its matches.
  const encountersQuery = useHubEncountersQuery(stage.tournament_id);
  const matches = encountersQuery.data?.results.filter((match) => match.stage_id === stage.id) ?? [];
  const canFillPreview =
    isBracket &&
    projection.assigned > 1 &&
    matches.length > 0 &&
    matches.every((match) => match.status === "open" && match.teams.length === 0);
  // A lobby is seated the same way a group is filled: teams into the stage's
  // items. Only a bracket takes its slots from its flow input instead.
  const canSeed = !isBracket && teams.length > 0 && stage.items.length > 0;
  // The draft playoff takes its seeds from the captains' ranks; only a tournament that ran an individual Swiss has them.
  const canSeedByCaptain =
    teams.length > 0 &&
    // The server gives a legacy bracket its missing branches when it seeds one.
    (isBracket || stage.items.length > 0) &&
    stage.stage_type !== "individual_swiss" &&
    stages.some((candidate) => candidate.stage_type === "individual_swiss");
  // The lifecycle moves the server allows from here; `draft` is the confirm-guarded revert.
  const transitions = NODE_TRANSITIONS.stage[stage.status] ?? [];
  // The stage's own next move toward live; it is pressable once the plan to live starts with it (nothing upstream waits).
  const { graph, statusLabel } = useFlowPath(stage.tournament_id);
  const livePlan = graph && (stage.status === "draft" || stage.status === "ready") ? stepsTo(graph, stage.node_id, "live") : [];
  const nextMove = stage.status === "draft" ? STAGE_MOVES["draft>ready"] : stage.status === "ready" ? STAGE_MOVES["ready>live"] : null;
  const nextMoveFree = livePlan?.[0]?.node.id === stage.node_id;

  const tabs: LinkTabItem[] = BRACKET_SECTIONS.map((key) => ({
    key,
    label: t(key),
    href: sectionHref(key),
    badge: key === "items" ? stage.items.length || undefined : undefined
  }));

  return (
    <div className="min-w-0">
      <div className="border-b border-border pb-3">
        <EntityHubHeader
          level={2}
          title={stage.name}
          status={{
            label: statusLabel({ id: stage.node_id, kind: "stage", name: stage.name, status: stage.status }),
            tone: STAGE_STATUS_TONE[stage.status] ?? "neutral"
          }}
          meta={[
            tRoot(`labels.types.${stage.stage_type}`),
            <span key="slots" className="tabular-nums">
              {tRoot("extra.slotsSummary", { assigned: projection.assigned, total: projection.slots })}
            </span>,
            hasEncounters ? (
              <span key="matches" className="tabular-nums">
                {tRoot("extra.matchesSummary", { completed: progress?.completed ?? 0, total: progress?.total ?? 0 })}
              </span>
            ) : null,
            // Captain visibility used to sit in the General form under a second
            // "Status" label, beside a second status badge. It is a fact about
            // the stage, so it lives with the other facts up here.
            stage.is_published ? t("published") : t("notVisible"),
            stage.challonge_slug ? (
              <a
                key="challonge"
                className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                href={`https://challonge.com/${stage.challonge_slug}`}
                target="_blank"
                rel="noreferrer"
              >
                <Link2 className="size-3" aria-hidden />
                {tRoot("extra.challonge")}
              </a>
            ) : null
          ]}
          actions={
            <>
              {(!hasEncounters || hasNewGroups || canFillPreview) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={generateMutation.isPending}
                  onClick={() => generateMutation.mutate("generate")}
                  title={canFillPreview ? t("fillPreviewTitle") : hasEncounters ? undefined : t("generateTitle")}
                >
                  {generateMutation.isPending && generateMutation.variables === "generate" ? (
                    <Spinner />
                  ) : (
                    <Wand2 className="size-4" aria-hidden />
                  )}
                  {canFillPreview ? t("fillPreview") : hasEncounters ? t("generateNewGroups") : t("generate")}
                </Button>
              )}

              {hasEncounters && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={generateMutation.isPending}
                  onClick={() => setPendingOp({ kind: "regenerate" })}
                  title={t("regenerateTitle")}
                >
                  {generateMutation.isPending && generateMutation.variables === "regenerate" ? (
                    <Spinner />
                  ) : (
                    <Wand2 className="size-4" aria-hidden />
                  )}
                  {t("regenerate")}
                </Button>
              )}

              {canUpdateTournament && nextMove ? (
                <Button
                  size="sm"
                  disabled={!nextMoveFree || transitionMutation.isPending}
                  onClick={() => transitionMutation.mutate(stage.status === "draft" ? "ready" : "live")}
                >
                  <nextMove.icon className="size-4" aria-hidden />
                  {t(nextMove.label)}
                </Button>
              ) : null}

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" aria-label={t("actions", { name: stage.name })}>
                    <MoreHorizontal className="size-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {transitions.map((target) => {
                    const move = STAGE_MOVES[`${stage.status}>${target}`];
                    const Icon = move.icon;
                    return (
                      <DropdownMenuItem
                        key={target}
                        disabled={transitionMutation.isPending}
                        onSelect={() =>
                          target === "draft"
                            ? setPendingOp({ kind: "revert" })
                            : transitionMutation.mutate(target as StageNodeStatus)
                        }
                      >
                        <Icon className="size-4" aria-hidden />
                        {t(move.label)}
                      </DropdownMenuItem>
                    );
                  })}
                  {canSeed ? (
                    <DropdownMenuItem onSelect={() => setPendingOp({ kind: "seed" })}>
                      <Shuffle className="size-4" aria-hidden />
                      {t("seed")}
                    </DropdownMenuItem>
                  ) : null}
                  {canSeedByCaptain ? (
                    <DropdownMenuItem
                      onSelect={() => setPendingOp({ kind: "seed", mode: "captain_rank" })}
                    >
                      <Crown className="size-4" aria-hidden />
                      {t("seedCaptain")}
                    </DropdownMenuItem>
                  ) : null}
                  {mergeCandidates.length > 0 ? (
                    <DropdownMenuItem onSelect={() => setPendingOp({ kind: "merge" })}>
                      <GitMerge className="size-4" aria-hidden />
                      {t("merge")}
                    </DropdownMenuItem>
                  ) : null}
                  {hasEncounters ? (
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => setPendingOp({ kind: "clear-matches" })}
                    >
                      <Eraser className="size-4" aria-hidden />
                      {t("clearMatches")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => setPendingOp({ kind: "delete-stage" })}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    {t("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          }
        />
        <StageNextStep
          stage={stage}
          plan={livePlan}
          stages={stages}
          progressByStageId={progressByStageId}
          canUpdate={canUpdateTournament}
        />
        <StageMapsWarning stage={stage} />
      </div>

      <div className="border-b border-border py-2">
        <LinkTabs
          items={tabs}
          activeKey={activeSection}
          level={2}
          ariaLabel={t("sections", { name: stage.name })}
        />
      </div>

      <div className="pt-4">
        {activeSection === "settings" ? (
          // The settings rail's rhythm: `SettingGroup` cards, each section building its own, packed over as many
          // columns as the panel fits.
          <SettingsGrid>
            <GeneralSection
              stage={stage} form={form} onChange={patchForm} hasEncounters={hasEncounters}
            >
              <AdvancementRows stage={stage} stageType={form.stageType} advancement={advancement} />
            </GeneralSection>
            {isBracket && (advancement.feed?.kind === "direct" || advancement.feed?.kind === "filter") ? (
              <FeedSeatsSection stage={stage} />
            ) : null}
            <SeedingSection form={form} onChange={patchForm} />
            {isFfaForm ? <FfaScoringSection form={form} onChange={patchForm} saveError={saveError} /> : null}
            {/* Under the advance count it checks, over the Points part's bye. */}
            {form.stageType === "swiss" ? <SwissSection stage={stage} form={form} onChange={patchForm} /> : null}
            {ranksTable || !isEliminationForm ? (
              <ScoringSection>
                {isEliminationForm ? null : (
                  <BestOfSection
                    form={form}
                    onChange={patchForm}
                    onApplyToExisting={() => applyBestOfMutation.mutate()}
                    applying={applyBestOfMutation.isPending}
                  />
                )}
                {ranksTable ? <TiebreakersSection stage={stage} form={form} onChange={patchForm} /> : null}
              </ScoringSection>
            ) : null}
            <RoundScheduleSection schedule={schedule} />
          </SettingsGrid>
        ) : null}

        {activeSection === "layout" ? (
          <BracketTab
            stage={stage}
            projection={projection}
            teams={teams}
            onBestOfSaved={(saved) => {
              // The pick is saved already: the form follows it, or the SaveBar would offer to revert it.
              patchForm({ bestOf: saved.best_of });
              onChanged();
            }}
          />
        ) : null}

        {activeSection === "standings" && stage.stage_type === "individual_swiss" ? (
          <PlayerStandingsSection stage={stage} tournament={tournament} onChanged={onChanged} />
        ) : null}

        {activeSection === "standings" && stage.stage_type !== "individual_swiss" ? (
          <MatchesView tournamentId={stage.tournament_id}>
            {({ workspaceId }) => (
              <StandingsBrowser
                tournamentId={stage.tournament_id}
                workspaceId={workspaceId}
                stageId={stage.id}
              />
            )}
          </MatchesView>
        ) : null}

        {activeSection === "items" ? (
          <StageItemsSection
            stage={stage}
            teams={teams}
            isTeamsLoading={isTeamsLoading}
            progress={progress}
            encountersHref={encountersHref}
            onChanged={onChanged}
            onRequestDeleteItem={(item) => setPendingOp({ kind: "delete-item", item })}
            onRequestRemoveInput={(input, label) =>
              setPendingOp({ kind: "remove-input", inputId: input.id, label })
            }
          />
        ) : null}

        <SaveBar
          onDirtyChange={reportUnsaved}
          dirty={changes.length > 0 || schedule.dirty || advancement.dirty}
          summary={
            <Fragment>
              {t("unsaved")}{" "}
              <span className="text-foreground">
                {[
                  ...changes.map((key) => tr(`changes.${key}`)),
                  ...(advancement.ruleDirty ? [tr("changes.advancement")] : []),
                  ...(advancement.formationDirty ? [tr("changes.formation")] : []),
                  ...(schedule.dirty ? [tr("changes.roundSchedule")] : [])
                ].join(", ")}
              </span>
            </Fragment>
          }
          onDiscard={() => {
            if (updateMutation.isError) updateMutation.reset();
            setForm(stageFormFromStage(stage));
            schedule.discard();
            advancement.discard();
          }}
          onSave={() => void save()}
          saving={updateMutation.isPending || schedule.saving || advancement.saving}
          error={saveErrorText ?? advancement.error ?? schedule.error}
          // The tabs above are `?section=` links of THIS form, so the anchor
          // guard would demand a discard just to look at another one. The
          // stage list beside it is buttons, which the guard never saw.
          guardNavigation={false}
        />
      </div>

      <ConfirmDialog
        open={pendingOp !== null}
        onOpenChange={(open) => {
          if (!open) setPendingOp(null);
        }}
        intent={intent}
        onConfirm={runPendingOp}
        pending={opPending}
      />

      {/* The save's own question, so it is not one of `PendingOp`'s: declining
          is not "do nothing" — it keeps the moved matches and still saves the
          rest, which the description says. */}
      <ConfirmDialog
        open={confirmingSchedule}
        onOpenChange={(open) => {
          if (!open && confirmingSchedule) void save(false);
        }}
        intent={scheduleIntent}
        onConfirm={() => save(true)}
      />

      {canUpdateTournament && tournament && transitionMutation.isSuccess && transitionMutation.variables === "live" ? (
        <NextStageTimeDialog stage={stage} stages={stages} tournament={tournament} onChanged={onChanged} />
      ) : null}
    </div>
  );
}
