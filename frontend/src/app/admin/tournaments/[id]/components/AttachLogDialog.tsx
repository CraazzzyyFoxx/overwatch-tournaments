"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "next-intl";

import { encounterScopeLabel } from "@/components/admin/encounters/EncounterCells";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SearchableImageSelect } from "@/components/ui/searchable-image-select";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useBracketRoundLabel, type BracketRoundLabelFormatter } from "@/hooks/useBracketRoundLabel";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import adminService from "@/services/admin.service";
import encounterService from "@/services/encounter.service";
import type { LogBindRequest, LogBindSuggestion, LogProcessingRecord } from "@/types/admin.types";
import tournamentService from "@/services/tournament.service";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import type { Encounter } from "@/types/encounter.types";
import { getLogFileName } from "./logs.helpers";
import { mapWithModeName } from "@/lib/catalog/mode";

/** Two encounters of one pair share a name, so the stage and round tell them apart. */
function encounterOptionLabel(encounter: Encounter, formatRound: BracketRoundLabelFormatter) {
  return `${encounter.name} · ${encounterScopeLabel(encounter)} · ${formatRound(encounter.round, UNKNOWN_ROUND_SHAPE)}`;
}

interface Selection {
  tournament: string | undefined;
  encounter: string | undefined;
  game: string | undefined;
  /**
   * Document team key -> encounter.team id. Reset with the game.
   * A Map: document keys are arbitrary strings, including `constructor` and `__proto__`.
   */
  seats: ReadonlyMap<string, string>;
}

const NO_SEATS: Selection["seats"] = new Map();

const optionValue = (id: number | null | undefined) => (id == null ? undefined : String(id));

/** Where the dialog starts: what the server suggests, else the hints the log came with. */
function startingSelection(record: LogProcessingRecord, suggestion: LogBindSuggestion | undefined): Selection {
  const encounter = suggestion?.encounter_id ?? record.attached_encounter_id;
  const hintedGame = encounter === record.attached_encounter_id ? record.attached_encounter_game_id : null;
  return {
    tournament: optionValue(record.tournament_id),
    encounter: optionValue(encounter),
    game: optionValue(suggestion?.encounter_game_id ?? hintedGame),
    seats: new Map(Object.entries(suggestion?.teams ?? {}).map(([key, seat]) => [key, String(seat)]))
  };
}

/**
 * Picks the encounter and actual game for a log. An awaiting_link job that carries its document teams
 * binds with the operator's complete team map (and the game's observed revision as the precondition),
 * starting from the server's suggestion; every other row only attaches a hint and is reprocessed
 * through the queue.
 */
