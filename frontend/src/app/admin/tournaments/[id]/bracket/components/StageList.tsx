"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { MoreHorizontal, Plus } from "lucide-react";

import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { StatusPill } from "@/components/kit/StatusPill";
import {
  SortableGrip,
  SortableRows,
  useSortableRow
} from "@/components/kit/SortableRows";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Progress } from "@/components/ui/progress";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { settleAll } from "@/lib/settle-all";
import {
  groupTournamentStageFlow,
  nextStageOrder,
  phasesBesideAbove
} from "@/lib/tournament/stages";
import adminService from "@/services/admin.service";
import flowService from "@/services/flow.service";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { addStageChanges, defaultRule, type FeedRule } from "@/lib/flow/stageFeed";
import {
  defaultPlace,
  insertObstacle,
  insertStageChanges,
  linkInPhase,
  planReorder,
  samePlan,
  stagePlaces,
  type Obstacle,
  type StagePlace
} from "@/lib/flow/stageOrder";
import { WordedError } from "@/lib/worded-error";
import type { FlowChanges, FlowStageCreate } from "@/types/flow.types";
import type { Stage, StagePairingMode, StageType } from "@/types/tournament.types";

import {
  BRACKET_STAGE_TYPES,
  getProgressPercent,
  getStageStatus,
  getStageStatusTone,
  normalizeMaxRounds,
  STAGE_TYPE_LABELS,
  type StageProgress
} from "@/lib/bracket/projection";
import { ReorderStagesDialog, type StageMove } from "./ReorderStagesDialog";
import { FeedRuleFields, modesFor, type FeedField } from "./stage-settings/FeedRuleFields";

interface StageListProps {
  tournamentId: number;
  /** Already ordered by `order`. */
  stages: Stage[];
  progressByStageId: Map<number, StageProgress>;
  selectedStageId: number | null;
  onSelect: (stageId: number) => void;
  /** Invalidate the hub's stage queries after a write. */
  onChanged: () => void;
}

const DialogField: FeedField = ({ id, label, hint, children }) => (
  <div className="flex flex-col gap-2">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
  </div>
);

const byPhase = (stages: readonly Stage[]) =>
  [...stages].sort((left, right) => left.order - right.order || left.id - right.id);

/**
 * The master column of the Bracket tab: the tournament flow, top to bottom.
 *
 * Selecting a stage is navigation (`?stage=`), not local state, so a stage can
 * be linked to. Order is the seeding order, so it is draggable — the old screen
 * could only reorder by deleting and re-creating a stage.
 */
