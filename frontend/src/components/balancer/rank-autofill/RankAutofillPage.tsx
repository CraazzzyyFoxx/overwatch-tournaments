"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import adminService from "@/services/admin.service";

import {
  defaultRankAutofillStages,
  moveStageBySource,
  setStageEnabled,
  setStageLookback,
  setStageOwValue
} from "./rank-autofill-stages";
import {
  hasMismatch,
  planPlayer,
  playerLabel,
  roleKey,
  typedRanks,
  withEdit,
  withoutPlayers,
  type PlayerPlan,
  type RankEdits
} from "./ranks-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useTournamentDivisionGridVersion } from "@/hooks/useCurrentWorkspace";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { ApiError } from "@/lib/api/error";
import balancerAdminService from "@/services/balancer-admin.service";
import type {
  RegistrationRankAutofillPlayer,
  RegistrationRankAutofillRequest,
  RegistrationTypedRank
} from "@/types/balancer-admin.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

import { RankAutofillStageList } from "./_components/RankAutofillStageList";
import { RanksTable } from "./_components/RanksTable";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";

interface SaveRequest {
  registration_ids: number[];
  add_to_balancer: boolean;
  ranks: RegistrationTypedRank[];
}

const NO_PLAYERS: RegistrationRankAutofillPlayer[] = [];
const NO_GRID: DivisionGrid = { tiers: [] };

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(handle);
  }, [value, delay]);
  return debounced;
}

/** A labelled checkbox of the page's settings. */
function Option({
  checked,
  onChange,
  label,
  title
}: Readonly<{ checked: boolean; onChange: (checked: boolean) => void; label: string; title?: string }>) {
  return (
    <label className="flex cursor-pointer items-center gap-2" title={title}>
      <Checkbox checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      <span className="text-caption text-muted-foreground select-none">{label}</span>
    </label>
  );
}

interface RankAutofillPageProps {
  tournamentId: number | null;
  registrationNodeId: number | null;
  /** Whether moving to another node now would lose typed ranks. */
  onUnsavedChange?: (unsaved: boolean) => void;
}

/** Everything on the page belongs to one node's entries, the typed ranks first of all: another node starts afresh. */
export default function RankAutofillPage(props: Readonly<RankAutofillPageProps>) {
  return <NodeRanks key={`${props.tournamentId}:${props.registrationNodeId}`} {...props} />;
}

/**
 * The ranks of one registration node's entries (`?node=`): a line per player and role with what the
 * sources suggest and the rank that will be saved. The chain only fills in the fields' first values;
 * what is saved is what the fields show.
 */