export function AttachLogDialog({
  record,
  encounters,
  pickTournament,
  historyKey,
  workspaceId,
  isPending,
  errorMessage,
  onAttach,
  onBind,
  onClose
}: Readonly<{
  record: LogProcessingRecord;
  encounters: Encounter[];
  /** The workspace-wide console passes no encounters: the dialog then lets the operator pick a tournament first. */
  pickTournament: boolean;
  /** Realtime stales this key, so the occupancy read below follows the console. */
  historyKey: readonly unknown[];
  workspaceId: number | null;
  isPending: boolean;
  /** Why the server refused the last attempt. */
  errorMessage: string | undefined;
  onAttach: (encounterId: number, encounterGameId: number) => void;
  onBind: (request: LogBindRequest) => void;
  onClose: () => void;
}>) {
  const t = useTranslations("adminTournament.logs");
  const tx = useTranslations("adminTournament.logsExtra");
  const formatRound = useBracketRoundLabel();
  // An awaiting or failed job whose stored document teams are known is bound with an explicit team map.
  const bindMode = (record.status === "awaiting_link" || record.status === "failed") && record.teams.length > 0;
  const suggestionQuery = useQuery({
    queryKey: adminQueryKeys.logBindSuggestion(record.id),
    queryFn: () => adminService.getLogBindSuggestion(record.id),
    enabled: bindMode,
    // Without a suggestion the dialog is what it always was, so a failure is neither retried nor shown.
    retry: false,
    staleTime: Infinity,
    gcTime: 0
  });
  const suggestion = suggestionQuery.data;
  // Nothing until the operator changes something; from then on the suggestion no longer moves the pickers.
  const [edited, setEdited] = useState<Selection | null>(null);
  const selection = edited ?? startingSelection(record, suggestion);
  // The workspace console has no encounter list: the operator walks tournament -> encounter -> game.
  const { tournament: tournamentValue, encounter: value, game: gameId, seats: teamMap } = selection;
  const tournamentId = tournamentValue === undefined ? undefined : Number(tournamentValue);
  const tournamentsQuery = useQuery({
    queryKey: tournamentQueryKeys.byWorkspace(workspaceId ?? "global"),
    queryFn: () => tournamentService.getAll(workspaceId),
    enabled: pickTournament
  });
  const encountersQuery = useQuery({
    queryKey: adminQueryKeys.logLinkEncounters(workspaceId, tournamentId),
    queryFn: () => encounterService.getAll(1, "", tournamentId!, -1, "id", "asc", workspaceId),
    enabled: pickTournament && tournamentId !== undefined
  });
  const encounterOptions = pickTournament ? (encountersQuery.data?.results ?? []) : encounters;
  const encounterId = value === undefined ? undefined : Number(value);
  // A bind may target a cancelled position (a series entered whole cancels its unplayed ones); an attach hint may not.
  // Its own key under the detail one: the public readers of that key never see a cancelled game.
  const gamesQuery = useQuery({
    queryKey: bindMode
      ? [...encounterQueryKeys.detail(encounterId), "with-cancelled-games"]
      : encounterQueryKeys.detail(encounterId),
    queryFn: () => encounterService.getEncounter(encounterId!, { withCancelledGames: bindMode }),
    enabled: encounterId !== undefined
  });
  const games = gamesQuery.data?.games.filter((game) => bindMode || game.state !== "cancelled") ?? [];
  const selectedGame = games.find((game) => String(game.id) === gameId);

  // The authoritative read of the target game, never inferred from the paginated history: its revision is the
  // bind precondition and a historical observation is not replaceable at all.
  const observationQuery = useQuery({
    queryKey: [...historyKey, "game-observation", selectedGame?.id],
    queryFn: () => adminService.getGameObservation(selectedGame!.id),
    enabled: bindMode && selectedGame != null,
    gcTime: 0
  });
  const observation = observationQuery.data;
  const revision = observation?.revision ?? null;

  const teamNames = new Map((gamesQuery.data?.teams ?? []).map((team) => [team.id, team.name]));
  const seats = selectedGame?.teams.map((seat) => seat.encounter_team_id) ?? [];
  // Every document key needs its own explicit pick from this game's seats; never read inherited properties.
  const picked = record.teams.map((team) => teamMap.get(team.key));
  const seatIds = new Set(seats.map(String));
  const mapComplete =
    seats.length === record.teams.length &&
    picked.every((seat) => seat != null && seatIds.has(seat)) &&
    new Set(picked).size === picked.length;
  const mapSeatMismatch = bindMode && selectedGame != null && seats.length !== record.teams.length;
  const loadError =
    gamesQuery.error ??
    (bindMode && selectedGame != null ? observationQuery.error : null) ??
    (pickTournament ? (tournamentsQuery.error ?? encountersQuery.error) : null);
  const loading = gamesQuery.isFetching || (bindMode && selectedGame != null && observationQuery.isFetching);
  // The game names another map or mode than the log (the server's rule: an unnamed one fits). The bind then gives a
  // confirmed game the log's map; the log may not decide the result of any other.
  const otherMode =
    suggestion?.mode_id != null && selectedGame?.mode != null && selectedGame.mode.id !== suggestion.mode_id;
  const otherMap =
    bindMode &&
    suggestion != null &&
    selectedGame?.map_id != null &&
    (selectedGame.map_id !== suggestion.map_id || otherMode);
  const replacesMap = otherMap && selectedGame.state === "confirmed";
  const mapLabel = (map: string | null | undefined, mode: string | null | undefined) =>
    [map ?? t("unknownMap"), otherMode ? mode : null].filter(Boolean).join(" · ");
  const canSubmit =
    selectedGame != null &&
    !loading &&
    loadError == null &&
    !isPending &&
    (!bindMode || ((!otherMap || replacesMap) && mapComplete && revision != null && !observation?.is_historical));

  const submitLabel = replacesMap ? tx("replaceMapAndBind") : bindMode ? tx("bind") : t("attach");

  return (
    <EntityFormDialog
      open
      onOpenChange={(open) => {
        if (open) return;
        onClose();
      }}
      title={bindMode ? tx("bindTitle") : t("attachTitle")}
      description={
        bindMode
          ? tx("bindDescription", { filename: getLogFileName(record.filename) })
          : t("attachDescriptionWithFile", { filename: getLogFileName(record.filename) })
      }
      onSubmit={() => {
        if (encounterId === undefined || !selectedGame) return;
        if (!bindMode) return onAttach(encounterId, selectedGame.id);
        onBind({
          encounter_game_id: selectedGame.id,
          teams: Object.fromEntries(record.teams.map((team) => [team.key, Number(teamMap.get(team.key))])),
          expected_revision: revision ?? 0,
          ...(replacesMap && { replaced_map_id: selectedGame.map_id! })
        });
      }}
      submitLabel={submitLabel}
      submittingLabel={submitLabel}
      isSubmitting={isPending}
      errorMessage={errorMessage}
      submitDisabled={!canSubmit}
      contentClassName="sm:max-w-lg"
    >
      {suggestionQuery.isFetching ? (
        <p role="status" className="text-xs text-muted-foreground">{tx("suggesting")}</p>
      ) : edited == null && suggestion?.encounter_id != null ? (
        <p role="status" className="text-sm">
          {tx(suggestion.encounter_game_id == null ? "suggestedEncounter" : "suggestedGame")}
        </p>
      ) : null}
      {pickTournament ? (
        <SearchableImageSelect
          value={tournamentValue}
          onValueChange={(next) =>
            setEdited({ tournament: next, encounter: undefined, game: undefined, seats: NO_SEATS })
          }
          disabled={isPending}
          ariaLabel={tx("pickTournament")}
          options={(tournamentsQuery.data?.results ?? []).map((tournament) => ({
            value: String(tournament.id),
            label: tournament.name
          }))}
          placeholder={tx("pickTournament")}
          searchPlaceholder={tx("searchTournament")}
        />
      ) : null}
      <SearchableImageSelect
        value={value}
        onValueChange={(next) => setEdited({ ...selection, encounter: next, game: undefined, seats: NO_SEATS })}
        disabled={isPending || (pickTournament && tournamentId === undefined)}
        ariaLabel={t("pickEncounter")}
        options={encounterOptions.map((encounter) => ({
          value: String(encounter.id),
          label: encounterOptionLabel(encounter, formatRound)
        }))}
        placeholder={t("pickEncounter")}
        searchPlaceholder={t("searchEncounter")}
      />
      <SearchableImageSelect
        value={selectedGame ? String(selectedGame.id) : undefined}
        onValueChange={(next) => setEdited({ ...selection, game: next, seats: NO_SEATS })}
        options={games.map((game) => ({
          value: String(game.id),
          label: t(game.state === "cancelled" ? "gameOptionCancelled" : "gameOption", {
            position: game.position,
            map: mapWithModeName(game.map, game.mode) ?? t("unknownMap"),
            id: game.id
          })
        }))}
        placeholder={t("pickGame")}
        ariaLabel={t("pickGame")}
        searchPlaceholder={t("searchGame")}
        disabled={encounterId === undefined || gamesQuery.isFetching || gamesQuery.isError || isPending}
      />
      {encounterId !== undefined && loading ? (
        <div role="status">
          <span className="sr-only">{t("loadingGames")}</span>
          <Skeleton aria-hidden className="h-4 w-32" />
        </div>
      ) : loadError ? (
        <LoadErrorNote
          title={t("gamesLoadFailed")}
          error={loadError}
          onRetry={() => {
            if (pickTournament) {
              void tournamentsQuery.refetch();
              if (tournamentId !== undefined) void encountersQuery.refetch();
            }
            if (encounterId !== undefined) void gamesQuery.refetch();
            if (bindMode && selectedGame) void observationQuery.refetch();
          }}
        />
      ) : encounterId !== undefined && gamesQuery.isSuccess && games.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">{t("noGames")}</p>
      ) : null}
      {bindMode && selectedGame && !loading && !loadError ? (
        <fieldset className="space-y-2" disabled={isPending}>
          <legend className="mb-1 text-sm font-medium">{tx("teamMap")}</legend>
          {mapSeatMismatch ? (
            <p role="alert" className="text-sm text-danger">
              {tx("seatMismatch", { seats: seats.length, teams: record.teams.length })}
            </p>
          ) : (
            record.teams.map((team) => (
              <div key={team.key} className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {tx("logTeam", { position: team.source_position, key: team.key })}
                  {team.participants.length > 0 ? ` · ${team.participants.join(", ")}` : ""}
                </p>
                <SearchableImageSelect
                  value={teamMap.get(team.key)}
                  onValueChange={(next) => {
                    const seatMap = new Map(teamMap);
                    if (next) seatMap.set(team.key, next);
                    else seatMap.delete(team.key);
                    setEdited({ ...selection, seats: seatMap });
                  }}
                  // A seat already given to another log team is not offered twice.
                  options={seats
                    .filter((seat) => String(seat) === teamMap.get(team.key) || !picked.includes(String(seat)))
                    .map((seat) => ({
                      value: String(seat),
                      label: teamNames.get(seat) ?? `#${seat}`
                    }))}
                  placeholder={tx("pickSeat")}
                  ariaLabel={tx("seatFor", { team: team.key })}
                  searchPlaceholder={tx("searchSeat")}
                />
              </div>
            ))
          )}
          {observation?.is_historical ? (
            <p role="alert" className="text-sm text-danger">{tx("historicalObservation")}</p>
          ) : revision ? (
            <p role="status" className="text-xs text-muted-foreground">
              {tx("willReplace", { revision })}
            </p>
          ) : null}
          {otherMap ? (
            <p role="status" className="text-sm text-warning">
              {tx(replacesMap ? "willReplaceMap" : "cannotReplaceMap", {
                reported: mapLabel(selectedGame.map?.name, selectedGame.mode?.name),
                logged: mapLabel(suggestion.map_name, suggestion.mode_name)
              })}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </EntityFormDialog>
  );
}