export function StageList({
  tournamentId,
  stages,
  progressByStageId,
  selectedStageId,
  onSelect,
  onChanged
}: Readonly<StageListProps>) {
  const t = useTranslations("adminBracket.list");
  const tFeed = useTranslations("adminBracket.feed");
  const describeError = useDescribeError();
  const queryClient = useQueryClient();
  const tRoot = useTranslations("adminBracket");
  const tr = (key: string) => tRoot(key as never);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [stageType, setStageType] = useState<StageType>("round_robin");
  const [maxRounds, setMaxRounds] = useState("5");
  const [grandFinalType, setGrandFinalType] = useState<"no_reset" | "with_reset">("no_reset");
  const [pairingMode, setPairingMode] = useState<StagePairingMode>("score");
  const [playoffTeamCount, setPlayoffTeamCount] = useState(4);
  const listed = useMemo(() => byPhase(stages), [stages]);
  // Both untouched until the organizer edits them, so the default place follows the type and the default rule the place.
  const [placeKey, setPlaceKey] = useState<string | null>(null);
  const [edited, setEdited] = useState<{ place: string; rule: FeedRule } | null>(null);
  const flowQuery = useQuery({
    queryKey: adminQueryKeys.tournamentFlow(tournamentId),
    queryFn: () => flowService.getAdmin(tournamentId),
    enabled: stages.length > 0
  });
  // Not a guess while the flow is unknown: the end of the list is the wrong place for a group before a playoff.
  const places = flowQuery.data ? stagePlaces(flowQuery.data, listed, stageType) : [];
  const place = places.find((each) => each.key === placeKey) ?? defaultPlace(places, stageType);
  // The rule reads the stage above it: the one this stage goes after, or this stage when it is put in front of another.
  // It has no groups yet, so a rule per group is offered to every type that can get them.
  const ruleSource: Pick<Stage, "items" | "stage_type"> | undefined = place?.before
    ? { items: BRACKET_STAGE_TYPES.includes(stageType) ? [] : new Array(2), stage_type: stageType }
    : (place?.after ?? undefined);
  const ruleTargetType = place?.before?.stage_type ?? stageType;
  const feedRule =
    edited && ruleSource && edited.place === place?.key && modesFor(ruleSource).includes(edited.rule.mode)
      ? edited.rule
      : (place?.rule ?? defaultRule(place?.before ? undefined : ruleSource));
  // Applied while the reorder PATCHes are in flight, so the row stays where it
  // was dropped instead of snapping back until the refetch lands.
  const [pendingOrder, setPendingOrder] = useState<number[] | null>(null);
  // A drag against the flow, waiting for the organizer's yes.
  const [move, setMove] = useState<StageMove | null>(null);

  const readFlow = () =>
    queryClient.fetchQuery({
      queryKey: adminQueryKeys.tournamentFlow(tournamentId),
      queryFn: () => flowService.getAdmin(tournamentId),
      staleTime: 0
    });
  // Fresh, not cached: what gets rewired, and whether it may be, is decided from it.
  const readBracket = async () => {
    const [graph, stages, progress] = await Promise.all([
      readFlow(),
      queryClient.fetchQuery({
        queryKey: adminQueryKeys.stages(tournamentId),
        queryFn: () => adminService.getStages(tournamentId),
        staleTime: 0
      }),
      queryClient.fetchQuery({
        queryKey: adminQueryKeys.stagesProgress(tournamentId),
        queryFn: () => adminService.getStagesProgress(tournamentId),
        staleTime: 0
      })
    ]);
    const layouts = await Promise.all(
      stages
        .filter((stage) => stage.has_custom_bracket)
        .map(async (stage) => {
          const { template } = await adminService.getStageBracketTemplate(stage.id);
          return [stage.id, { upper: template?.upper_seeds ?? 0, lower: template?.lower_seeds ?? 0 }] as const;
        })
    );
    const matches = new Set(progress.filter((each) => each.total > 0).map((each) => each.stage_id));
    return { graph, listed: byPhase(stages), facts: { matches, layouts: new Map(layouts) } };
  };
  const refusal = (obstacle: Obstacle): WordedError => {
    if (obstacle.kind === "started") return new WordedError(t("startedStays", { name: obstacle.stage.name }));
    if (obstacle.kind === "unsupported") return new WordedError(t("reorderInFlow"));
    if (obstacle.kind === "split") {
      return new WordedError(t("splitLost", { name: obstacle.stage, owner: obstacle.owner.name }));
    }
    const key = ({ matches: "clearMatchesFirst", teams: "clearTeamsFirst", layout: "resetLayoutFirst" } as const)[obstacle.by];
    return new WordedError(t(key, { name: obstacle.stage.name }));
  };
  const applyFlow = async (changes: FlowChanges) => {
    const saved = await flowService.applyChanges(tournamentId, changes);
    queryClient.setQueryData(adminQueryKeys.tournamentFlow(tournamentId), saved);
    return saved;
  };

  const placeLabel = ({ after, before, key }: StagePlace): string => {
    const label = after ? t("after", { name: after.name }) : t(stageType === "individual_swiss" ? "afterRegistration" : "afterTeams");
    const shared = places.some((other) => other.after === after && other.key !== key);
    return before && shared ? t("afterBefore", { place: label, name: before.name }) : label;
  };

  const resetForm = () => {
    setName("");
    setStageType("round_robin");
    setMaxRounds("5");
    setGrandFinalType("no_reset");
    setPairingMode("score");
    setPlayoffTeamCount(4);
    setPlaceKey(null);
    setEdited(null);
  };

  const createMutation = useMutation({
    // The dialog says it.
    meta: { suppressErrorToast: true },
    mutationFn: async (): Promise<number | null> => {
      const bracket = stages.length > 0 ? await readBracket() : null;
      const spot =
        bracket && stagePlaces(bracket.graph, bracket.listed, stageType).find((each) => each.key === place?.key);
      if (bracket && !spot) throw new WordedError(t("placeGone"));
      const body = {
        name: name.trim(),
        stage_type: stageType,
        max_rounds: normalizeMaxRounds(maxRounds),
        order: spot?.before?.order ?? nextStageOrder(bracket?.listed ?? []),
        de_grand_final_type: stageType === "double_elimination" ? grandFinalType : "no_reset",
        ...(stageType === "individual_swiss"
          ? { pairing_mode: pairingMode, playoff_team_count: playoffTeamCount }
          : {})
      };
      // The first stage is wired by the server; a later one is created with its input in one flow edit.
      if (!bracket || !spot) return (await adminService.createStage(tournamentId, body)).id;
      const { graph, listed: current, facts } = bracket;
      const added = {
        name: body.name,
        stage: body as FlowStageCreate,
        rule: { ...feedRule, upper: ruleTargetType === "double_elimination" ? feedRule.upper : null },
        filterName: tFeed("filterName")
      };
      const { after, before } = spot;
      const obstacle = before && insertObstacle({ graph, name: body.name, type: stageType, before, rule: added.rule, facts });
      if (obstacle) throw refusal(obstacle);
      const saved = await applyFlow(
        before
          ? insertStageChanges({ ...added, graph, stages: current, before })
          : addStageChanges({ ...added, source: graph.nodes.find((node) => node.id === after?.node_id) ?? null })
      );
      const created = saved.nodes.find(
        (node) => node.stage_id !== null && !current.some((stage) => stage.id === node.stage_id)
      );
      return created?.stage_id ?? null;
    },
    onSuccess: (stageId) => {
      onChanged();
      if (stageId !== null) onSelect(stageId);
      setCreateOpen(false);
      resetForm();
    }
  });

  const reorderMutation = useMutation({
    meta: { errorTitle: t("reorderError") },
    mutationFn: (orders: Record<string, number>) =>
      settleAll(Object.entries(orders).map(([id, order]) => adminService.updateStage(Number(id), { order }))),
    // Refused or not, some of the updates may be in: the list shows what the server has.
    onSettled: () => {
      setPendingOrder(null);
      onChanged();
    }
  });

  const planMove = async ({ arrangement, moved }: Pick<StageMove, "arrangement" | "moved">) => {
    const { graph, listed: current, facts } = await readBracket();
    const next = arrangement.flatMap((id) => current.find((stage) => stage.id === id) ?? []);
    const now = current.find((stage) => stage.id === moved.id);
    if (!now || next.length !== current.length) throw new WordedError(t("dragAgain"));
    const plan = planReorder(graph, current, next, now, facts);
    if (plan.kind !== "order" && plan.kind !== "rewire") throw refusal(plan);
    return plan;
  };
  const planMutation = useMutation({
    meta: { errorTitle: t("reorderError") },
    mutationFn: planMove,
    onError: () => setPendingOrder(null)
  });

  const closeMove = () => {
    setMove(null);
    setPendingOrder(null);
  };
  const rewireMutation = useMutation({
    meta: { errorTitle: t("reorderError") },
    /** The plan to ask about instead, when somebody edited the flow while the question was open; null once written. */
    mutationFn: async (asked: StageMove): Promise<StageMove | null> => {
      const plan = await planMove(asked);
      if (plan.kind === "order") throw new WordedError(t("dragAgain"));
      if (!samePlan(plan, asked.plan)) {
        const moved = plan.next.waves.flat().find((stage) => stage.id === asked.moved.id) ?? asked.moved;
        return { ...asked, moved, plan, replanned: true };
      }
      await applyFlow(plan.changes);
      return null;
    },
    onSuccess: (replanned) => {
      if (replanned) return setMove(replanned);
      closeMove();
      onChanged();
    },
    onError: () => {
      closeMove();
      onChanged();
    }
  });

  const phaseMutation = useMutation({
    meta: { errorTitle: t("phaseError") },
    mutationFn: async ({ stage, mode }: { stage: Stage; mode: "parallel" | "after" }) => {
      // "After" keeps the order of the list, so it cannot go against the flow.
      const link = mode === "parallel" ? linkInPhase(await readFlow(), listed, stage.id) : null;
      if (link) throw new WordedError(t("parallelLinked", { fed: link.fed.name, feeder: link.feeder.name }));
      await settleAll(
        [...phasesBesideAbove(listed, stage.id, mode)].map(([id, order]) => adminService.updateStage(id, { order }))
      );
    },
    onSettled: () => onChanged()
  });

  const ordered = useMemo(() => {
    if (!pendingOrder) return listed;
    const byId = new Map(stages.map((stage) => [stage.id, stage]));
    const moved = pendingOrder
      .map((id) => byId.get(id))
      .filter((stage): stage is Stage => stage !== undefined);
    return moved.length === stages.length ? moved : stages;
  }, [listed, pendingOrder, stages]);

  // `order` keeps gaps after a delete or a split, so the organizer sees the phase's place in the flow instead.
  const phaseNumbers = useMemo(
    () =>
      new Map(
        groupTournamentStageFlow(stages).flatMap((wave, index) => wave.map((stage) => [stage.id, index + 1] as const))
      ),
    [stages]
  );

  const dirty =
    name.trim().length > 0 ||
    stageType !== "round_robin" ||
    maxRounds !== "5" ||
    grandFinalType !== "no_reset" ||
    pairingMode !== "score" ||
    playoffTeamCount !== 4 ||
    placeKey !== null ||
    edited !== null;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <p className="text-sm font-semibold text-foreground">{t("flow")}</p>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="size-4" aria-hidden />
          {t("add")}
        </Button>
      </div>

      {stages.length > 0 ? (
        <>
          <SortableRows
            className="flex flex-col gap-1 p-2"
            items={ordered}
            getId={(stage) => String(stage.id)}
            onReorder={(next, moved) => {
              const arrangement = next.map((stage) => stage.id);
              setPendingOrder(arrangement);
              planMutation.mutate(
                { arrangement, moved },
                {
                  onSuccess: (plan) => {
                    if (plan.kind === "order") reorderMutation.mutate(plan.orders);
                    else setMove({ arrangement, moved, plan, replanned: false });
                  }
                }
              );
            }}
          >
            {(stage) => {
              const index = ordered.indexOf(stage);
              return (
                <StageCard
                  key={stage.id}
                  stage={stage}
                  phase={phaseNumbers.get(stage.id) ?? index + 1}
                  above={index > 0 ? ordered[index - 1] : undefined}
                  progress={progressByStageId.get(stage.id)}
                  selected={selectedStageId === stage.id}
                  onSelect={() => onSelect(stage.id)}
                  onPhase={(mode) => phaseMutation.mutate({ stage, mode })}
                />
              );
            }}
          </SortableRows>
          {stages.length > 1 ? (
            <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
              {t("drag")}
            </p>
          ) : null}
        </>
      ) : null}

      <ReorderStagesDialog
        move={move}
        pending={rewireMutation.isPending}
        onCancel={closeMove}
        onConfirm={() => {
          if (move) rewireMutation.mutate(move);
        }}
      />

      <EntityFormDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            createMutation.reset();
            resetForm();
          }
        }}
        title={t("dialogTitle")}
        submitLabel={t("submit")}
        submittingLabel={t("submitting")}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!name.trim()) return;
          createMutation.mutate();
        }}
        isSubmitting={createMutation.isPending}
        submitDisabled={stages.length > 0 && !flowQuery.data}
        errorMessage={
          createMutation.isError ? describeError(createMutation.error).message : undefined
        }
        isDirty={dirty}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="new-stage-name">{t("name")}</Label>
            <Input
              id="new-stage-name"
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="new-stage-type">{t("type")}</Label>
            <Select value={stageType} onValueChange={(value) => setStageType(value as StageType)}>
              <SelectTrigger id="new-stage-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.keys(STAGE_TYPE_LABELS).map((value) => (
                  <SelectItem key={value} value={value}>
                    {tr(`labels.types.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {stageType === "swiss" || stageType === "individual_swiss" ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="new-stage-max-rounds">{t("swissRounds")}</Label>
              <NumberInput
                id="new-stage-max-rounds"
                integer
                min={1}
                value={maxRounds === "" ? null : Number(maxRounds)}
                onValueChange={(next) => setMaxRounds(next == null ? "" : String(next))}
              />
            </div>
          ) : null}

          {stageType === "individual_swiss" ? (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-stage-pairing">{t("pairingMode")}</Label>
                <Select
                  value={pairingMode}
                  onValueChange={(value) => setPairingMode(value as StagePairingMode)}
                >
                  <SelectTrigger id="new-stage-pairing">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="score">{t("pairingScore")}</SelectItem>
                    <SelectItem value="balance">{t("pairingBalance")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-stage-playoff">{t("playoffTeams")}</Label>
                <NumberInput
                  id="new-stage-playoff"
                  integer
                  min={1}
                  value={playoffTeamCount}
                  onValueChange={(next) => setPlayoffTeamCount(next ?? 4)}
                />
              </div>
            </>
          ) : null}

          {stageType === "double_elimination" ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="new-stage-grand-final">{t("grandFinal")}</Label>
              <Select
                value={grandFinalType}
                onValueChange={(value) =>
                  setGrandFinalType(value as "no_reset" | "with_reset")
                }
              >
                <SelectTrigger id="new-stage-grand-final">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="no_reset">
                    {t("noReset")}
                  </SelectItem>
                  <SelectItem value="with_reset">
                    {t("withReset")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {stages.length > 0 && !flowQuery.data ? (
            flowQuery.isError ? (
              <LoadErrorNote error={flowQuery.error} onRetry={() => void flowQuery.refetch()} />
            ) : (
              <Skeleton className="h-16 w-full" />
            )
          ) : null}

          {place && ruleSource ? (
            <>
              <Separator />
              <DialogField id="new-stage-place" label={t("place")}>
                <Select value={place.key} onValueChange={setPlaceKey}>
                  <SelectTrigger id="new-stage-place">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {places.map((each) => (
                      <SelectItem key={each.key} value={each.key}>
                        {placeLabel(each)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </DialogField>
              <p className="text-sm font-semibold text-foreground">
                {place.before
                  ? tFeed("advanceInto", { stage: place.before.name })
                  : tFeed("advanceFrom", { stage: place.after?.name ?? "" })}
              </p>
              <FeedRuleFields
                ids="new-stage-feed"
                rule={feedRule}
                source={ruleSource}
                targetStageType={ruleTargetType}
                Field={DialogField}
                onChange={(patch) => setEdited({ place: place.key, rule: { ...feedRule, ...patch } })}
              />
            </>
          ) : null}
        </div>
      </EntityFormDialog>
    </Card>
  );
}

function StageCard({
  stage,
  phase,
  above,
  progress,
  selected,
  onSelect,
  onPhase
}: Readonly<{
  stage: Stage;
  /** The phase's place in the flow, from 1; not the stored `order`. */
  phase: number;
  /** The stage listed right above: the one this stage can run beside or after. */
  above: Stage | undefined;
  progress: StageProgress | undefined;
  selected: boolean;
  onSelect: () => void;
  onPhase: (mode: "parallel" | "after") => void;
}>) {
  const t = useTranslations("adminBracket.list");
  const side = above && stage.order === above.order ? "parallel" : "after";
  const tRoot = useTranslations("adminBracket");
  const tr = (key: string) => tRoot(key as never);
  const { ref, style, handleProps } = useSortableRow(String(stage.id));
  const hasEncounters = (progress?.total ?? 0) > 0;
  const status = getStageStatus(stage, hasEncounters);
  // Completed is where every stage ends up and draft is where it starts: only
  // a stage captains are playing (or about to) earns a pill.
  const showStatus = status === "Active" || status === "Preview";

  // The select button covers the row (it owns the hover, the selected fill and
  // the focus ring), the grip sits above it, and the content beneath is
  // decoration: the button carries the stage name for assistive tech.
  return (
    <div ref={ref} style={style} className="relative flex items-start gap-2 p-2">
      <SortableGrip
        className="relative z-10"
        handleProps={handleProps}
        label={t("reorder", { name: stage.name })}
      />
      <RowButton
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className="absolute inset-0 rounded-lg"
      >
        <span className="sr-only">{stage.name}</span>
      </RowButton>

      <div className="pointer-events-none relative min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p aria-hidden className="min-w-0 truncate text-sm font-semibold text-foreground">
            {stage.name}
          </p>
          {showStatus ? (
            <StatusPill tone={getStageStatusTone(stage, hasEncounters)} className="shrink-0">
              {tr(`extra.statuses.${status.toLowerCase()}`)}
            </StatusPill>
          ) : null}
        </div>

        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
          {t("phase", { number: phase })}
        </p>

        {progress && progress.total > 0 ? (
          <div className="mt-2 flex items-center gap-2">
            <Progress
              value={getProgressPercent(progress.completed, progress.total)}
              size="sm"
              className="flex-1"
              aria-label={t("progress", { completed: progress.completed, total: progress.total })}
            />
            <span aria-hidden className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {progress.completed}/{progress.total}
            </span>
          </div>
        ) : null}
      </div>
      {above ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="relative z-10 shrink-0"
              aria-label={t("phaseMenu", { name: stage.name })}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("phase", { number: phase })}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={side}
              // Picking the checked side again must not move anything: "after" would shift every stage below.
              onValueChange={(mode) => {
                if (mode !== side) onPhase(mode as "parallel" | "after");
              }}
            >
              <DropdownMenuRadioItem value="parallel">{t("inParallel", { name: above.name })}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="after">{t("after", { name: above.name })}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
