"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Card, CardContent } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { PageStateCard } from "@/components/ui/page-state-card";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import pickBanService from "@/services/pickBan.service";
import type {
  PickBanConfigUpsertInput,
  PickBanRound,
  PickBanTrial,
  PickBanTrialMove,
  PickBanTrialTeam
} from "@/types/tournament.types";
import { PickBanApiContext, type PickBanApi } from "./pick-ban-api";
import type { PickBanItemLike } from "./PickBanGrid";
import { CHARACTER_PICK_BAN_KIND } from "./pick-ban-model";
import { PickBanPanel } from "./PickBanPanel";
import { PlayableHeroes } from "./PlayableHeroes";
import { PregameStage } from "./PregameStage";
import {
  buildSeriesMaps,
  derivePregameLoop,
  heroBoardForRound,
  playableOn
} from "./pregameRoom.model";
import { useSideLabel } from "./useSideLabel";

/** What scrolls in the dialog. The commit control stands in the footer below, so making a choice never changes its height. */
const BODY =
  "min-h-0 flex-1 overflow-auto overscroll-contain p-3 [--aqt-sticky-top:0px] sm:px-5 sm:py-4";

interface TrialRoomProps {
  tournamentId: number;
  workspaceId: number;
  discipline: string;
  title: string;
  configs: PickBanConfigUpsertInput[];
  round: PickBanRound;
}

export function TrialMatchDialog({
  open,
  onOpenChange,
  ...props
}: Readonly<
  TrialRoomProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }
