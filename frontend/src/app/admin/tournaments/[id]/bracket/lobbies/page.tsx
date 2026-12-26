"use client";

import { useState, type FormEvent } from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { FfaGameResultsDialog, useFfaErrorMessage } from "@/components/admin/ffa/FfaGameResultsDialog";
import FfaLobbyTable, { lobbyGamePositions } from "@/components/ffa/FfaLobbyTable";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { standingsCuts, type StandingsCuts } from "@/lib/flow/standingsCuts";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import ffaService from "@/services/ffa.service";
import flowService from "@/services/flow.service";
import type { FfaLobby } from "@/types/ffa.types";
import type { Stage } from "@/types/tournament.types";

import { tabFallback, useHubStagesQuery } from "../../hubQueries";
import { MatchesView } from "../../matches/MatchesView";

/**
 * Where an FFA league is refereed.
 *
 * A lobby has no per-match screen to open — the group's table IS the lobby —
 * so everything an organizer does to it happens here: entering a game,
 * correcting one, voiding one, and resizing the series. The table itself is
 * the shared `FfaLobbyTable` the public bracket renders, so what the organizer
 * checks their entry against is literally what a spectator sees.
 */
export default function LobbiesViewPage() {
  const params = useParams<{ id: string }>();
  const tournamentId = Number(params.id);

  return (
    <MatchesView tournamentId={tournamentId}>{() => <LobbiesBoard tournamentId={tournamentId} />}</MatchesView>
  );
}

function LobbiesBoard({ tournamentId }: Readonly<{ tournamentId: number }>) {
  const t = useTranslations("adminBracket.lobbies");
  const stagesQuery = useHubStagesQuery(tournamentId);
  if (stagesQuery.isPending) return tabFallback;

  const stages = (stagesQuery.data ?? []).filter((stage) => FFA_STAGE_TYPES.includes(stage.stage_type));
  if (stages.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("noFfa")}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {t("duelsOnly")}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {stages.map((stage) => (
        <StageLobbies key={stage.id} tournamentId={tournamentId} stage={stage} />
      ))}
    </div>
  );
}

function StageLobbies({ tournamentId, stage }: Readonly<{ tournamentId: number; stage: Stage }>) {
  const t = useTranslations("adminBracket.lobbies");
  // The organizer's read, not the public one: this screen is where a hidden
  // column is entered and checked, and `public_view` would have deleted it from
  // the answer before the dialog below ever saw it.
  const lobbiesQuery = useQuery({
    queryKey: tournamentQueryKeys.ffaStageAdmin(tournamentId, stage.id),
    queryFn: () => ffaService.getStageAdmin(tournamentId, stage.id)
  });
  // The same read as the Flow tab: its filters after this stage are the lobbies' cut lines.
  const flowQuery = useQuery({
    queryKey: adminQueryKeys.tournamentFlow(tournamentId),
    queryFn: () => flowService.getAdmin(tournamentId)
  });
  const lobbies = lobbiesQuery.data ?? [];

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">{stage.name}</h2>
      {lobbiesQuery.isPending ? (
        <Skeleton className="h-56 w-full rounded-xl" />
      ) : lobbiesQuery.isError ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span>{t("loadError")}</span>
          <Button variant="outline" size="sm" onClick={() => void lobbiesQuery.refetch()}>
            {t("tryAgain")}
          </Button>
        </div>
      ) : lobbies.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        lobbies.map((lobby) => (
          <LobbyCard
            key={lobby.encounter_id}
            lobby={lobby}
            cuts={standingsCuts(flowQuery.data, stage, lobby.stage_item_id)}
          />
        ))
      )}
    </section>
  );
}