function NodeRanks({ tournamentId, registrationNodeId, onUnsavedChange }: Readonly<RankAutofillPageProps>) {
  const t = useTranslations("rankAutofill");
  const tCommon = useTranslations("common");
  const describeError = useDescribeError();
  const queryClient = useQueryClient();
  const tournament = useQuery({
    queryKey: adminQueryKeys.tournament(tournamentId),
    queryFn: () => adminService.getTournament(tournamentId!),
    enabled: tournamentId !== null
  }).data;
  // The tournament's own game names and draws the roles; its own grid, the ranks.
  const ontology =
    useDisciplineMetadata(tournament?.workspace_id ?? "all", tournament?.discipline ?? null).data ?? null;
  const grid =
    useTournamentDivisionGridVersion(
      tournament?.discipline,
      tournament?.division_grid_version_id,
      tournament?.division_grid_version
    ) ?? NO_GRID;

  const [stages, setStages] = useState(() => defaultRankAutofillStages());
  const [overwrite, setOverwrite] = useState(false);
  const [allowPartial, setAllowPartial] = useState(false);
  const [addToBalancer, setAddToBalancer] = useState(true);
  const [chainOpen, setChainOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Bringing hundreds of lines back must not hold up the next letter.
  const deferredSearch = useDeferredValue(search);
  const [mismatchOnly, setMismatchOnly] = useState(false);
  // Both are kept apart from the preview, so a refetch or a filter takes nothing the organizer did.
  const [edits, setEdits] = useState<RankEdits>({});
  // The saved rank under each typed one when he began typing: what a save says it replaces. Only a refused save, which
  // names the players, moves it on.
  const [seen, setSeen] = useState<RankEdits>({});
  // What a refused save took for the saved ranks: the lines where it was wrong stay marked while he looks again.
  const [refused, setRefused] = useState<RankEdits>({});
  const [picked, setPicked] = useState<Readonly<Record<number, boolean>>>({});

  const previewRequest = useMemo<RegistrationRankAutofillRequest>(() => ({ stages }), [stages]);
  // Debounce so dragging / typing the lookback inputs doesn't fire a preview per keystroke.
  const debouncedRequest = useDebouncedValue(previewRequest, 300);

  const previewQuery = useQuery({
    queryKey: balancerQueryKeys.rankAutofillPreview(tournamentId, registrationNodeId, debouncedRequest),
    queryFn: () =>
      balancerAdminService.previewRegistrationRankAutofill(
        tournamentId as number,
        registrationNodeId as number,
        debouncedRequest
      ),
    enabled: tournamentId !== null && registrationNodeId !== null,
    placeholderData: keepPreviousData
  });
  const players = previewQuery.data?.players ?? NO_PLAYERS;

  const { plans, selected } = useMemo(() => {
    const plans = new Map<number, PlayerPlan>();
    const selected: RegistrationRankAutofillPlayer[] = [];
    for (const player of players) {
      const id = player.registration_id;
      const plan = planPlayer(player, edits[id], { overwrite, allowPartial, addToBalancer });
      plans.set(id, plan);
      // A line a save would do nothing for is never selected, whatever was ticked before.
      if ((plan.changes > 0 || plan.joins) && (picked[id] ?? plan.selected)) selected.push(player);
    }
    return { plans, selected };
  }, [players, edits, picked, overwrite, allowPartial, addToBalancer]);
  const selectedIds = useMemo(() => new Set(selected.map((player) => player.registration_id)), [selected]);

  const saveMutation = useMutation({
    // Offered only for the players a preview listed, and a preview needs both ids.
    mutationFn: (request: SaveRequest) =>
      balancerAdminService.applyRegistrationRankAutofill(
        tournamentId as number,
        registrationNodeId as number,
        request
      ),
    onSuccess: async (result, { registration_ids }) => {
      notify.success(t("successTitle"), {
        description: t("successDescription", {
          roles: result.role_updates,
          joins: result.balancer_additions
        })
      });
      await Promise.all([
        previewQuery.refetch(),
        queryClient.invalidateQueries({
          queryKey: balancerQueryKeys.registrations(tournamentId, registrationNodeId)
        })
      ]);
      setEdits((current) => withoutPlayers(current, registration_ids));
      setSeen((current) => withoutPlayers(current, registration_ids));
      setRefused({});
      // Left on, it would offer the chain's rank over the one just saved.
      setOverwrite(false);
    },
    onError: async (error, { ranks }) => {
      // Something it named has changed: show what is there now, beside what was typed.
      if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 404)) return;
      const fresh = await previewQuery.refetch();
      if (error.status !== 409 || !fresh.isSuccess) return;
      const saved = new Map(
        fresh.data.players.flatMap((player) =>
          player.roles.map((role) => [`${player.registration_id}:${roleKey(role)}`, role.current_rank_value])
        )
      );
      setRefused(
        ranks.reduce<RankEdits>(
          (all, rank) => withEdit(all, rank.registration_id, roleKey(rank), rank.expected_rank_value),
          {}
        )
      );
      // He is told now: pressing again writes over what these lines show.
      setSeen((current) =>
        ranks.reduce((all, rank) => {
          const key = roleKey(rank);
          const now = saved.get(`${rank.registration_id}:${key}`);
          return now === undefined || all[rank.registration_id]?.[key] === undefined
            ? all
            : withEdit(all, rank.registration_id, key, now);
        }, current)
      );
    },
    // The bar says it, next to the button that answers it.
    meta: { suppressErrorToast: true }
  });

  const setRank = useCallback(
    (registrationId: number, key: string, rank: number | null | undefined, saved: number | null) => {
      setEdits((current) => withEdit(current, registrationId, key, rank));
      setSeen((current) =>
        rank !== undefined && current[registrationId]?.[key] !== undefined
          ? current
          : withEdit(current, registrationId, key, rank === undefined ? undefined : saved)
      );
    },
    []
  );
  const pick = useCallback(
    (registrationId: number, on: boolean) =>
      setPicked((current) => ({ ...current, [registrationId]: on })),
    []
  );

  if (!tournamentId) {
    return (
      <Alert>
        <AlertTitle>{t("noTournamentTitle")}</AlertTitle>
        <AlertDescription>{t("noTournamentDescription")}</AlertDescription>
      </Alert>
    );
  }

  const query = deferredSearch.trim().toLowerCase();
  const visiblePlayers = players.filter(
    (player) =>
      (playerLabel(player).toLowerCase().includes(query) ||
        (player.display_name ?? "").toLowerCase().includes(query) ||
        String(player.registration_id).includes(query)) &&
      (!mismatchOnly || hasMismatch(player))
  );
  const chosenPlans = selected.flatMap((player) => plans.get(player.registration_id) ?? []);
  const changes = chosenPlans.reduce((sum, plan) => sum + plan.changes, 0);
  const joins = chosenPlans.filter((plan) => plan.joins).length;
  const edited = [...plans.values()].some((plan) => plan.edited);
  const count = selected.length;
  const saveLabel =
    joins === 0
      ? t("save", { count })
      : joins === count
        ? t("saveAndAdd", { count })
        : t("saveAndAddSome", { count, joins });

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle>{t("chainTitle")}</CardTitle>
              {chainOpen ? <CardDescription>{t("chainDescription")}</CardDescription> : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon-toolbar"
              className="group/trigger"
              onClick={() => setChainOpen((open) => !open)}
              aria-label={t("toggleChainAria")}
              aria-expanded={chainOpen}
            >
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </Button>
          </div>
        </CardHeader>
        {chainOpen && (
          <CardContent className="flex flex-col gap-4">
            <RankAutofillStageList
              stages={stages}
              onReorder={(active, over) => setStages((current) => moveStageBySource(current, active, over))}
              onToggle={(source, enabled) => setStages((current) => setStageEnabled(current, source, enabled))}
              onLookbackChange={(source, value) =>
                setStages((current) => setStageLookback(current, source, value))
              }
              onOwValueChange={(value) => setStages((current) => setStageOwValue(current, value))}
            />
            <div className="flex flex-wrap items-center gap-4 border-t border-border pt-3">
              <Option checked={overwrite} onChange={setOverwrite} label={t("overwrite")} />
              <Option checked={allowPartial} onChange={setAllowPartial} label={t("allowPartial")} />
            </div>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SearchField
              label={t("searchPlaceholder")}
              placeholder={t("searchPlaceholder")}
              value={search}
              onValueChange={setSearch}
              containerClassName="min-w-44 flex-1 sm:max-w-xs"
            />
            <Option
              checked={mismatchOnly}
              onChange={setMismatchOnly}
              label={t("mismatchOnly")}
              title={t("mismatchOnlyHint")}
            />
            <Option checked={addToBalancer} onChange={setAddToBalancer} label={t("addToBalancer")} />
            {previewQuery.isFetching && previewQuery.data ? (
              <span className="ml-auto flex items-center gap-1.5 text-label text-muted-foreground">
                <Spinner className="size-3" />
                {t("updating")}
              </span>
            ) : null}
          </div>
          <p className="text-label text-muted-foreground">{t("keysHint")}</p>
          {previewQuery.isError ? (
            <LoadErrorNote
              title={t("loadErrorTitle")}
              error={previewQuery.error}
              onRetry={() => void previewQuery.refetch()}
            />
          ) : null}
          {previewQuery.data && tournament ? (
            visiblePlayers.length > 0 ? (
              // Nothing typed during a save could be in it.
              <fieldset disabled={saveMutation.isPending} className="min-w-0">
                <RanksTable
                  players={visiblePlayers}
                  plans={plans}
                  selectedIds={selectedIds}
                  edits={edits}
                  seen={seen}
                  refused={refused}
                  overwrite={overwrite}
                  grid={grid}
                  ontology={ontology}
                  onRank={setRank}
                  onToggle={pick}
                  onToggleAll={(ids, on) =>
                    setPicked((current) => ({ ...current, ...Object.fromEntries(ids.map((id) => [id, on])) }))
                  }
                />
              </fieldset>
            ) : (
              <div className="flex flex-col items-center gap-2 py-10 text-body text-muted-foreground">
                {players.length === 0 ? (
                  t("empty")
                ) : (
                  <>
                    {t("noMatches")}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearch("");
                        setMismatchOnly(false);
                      }}
                    >
                      {tCommon("clearFilters")}
                    </Button>
                  </>
                )}
              </div>
            )
          ) : previewQuery.isError ? null : (
            <div className="space-y-2" aria-hidden>
              {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* `dirty` alone: the chain's picks are work to offer, but leaving them loses nothing. */}
      <SaveBar
        dirty={selected.length > 0 || edited || saveMutation.isError}
        edited={edited}
        onDirtyChange={onUnsavedChange}
        saving={saveMutation.isPending}
        summary={selected.length > 0 ? t("summary", { ranks: changes, joins }) : t("noneSelected")}
        error={saveMutation.isError ? describeError(saveMutation.error).message : null}
        primaryLabel={saveLabel}
        onDiscard={() => {
          setEdits({});
          setSeen({});
          setRefused({});
          setPicked({});
          saveMutation.reset();
        }}
        onSave={() => {
          if (selected.length === 0) return;
          saveMutation.mutate({
            registration_ids: selected.map((player) => player.registration_id),
            add_to_balancer: addToBalancer,
            ranks: selected.flatMap((player) =>
              typedRanks(player, edits[player.registration_id], seen[player.registration_id], overwrite)
            )
          });
        }}
      />
    </div>
  );
}