>) {
  const t = useTranslations("pickBan.trial");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="panel"
        className="flex h-dvh max-h-dvh w-full max-w-7xl flex-col overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (event.target instanceof HTMLInputElement && event.target.value)
            event.preventDefault();
        }}
      >
        <DialogHeader variant="panel">
          <DialogTitle>{t("titleWith", { round: props.title })}</DialogTitle>
          <DialogDescription>{t("note")}</DialogDescription>
        </DialogHeader>
        {open && <TrialRoom {...props} onExit={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

type Command = PickBanTrialMove | "undo" | "restart";
interface Snapshot {
  moves: PickBanTrialMove[];
  trial: PickBanTrial;
  generation: number;
}

function replayMoves(moves: PickBanTrialMove[], command: Command) {
  if (command === "restart") return [];
  if (command === "undo") return moves.slice(0, -1);
  const last = moves.at(-1);
  if (
    command.type === "submit" &&
    last?.type === "submit" &&
    !last.lock &&
    last.kind === command.kind &&
    last.team === command.team
  ) {
    return [...moves.slice(0, -1), command];
  }
  return [...moves, command];
}

function trialTeam(id: number | null): PickBanTrialTeam {
  if (id === 1 || id === 2) return id;
  throw new Error("No trial team to play for");
}

function catalogIndex(items: readonly (PickBanItemLike & { id: number })[] | undefined) {
  const byId: Record<number, PickBanItemLike | undefined> = {};
  for (const item of items ?? []) byId[item.id] = item;
  return byId;
}

function TrialRoom({
  tournamentId,
  workspaceId,
  discipline,
  title,
  configs,
  round,
  onExit
}: Readonly<TrialRoomProps & { onExit: () => void }>) {
  const t = useTranslations("pickBan.trial");
  const room = useTranslations("pickBan.room");
  const sideLabel = useSideLabel();
  const client = useQueryClient();
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [seed] = useState(() => Math.floor(Math.random() * 0x7fffffff));
  const key = ["pick-ban-trial", tournamentId, seed];
  const maps = useCatalogEntities(discipline, "map");
  const heroes = useCatalogEntities(discipline, "character");
  const metadata = useDisciplineMetadata(workspaceId, discipline);
  const mapsById = useMemo(() => catalogIndex(maps.data), [maps.data]);
  const heroesById = useMemo(() => catalogIndex(heroes.data), [heroes.data]);
  async function preview(moves: PickBanTrialMove[]) {
    const response = await pickBanService.previewRules(tournamentId, {
      configs,
      rounds: [],
      trial: { round, winners: [], seed, moves }
    });
    if (!response.trial) throw new Error("Missing trial match");
    return response.trial;
  }
  const initial = useQuery<Snapshot>({
    queryKey: key,
    // A refetch ("Refresh data" on a failure's toast asks for one) keeps the moves already made.
    queryFn: async () => {
      const { moves, generation } = client.getQueryData<Snapshot>(key) ?? { moves: [], generation: 0 };
      return { moves, trial: await preview(moves), generation };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false
  });
  const replay = useMutation({
    // Debounced drafts may overlap: replay from the last accepted answer, not the last rendered screen.
    scope: { id: key.join(":") },
    mutationFn: async ({ command, generation }: { command: Command; generation: number }) => {
      const current = client.getQueryData<Snapshot>(key);
      if (!current) throw new Error("Trial match is closed");
      // A late autosave from before Undo or Start over no longer belongs to this board.
      if (current.generation !== generation) return current.trial;
      const moves = replayMoves(current.moves, command);
      const trial = await preview(moves);
      client.setQueryData<Snapshot>(key, {
        moves,
        trial,
        generation: typeof command === "string" ? generation + 1 : generation
      });
      return trial;
    },
    // A board move is toasted by the board's own mutation, which awaits this one; only the dialog's buttons speak here.
    meta: { suppressErrorToast: true, errorTitle: t("moveFailed") },
    onError: (error, { command }) => {
      if (typeof command === "string" || command.type === "result") {
        notify.apiError(error, { title: t("moveFailed") });
      }
    }
  });
  if (initial.isError || maps.isError || heroes.isError) {
    return (
      <div className={BODY}>
        <PageStateCard
          state="error"
          title={t("failed")}
          error={[initial.error, maps.error, heroes.error]}
          onAction={() => {
            if (initial.isError) void initial.refetch();
            if (maps.isError) void maps.refetch();
            if (heroes.isError) void heroes.refetch();
          }}
        />
      </div>
    );
  }
  if (!initial.data || maps.isPending || heroes.isPending)
    return (
      <div className={BODY}>
        <Skeleton className="h-72 w-full" />
      </div>
    );

  const { moves, trial, generation } = initial.data;
  const wins = trial.map.series?.wins;
  const teams = ([1, 2] as const).map((slot) => ({
    id: slot,
    slot,
    team_id: null,
    team: null,
    seed: slot,
    placement: null,
    active: true,
    name: t("team", { side: slot === 1 ? "A" : "B" }),
    score: wins?.[slot] ?? 0
  }));
  const encounter = {
    name: title,
    workspace_id: workspaceId,
    discipline,
    best_of: round.best_of,
    teams,
    result_status: "none" as const
  };
  const loop = derivePregameLoop(encounter, trial.map, trial.hero);
  // Freeplay has no picked map; a clinched series can still have unplayed picks.
  if (trial.map.series?.ended) loop.phase = "done";
  else if (loop.phase === "done" && trial.map.series && !trial.dead_end) {
    loop.phase = "report";
    loop.round = teams[0].score + teams[1].score + 1;
    loop.phases = ["report"];
  }
  const kind =
    loop.phase === CHARACTER_PICK_BAN_KIND || !loop.mapApplies ? CHARACTER_PICK_BAN_KIND : "map";
  const state = trial[kind];
  const items = kind === CHARACTER_PICK_BAN_KIND ? heroesById : mapsById;
  const series = buildSeriesMaps(loop, mapsById, (id) => room("map.itemNumber", { id }));
  const bans = new Map(
    series.map(({ round: position }) => [
      position,
      heroBoardForRound(trial.hero, position, heroesById, (id) =>
        room("hero.itemNumber", { id })
      ).banned.flatMap((group) => group.items)
    ])
  );
  const playing = series.find((map) => map.round === loop.round);
  const limit = loop.phase === "done" ? null : playableOn(trial.hero, loop.round);
  const active =
    !trial.dead_end && (loop.phase === "map" || loop.phase === CHARACTER_PICK_BAN_KIND);
  const play = (command: PickBanTrialMove) => replay.mutateAsync({ command, generation });
  const api: PickBanApi = {
    performPickBanAction: async (kind, _id, { item_id, target_player_id }) =>
      (
        await play({
          type: "act",
          kind,
          team: trialTeam(trial[kind].viewer_team_id),
          item_id,
          target_player_id
        })
      )[kind],
    submitDraft: async (kind, _id, input) =>
      (await play({ type: "submit", kind, team: trialTeam(trial[kind].viewer_team_id), ...input }))[
        kind
      ],
    electOpener: (kind, _id, { first_team_id }) =>
      play({ type: "elect_opener", kind, first_team: trialTeam(first_team_id) }),
    disputeStep: async () => {
      throw new Error("Trial moves cannot be disputed");
    },
    undoLastAction: async () => {
      throw new Error("Trial moves do not need consent");
    }
  };
  const answer = (command: Command) => replay.mutate({ command, generation });
  const undo = (label: ReactNode) => (
    <Button
      variant="outline"
      disabled={!moves.length || replay.isPending}
      onClick={() => answer("undo")}
    >
      <Undo2 aria-hidden />
      {label}
    </Button>
  );
  const notice =
    loop.phase === "report"
      ? {
          title: t("winner", { map: playing?.name ?? t("map", { number: loop.round ?? 1 }) }),
          yours: true,
          action: (
            <div className="flex flex-wrap gap-2">
              {teams.map((team) => (
                <Button
                  key={team.id}
                  variant="outline"
                  disabled={replay.isPending}
                  onClick={() => answer({ type: "result", winner: team.id })}
                >
                  {team.name}
                </Button>
              ))}
            </div>
          )
        }
      : loop.phase === "done"
        ? { title: t("finished") }
        : null;

  return (
    <>
      <div className={BODY}>
        <div className="flex min-w-0 flex-col gap-5">
          {trial.dead_end ? (
            <PageStateCard
              state="empty"
              title={t("stopped")}
              description={t(`problem.${trial.dead_end.code}`)}
            />
          ) : (
            <>
              <PregameStage
                encounter={encounter}
                loop={loop}
                kind={kind}
                series={series}
                bans={bans}
                seriesScore={{ one: teams[0].score, two: teams[1].score }}
                viewerTeamId={state.viewer_team_id}
                seats={teams}
                itemsById={items}
                sideLabels={state.sides.map((code) => sideLabel(discipline, code))}
                playing={
                  playing ? { name: playing.name, picture: playing.item?.image_path ?? null } : null
                }
                notice={notice}
                actions={null}
                scrim={false}
                backdrop={false}
              />
              {active && state.session && (
                <PickBanApiContext.Provider value={api}>
                  <PickBanPanel
                    key={`${generation}:${kind}:${state.current_round}:${state.current_step_index}:${state.viewer_team_id}`}
                    trialControls={
                      <>
                        {undo(t("undo"))}
                        <Button variant="outline" onClick={onExit}>
                          {t("exit")}
                        </Button>
                      </>
                    }
                    footer={footer}
                    kind={kind}
                    encounterId={0}
                    encounter={encounter}
                    state={state}
                    session={state.session}
                    queryKey={["trial-board", seed, kind]}
                    itemsById={items}
                    isAdmin={false}
                    previousMatchId={null}
                  />
                </PickBanApiContext.Provider>
              )}
              {limit && (
                <Card>
                  <CardContent className="pt-6">
                    <PlayableHeroes
                      limit={limit}
                      heroesById={heroesById}
                      characterClasses={metadata.data?.discipline.character_classes}
                    />
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
      <DialogFooter
        variant="panel"
        className="max-h-1/2 flex-row flex-wrap items-center overflow-y-auto pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:flex-nowrap"
      >
        {undo(<span className="max-sm:sr-only">{t("undo")}</span>)}
        <Button
          variant="outline"
          disabled={!moves.length || replay.isPending}
          onClick={() => answer("restart")}
        >
          <RotateCcw aria-hidden />
          <span className="max-sm:sr-only">{t("restart")}</span>
        </Button>
        <p
          role="status"
          className="flex min-h-10 min-w-0 flex-1 basis-40 items-center ps-2 text-body font-semibold"
        >
          {active && state.viewer_team_id != null
            ? t("turn", { side: state.viewer_team_id === 1 ? "A" : "B" })
            : null}
        </p>
        {/* Below `lg` always a row of its own: a long name on the button must not start one. */}
        <div ref={setFooter} className="flex min-w-0 justify-end empty:hidden max-lg:basis-full" />
      </DialogFooter>
    </>
  );
}