function LobbyCard({ lobby, cuts }: Readonly<{ lobby: FfaLobby; cuts: StandingsCuts }>) {
  const t = useTranslations("adminBracket.lobbies");
  const [entering, setEntering] = useState<number | null>(null);
  const [voiding, setVoiding] = useState<number | null>(null);

  // The same positions the table above draws columns for, so a game recorded
  // past a lowered games count is never voidable-but-invisible.
  const positions = lobbyGamePositions(lobby);
  const played = new Set(
    lobby.rows.flatMap((row) => row.games.filter((game) => game.state != null).map((game) => game.position))
  );

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle>{lobby.name}</CardTitle>
        {/* Keyed by the length it edits: the lobby refetches after every write,
            and a field seeded once would keep showing the number the organizer
            replaced (or the one another organizer replaced). */}
        <GamesCountForm key={lobby.best_of} lobby={lobby} />
      </CardHeader>
      <CardContent className="space-y-3">
        {lobby.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noTeams")}</p>
        ) : (
          <>
            <FfaLobbyTable lobby={lobby} cuts={cuts} />
            <div className="flex flex-wrap items-center gap-2">
              <span className={eyebrowClass("muted")}>{t("games")}</span>
              {positions.map((position) => (
                <span key={position} className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={played.has(position) ? "outline" : "accent"}
                    onClick={() => setEntering(position)}
                  >
                    {played.has(position) ? t("correct", { position }) : t("enter", { position })}
                  </Button>
                  {played.has(position) ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setVoiding(position)}>
                      {t("void")}
                    </Button>
                  ) : null}
                </span>
              ))}
            </div>
          </>
        )}
      </CardContent>

      {entering == null ? null : (
        // Keyed by game: the fields are seeded from what that position records,
        // so switching games must start a fresh form rather than reset one.
        <FfaGameResultsDialog
          key={`${lobby.encounter_id}-${entering}`}
          lobby={lobby}
          position={entering}
          open
          onOpenChange={(next) => {
            if (!next) setEntering(null);
          }}
        />
      )}

      {voiding == null ? null : (
        <VoidGameDialog
          key={`${lobby.encounter_id}-void-${voiding}`}
          lobby={lobby}
          position={voiding}
          onClose={() => setVoiding(null)}
        />
      )}
    </Card>
  );
}

/** The series length of ONE lobby. The server refuses to cut below games played. */
function GamesCountForm({ lobby }: Readonly<{ lobby: FfaLobby }>) {
  const t = useTranslations("adminBracket.lobbies");
  const queryClient = useQueryClient();
  const describeError = useFfaErrorMessage();
  const [games, setGames] = useState<number | null>(lobby.best_of);

  const mutation = useMutation({
    mutationFn: (value: number) => ffaService.setGamesCount(lobby.encounter_id, value),
    onSuccess: (updated) => {
      notify.success(t("saved", { name: lobby.name, count: updated.best_of }));
      void queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.ffaAll(lobby.tournament_id) });
    },
    // One message per failure: the translated one below, not that plus the
    // mutation cache's generic validation toast.
    meta: { suppressErrorToast: true },
    onError: (error: unknown) => notify.error(describeError(error))
  });

  // The server takes 1..50 (`FfaGamesCountInput`); cutting below the games
  // already played is the one bound only it can judge, so that stays a 422.
  const valid = games != null && games >= 1 && games <= 50 && games !== lobby.best_of;

  return (
    <div className="flex items-center gap-2">
      <label className={eyebrowClass("muted")} htmlFor={`ffa-games-${lobby.encounter_id}`}>
        {t("games")}
      </label>
      <NumberInput
        id={`ffa-games-${lobby.encounter_id}`}
        aria-label={t("gamesIn", { name: lobby.name })}
        integer
        min={1}
        max={50}
        className="w-20"
        value={games}
        onValueChange={setGames}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!valid || mutation.isPending}
        onClick={() => games != null && mutation.mutate(games)}
      >
        {t("save")}
      </Button>
    </div>
  );
}

/**
 * Voiding a played game. The position goes back to being unplayed (the partial
 * unique index excludes cancelled games), and the reason is what the audit
 * trail records — the server refuses without one, so this does too.
 */
function VoidGameDialog({
  lobby,
  position,
  onClose
}: Readonly<{ lobby: FfaLobby; position: number; onClose: () => void }>) {
  const t = useTranslations("adminBracket.lobbies");
  const tCommon = useTranslations();
  const queryClient = useQueryClient();
  const describeError = useFfaErrorMessage();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (value: string) => ffaService.cancelGame(lobby.encounter_id, position, value),
    onSuccess: () => {
      notify.success(t("voided", { position }));
      void queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.ffaAll(lobby.tournament_id) });
      onClose();
    },
    // Reported inside the dialog; the mutation cache's generic toast would be
    // a second message for the same failure.
    meta: { suppressErrorToast: true },
    onError: (failure: unknown) => setError(describeError(failure))
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(tCommon("ffa.errors.ffa_reason_required"));
      return;
    }
    setError(null);
    mutation.mutate(trimmed);
  };

  return (
    <EntityFormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("voidTitle", { position })}
      description={t("voidDescription", { name: lobby.name })}
      onSubmit={handleSubmit}
      submitLabel={t("voidSubmit")}
      isSubmitting={mutation.isPending}
      errorMessage={error ?? undefined}
    >
      <div className="space-y-1">
        <label className={eyebrowClass("muted")} htmlFor={`ffa-void-reason-${lobby.encounter_id}`}>
          {t("reason")}
        </label>
        <Input
          id={`ffa-void-reason-${lobby.encounter_id}`}
          aria-label={t("reason")}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={t("reasonPlaceholder")}
        />
        <p className="text-xs text-muted-foreground">
          {t("audit")}
        </p>
      </div>
    </EntityFormDialog>
  );
}
