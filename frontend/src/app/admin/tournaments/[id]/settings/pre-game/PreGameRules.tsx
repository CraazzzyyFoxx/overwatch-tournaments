"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";

import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { SettingGroup } from "@/components/kit/SettingRow";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { TrialMatchDialog } from "@/components/pick-ban/TrialMatchDialog";
import { useQueryParams } from "@/hooks/useQueryParams";
import { ApiError } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import {
  WHOLE_TOURNAMENT,
  addScope,
  cellsOf,
  copyPlan,
  fewestOffered,
  groupByRules,
  ignoredExceptions,
  reachedBy,
  readPlan,
  removeScope,
  roundScope,
  rowInput,
  rulesAt,
  scopeKey,
  setRules,
  suggestPool,
  tableRounds,
  type PlanContext,
  type PlanMap,
  type PlanScope
} from "@/lib/tournament/pre-game-plan";
import { playsByRound } from "@/lib/tournament/pre-game-rules";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { getTournamentWorkspaceQueryKeys } from "@/lib/tournament/workspace-query-keys";
import { cn } from "@/lib/utils";
import pickBanService from "@/services/pickBan.service";
import type {
  PickBanKind,
  PickBanPreset,
  PickBanProblem,
  PickBanRound,
  PickBanRulesDocument,
  PickBanRulesSource,
  Tournament
} from "@/types/tournament.types";

import { CopyRules } from "./CopyRules";
import { HeroRulesSection } from "./HeroRulesSection";
import { ItemToggles, type CatalogueItem } from "./ItemToggles";
import { MapRulesSection } from "./MapRulesSection";
import { MatchPreview } from "./MatchPreview";
import { ReadyLine } from "./ReadyLine";
import { RoundMaps } from "./RoundMaps";
import { RulesInWords, type AnnouncedRules } from "./RulesInWords";
import { ScopeBar } from "./ScopeBar";
import { usePreGamePlan } from "./usePreGamePlan";
import { isAt, useRulesPreview } from "./useRulesPreview";
import { fetchTournamentRounds, type TournamentRounds } from "./useTournamentRounds";

/** Two bans before and after a best-of-3's three maps: the pool most formats are written for. */
const SPARE_MAPS = 4;

/** What the tournament's game offers to pick and ban. */
export interface GameItems {
  maps: PlanMap[];
  mapItems: CatalogueItem[];
  /** The maps, and the modes of a game that names a mode apart from its map. */
  poolItems: CatalogueItem[];
  heroItems: CatalogueItem[];
}

const keyOf = (round: PickBanRound) => scopeKey(roundScope(round));

/** Scrolls once the change that revealed the target is on screen. */
const showBlock = (id: string) =>
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "center" }));

export function PreGameRules({
  tournament,
  rules,
  layout,
  items,
  presets
}: Readonly<{
  tournament: Tournament;
  rules: PickBanRulesDocument;
  layout: TournamentRounds;
  items: GameItems;
  presets: readonly PickBanPreset[];
}>) {
  const t = useTranslations("pickBan.admin");
  const queryClient = useQueryClient();
  const describeError = useDescribeError();
  const reportUnsaved = useUnsavedReporter();
  const { searchParams, setParams } = useQueryParams({ shallow: true, resetOnChange: [] });
  const [trying, setTrying] = useState(false);
  const [refused, setRefused] = useState(false);
  // A format returned to brings back its own settings, but never those of a draft that is gone.
  const [draftNumber, setDraftNumber] = useState(0);
  const startOver = () => setDraftNumber((current) => current + 1);

  const { rounds } = layout;
  const context = useMemo((): PlanContext => {
    const groups = new Map(items.maps.map((map) => [map.id, map.group]));
    return {
      rounds,
      lobbyStageIds: layout.lobbyStageIds,
      heroIds: items.heroItems.map((hero) => hero.id),
      groupOf: (id) => groups.get(id) ?? null
    };
  }, [rounds, layout.lobbyStageIds, items]);
  const { plan, edit, configs, revision, dirty, discard } = usePreGamePlan(rules, context);

  // Exceptions of rounds the bracket does not have (any more) are kept, but there is nothing to show them by.
  const listed = plan.scopes.filter(({ scope: { stageId, round: number }, scope: one }) =>
    number == null
      ? stageId == null || layout.stages.some(({ stage }) => stage.id === stageId)
      : rounds.some((each) => keyOf(each) === scopeKey(one))
  );
  const scopes = new Map(listed.map((one) => [scopeKey(one.scope), one.scope]));
  /** The exception a round plays by, else the whole tournament. */
  const scopeOf = (round: PickBanRound): PlanScope =>
    scopes.get(keyOf(round)) ??
    scopes.get(scopeKey({ stageId: round.stage_id, round: null, thirdPlace: false })) ??
    WHOLE_TOURNAMENT;
  const scope = scopes.get(searchParams?.get("scope") ?? "") ?? WHOLE_TOURNAMENT;
  const covered = (one: PlanScope) =>
    rounds.find((round) => scopeKey(scopeOf(round)) === scopeKey(one));
  const round =
    rounds.find((one) => keyOf(one) === searchParams?.get("round")) ??
    covered(scope) ??
    rounds[0] ??
    null;

  // Round 2 of a single elimination is another match than round 2 of a double one.
  const formats = new Map(layout.stages.map(({ stage }) => [stage.id, stage.stage_type]));
  const outdated = rounds.filter((one) =>
    rules.configs.some(
      (row) =>
        row.stage_id === one.stage_id &&
        row.round === one.round &&
        row.third_place === one.third_place &&
        row.stage_type != null &&
        row.stage_type !== formats.get(one.stage_id)
    )
  );

  const maps = rulesAt(plan, "map", scope);
  const heroes = rulesAt(plan, CHARACTER_PICK_BAN_KIND, scope);
  const chosen = plan.scopes.some((one) => one.map != null || one.hero != null);
  const inTable = tableRounds(plan, rounds);
  const reached = reachedBy(plan, "map", scope, rounds);
  const bestOfs = (reached.length > 0 ? reached : rounds).map((one) => one.best_of);
  const playing = rounds.filter((one) =>
    (["map", CHARACTER_PICK_BAN_KIND] as const).some(
      (kind) => (rulesAt(plan, kind, roundScope(one)).rules?.format ?? "none") !== "none"
    )
  ).length;

  const preview = useRulesPreview({
    tournamentId: tournament.id,
    plan,
    configs,
    rounds,
    round,
    enabled: chosen
  });

  const showSaved = (saved: PickBanRulesDocument) => {
    queryClient.setQueryData(tournamentQueryKeys.pickBanRules(tournament.id), saved);
    notify.success(t("saved"));
    void queryClient.invalidateQueries({
      queryKey: getTournamentWorkspaceQueryKeys(tournament.id).readiness
    });
  };
  /** After a refusal: the page may be behind the rules, and a discarded edit must show the current ones. */
  const readAgain = () =>
    void queryClient.invalidateQueries({
      queryKey: tournamentQueryKeys.pickBanRules(tournament.id)
    });
  const save = useMutation({
    // The save bar says it.
    meta: { suppressErrorToast: true },
    mutationFn: () => pickBanService.saveRules(tournament.id, { configs, revision }),
    onSuccess: (saved) => {
      showSaved(saved);
      discard();
    },
    onError: readAgain
  });
  /** The `outdated` rounds are fine as they are. Sends the saved rows: the plan may have regrouped them. */
  const keep = useMutation({
    // `onError` toasts it; the title takes that toast away once a save works.
    meta: { suppressErrorToast: true, errorTitle: t("saveFailed") },
    mutationFn: () =>
      pickBanService.saveRules(tournament.id, {
        configs: rules.configs.map(rowInput),
        revision: rules.revision
      }),
    onSuccess: showSaved,
    onError: (error) => {
      readAgain();
      if (isConflict(error)) notify.error(t("ready.keepConflict"));
      else notify.apiError(error, { title: t("saveFailed") });
    }
  });
  const copy = useMutation({
    meta: { errorTitle: t("copy.failed") },
    mutationFn: (source: PickBanRulesSource) =>
      Promise.all([
        pickBanService.getRules(source.tournament_id),
        fetchTournamentRounds(source.tournament_id)
      ]),
    onSuccess: ([theirs, from], source) => {
      const to = { stageIds: layout.stages.map((one) => one.stage.id), rounds };
      const read = readPlan(theirs.configs, {
        ...context,
        rounds: from.rounds,
        lobbyStageIds: from.lobbyStageIds
      });
      edit((current) => copyPlan(read, from, current, to));
      startOver();
      setParams({ scope: null, round: null });
      notify.success(t("copy.done", { name: source.name }));
    }
  });

  const ignored = ignoredExceptions(plan, configs);
  let saveError: string | null = null;
  if (refused && ignored.length > 0) {
    saveError = t("emptyList", { scopes: ignored.map(layout.scopeName).join(", ") });
  } else if (save.error != null) {
    saveError = isConflict(save.error) ? t("conflict") : describeError(save.error).message;
  }

  function selectScope(next: PlanScope) {
    const shown =
      round != null && scopeKey(scopeOf(round)) === scopeKey(next) ? round : covered(next);
    setParams({
      scope: next.stageId == null ? null : scopeKey(next),
      round: shown == null ? null : keyOf(shown)
    });
  }

  /** A fresh exception: the round to show is the one it was made for, before the plan knows the scope. */
  function add(next: PlanScope) {
    edit((current) => addScope(current, next));
    const first = rounds.find((one) => one.stage_id === next.stageId);
    setParams({
      scope: scopeKey(next),
      round: next.round != null ? scopeKey(next) : first == null ? null : keyOf(first)
    });
  }

  function show(problem: PickBanProblem) {
    const at = rounds.find((one) => isAt(problem, one));
    if (at == null) return;
    const where = scopeOf(at);
    setParams({ scope: where.stageId == null ? null : scopeKey(where), round: keyOf(at) });
    if (problem.code === "not_configured" || problem.code === "ruleset_invalid") {
      showBlock(problem.kind === "map" ? "maps" : "bans");
    } else showBlock(inTable.includes(at) ? `round-${keyOf(at)}` : "pool");
  }

  const follow = (kind: PickBanKind) =>
    scope.stageId == null
      ? null
      : {
          own: plan.scopes.find((one) => scopeKey(one.scope) === scopeKey(scope))?.[kind] != null,
          onReset: () => edit((current) => setRules(current, kind, scope, null))
        };

  const flatPool =
    maps.rules != null && maps.rules.format !== "none" && !playsByRound(maps.rules)
      ? maps.rules
      : null;
  const nameOf = (id: number) => items.poolItems.find((item) => item.id === id)?.name ?? `#${id}`;
  const announced = groupByRules(plan, rounds).map((group): AnnouncedRules => {
    const byRound = group.map != null && playsByRound(group.map);
    return {
      name: group.scope.stageId == null ? null : layout.scopeName(group.scope),
      shown: round == null || group.rounds.includes(round),
      maps: group.map,
      heroes: group.hero,
      pool: group.map == null || byRound ? [] : group.map.items.map(nameOf),
      rounds: byRound
        ? group.rounds.map((one) => ({
            name: layout.scopeName(roundScope(one)),
            maps: cellsOf(plan, one).map((cell) => cell.maps.map(nameOf))
          }))
        : []
    };
  });

  return (
    <div className="flex flex-col gap-4">
      {/* What is changed while a save or a copy is on its way would be lost under its answer. */}
      <div
        inert={save.isPending || keep.isPending || copy.isPending}
        className="@container flex flex-col gap-4"
      >
        {layout.error ? <LoadErrorNote title={t("loadFailed")} error={layout.error} onRetry={layout.retry} /> : null}
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div
            role="status"
            aria-busy={preview.stale}
            className={cn(
              "min-w-0 flex-1 basis-80 py-1 transition-opacity",
              preview.stale && "opacity-60"
            )}
          >
            {preview.error ? null : (
              <ReadyLine
                problems={preview.problems}
                outdated={outdated}
                rounds={rounds}
                playing={playing}
                chosen={chosen}
                roundName={layout.roundName}
                scopeName={layout.scopeName}
                onShow={show}
                onKeep={dirty ? null : () => keep.mutate()}
              />
            )}
          </div>
          <CopyRules sources={rules.sources} pending={copy.isPending} onCopy={copy.mutate} />
        </div>
        {rounds.length > 1 ? (
          <ScopeBar
            scopes={listed}
            selected={scope}
            layout={layout}
            onSelect={selectScope}
            onAdd={add}
            onRemove={(gone) => {
              edit((held) => removeScope(held, gone));
              startOver();
              setParams({ scope: null });
            }}
          />
        ) : null}
        <div className="grid items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_23rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {/* A game with a single map has nothing to pick. */}
            {items.poolItems.length > 1 || maps.rules != null ? (
              <MapRulesSection
                key={`maps-${draftNumber}`}
                tournamentId={tournament.id}
                discipline={tournament.discipline}
                scope={scopeKey(scope)}
                rules={maps.rules}
                follow={follow("map")}
                presets={presets}
                maps={items.maps}
                catalogue={items.poolItems}
                bestOfs={bestOfs}
                fewestMaps={fewestOffered(plan, reached)}
                onChange={(next) => edit((current) => setRules(current, "map", scope, next))}
              />
            ) : null}
            <HeroRulesSection
              key={`heroes-${draftNumber}`}
              tournamentId={tournament.id}
              discipline={tournament.discipline}
              scope={scopeKey(scope)}
              rules={heroes.rules}
              rounds={reachedBy(plan, CHARACTER_PICK_BAN_KIND, scope, rounds)}
              layout={layout}
              follow={follow(CHARACTER_PICK_BAN_KIND)}
              presets={presets}
              catalogue={items.heroItems}
              teamSize={tournament.roster_shape?.team_size ?? 5}
              onChange={(next) =>
                edit((current) => setRules(current, CHARACTER_PICK_BAN_KIND, scope, next))
              }
            />
          </div>
          <div className="min-w-0 @4xl:sticky @4xl:top-16 @4xl:max-h-[calc(100dvh-5rem)] @4xl:overflow-y-auto">
            <MatchPreview
              discipline={tournament.discipline}
              example={preview.example}
              stale={preview.stale}
              chosen={chosen}
              round={round}
              stages={layout.stages}
              roundName={layout.roundName}
              otherRules={
                round == null || scopeKey(scopeOf(round)) === scopeKey(scope)
                  ? null
                  : { onOpen: () => selectScope(scopeOf(round)) }
              }
              maps={items.poolItems}
              heroes={items.heroItems}
              error={preview.error}
              onRetry={preview.retry}
              onSelectRound={(key) => setParams({ round: key })}
              onWinner={preview.setWinner}
              onShuffle={preview.shuffle}
              onTry={() => setTrying(true)}
            >
              <RulesInWords
                rules={announced}
                mapItems={items.poolItems}
                heroItems={items.heroItems}
              />
            </MatchPreview>
          </div>
        </div>
        {maps.rules != null && playsByRound(maps.rules) && inTable.length > 0 ? (
          <RoundMaps
            plan={plan}
            stages={layout.stages}
            rounds={inTable}
            maps={items.maps}
            catalogue={items.mapItems}
            roundName={layout.roundName}
            selected={round == null ? null : keyOf(round)}
            onSelect={(key) => setParams({ round: key })}
            onChange={(cells) => edit((current) => ({ ...current, cells }))}
          />
        ) : null}
        {flatPool != null ? (
          <SettingGroup
            id="pool"
            title={t("pool.title")}
            summary={t("pool.count", { count: flatPool.items.length })}
            description={
              <>
                {t(flatPool.format === "loser" ? "pool.hintLoser" : "pool.hint")}
                {items.poolItems.length > items.mapItems.length ? ` ${t("pool.hintModes")}` : null}
              </>
            }
            actions={
              flatPool.items.length === 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    edit((current) =>
                      setRules(current, "map", scope, {
                        ...flatPool,
                        items: suggestPool(items.maps, Math.max(3, ...bestOfs) + SPARE_MAPS)
                      })
                    )
                  }
                >
                  <Sparkles aria-hidden />
                  {t("rounds.autofill")}
                </Button>
              ) : undefined
            }
          >
            <ItemToggles
              kind="map"
              items={items.poolItems}
              chosen={flatPool.items}
              wholeGroups
              onChange={(next) =>
                edit((current) => setRules(current, "map", scope, { ...flatPool, items: next }))
              }
            />
          </SettingGroup>
        ) : null}
      </div>
      {round != null ? (
        <TrialMatchDialog
          open={trying}
          onOpenChange={setTrying}
          tournamentId={tournament.id}
          workspaceId={tournament.workspace_id}
          discipline={tournament.discipline}
          title={layout.scopeName(roundScope(round))}
          configs={configs}
          round={round}
        />
      ) : null}
      <SaveBar
        dirty={dirty}
        summary={t("unsaved")}
        error={saveError}
        saving={save.isPending}
        onDiscard={() => {
          discard();
          startOver();
          setRefused(false);
          save.reset();
          void queryClient.invalidateQueries({
            queryKey: tournamentQueryKeys.pickBanRules(tournament.id)
          });
        }}
        onSave={() => {
          setRefused(ignored.length > 0);
          if (ignored.length === 0) save.mutate();
        }}
        onDirtyChange={reportUnsaved}
      />
    </div>
  );
}

/** Somebody else saved the rules since this page read them. */
const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409;
