"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import {
  useCastData,
  useSampleCastData,
  type CastBracketData,
  type CastData
} from "@/hooks/cast/useCastData";
import { useCastState } from "@/hooks/cast/useCastState";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import encounterService from "@/services/encounter.service";
import type { CastMark } from "@/types/cast.types";
import type { Workspace } from "@/types/workspace.types";
import { finished, inPhase, type PreviewPhase } from "./preview-data";

/** What the select calls the platform's own example. */
export const SAMPLE = "sample";
const RECENT = 50;
/** The break timer of the preview: a layer without a value would not be drawn at all. */
const PAUSE_MS = 10 * 60_000;
const NO_MARKS: CastMark[] = [];

export interface PreviewMatch {
  id: number;
  tournamentId: number;
  label: string;
  tournament: string;
  /** Worth opening first: it has a score to show. */
  played: boolean;
}

/** Names of 25 letters, the length organizers are asked to draw for. */
function withLongNames(data: CastData, names: { a: string; b: string }): CastData {
  const rename = <T extends { name: string }>(teams: Record<"a" | "b", T>) => ({
    a: { ...teams.a, name: names.a },
    b: { ...teams.b, name: names.b }
  });
  return {
    ...data,
    match: data.match && { ...data.match, teams: rename(data.match.teams) },
    next: data.next && { ...data.next, teams: rename(data.next.teams) },
    bracket: data.bracket && withLongSeats(data.bracket, names),
    // Its teams are nobody of the match: the two names take turns.
    draft: data.draft && {
      ...data.draft,
      turn: data.draft.turn && { ...data.draft.turn, team: names.a },
      made: data.draft.made.map((pick, index) => ({ ...pick, team: index % 2 ? names.a : names.b }))
    }
  };
}

/** The same two teams wherever the bracket or the table names them. */
function withLongSeats(
  { teams, layout, groups, ...bracket }: CastBracketData,
  names: { a: string; b: string }
): CastBracketData {
  const seats = [
    ...(layout?.nodes.flatMap(({ data }) => [data.seats.one, data.seats.two]) ?? []),
    ...groups.flatMap(({ rows }) => rows)
  ];
  const present = [...new Set(seats.flatMap(({ teamId }) => teamId ?? []))];
  // Without a match there are no two teams to speak of: any two show how the names fit.
  const [a, b] = teams.a === null && teams.b === null ? present : [teams.a, teams.b];
  const longName = (teamId: number | null | undefined) => {
    if (teamId == null) return null;
    if (teamId === a) return names.a;
    return teamId === b ? names.b : null;
  };
  const rename = <T extends { teamId: number | null; name: string }>(seat: T): T => ({
    ...seat,
    name: longName(seat.teamId) ?? seat.name
  });
  return {
    ...bracket,
    teams,
    layout: layout && {
      ...layout,
      nodes: layout.nodes.map((node) => {
        const { one, two } = node.data.seats;
        return {
          ...node,
          data: { ...node.data, seats: { one: rename(one), two: rename(two) } },
          // A card takes the name from the team itself wherever the read brought one along.
          encounter: {
            ...node.encounter,
            teams: node.encounter.teams.map((seat) => {
              const name = longName(seat.team_id);
              return name === null
                ? seat
                : { ...seat, name, team: seat.team && { ...seat.team, name } };
            })
          }
        };
      })
    },
    groups: groups.map((group) => ({ ...group, rows: group.rows.map(rename) }))
  };
}

/** The bracket with one match not played yet. */
function unplayed(bracket: CastBracketData, encounterId: number | undefined): CastBracketData {
  const { layout } = bracket;
  if (!layout) return bracket;
  return {
    ...bracket,
    layout: {
      ...layout,
      nodes: layout.nodes.map((node) => {
        if (node.encounter.id !== encounterId) return node;
        const { one, two } = node.data.seats;
        const seats = { one: { ...one, score: 0 }, two: { ...two, score: 0 } };
        return {
          ...node,
          data: { ...node.data, seats, winner: null, isCompleted: false },
          encounter: { ...node.encounter, is_live: false, result_status: null }
        };
      }),
      edges: layout.edges.map((edge) =>
        edge.sourceId === encounterId ? { ...edge, isCompleted: false, teamId: null } : edge
      )
    }
  };
}

/** The example always has its match on air; between matches that one is still to come, and a series can be over. */
function exampleIn(data: CastData, phase: PreviewPhase): CastData {
  if (phase === "series" || phase === "champion") return inPhase(finished(data), phase) ?? data;
  if (phase !== "next" && phase !== "none") return inPhase(data, phase) ?? data;
  const next = phase === "next" ? data.match : null;
  return {
    ...data,
    match: next && { ...next, upNext: true },
    bracket: data.bracket && {
      ...unplayed(data.bracket, data.match?.encounterId),
      air: { encounterId: null, nextEncounterId: next?.encounterId ?? null },
      teams: next ? data.bracket.teams : { a: null, b: null }
    }
  };
}

/** Whether the reader has got to this match in this phase, rather than still showing the one before. */
function isDrawn(data: CastData, match: PreviewMatch, phase: PreviewPhase): boolean {
  if (phase === "none") return data.match === null && data.tournament?.id === match.tournamentId;
  return data.match?.encounterId === match.id && data.match.upNext === (phase === "next");
}

/**
 * Whether one of these reads has nothing yet and has failed. A scene on air
 * keeps quiet about it (`useCastData`) and tries on; the editor has a reader to tell.
 */
function useFailedReads(keys: readonly QueryKey[]) {
  const queryClient = useQueryClient();
  const missing = (key: QueryKey) => {
    const state = queryClient.getQueryState(key);
    return (
      state !== undefined &&
      state.data === undefined &&
      (state.status === "error" || state.fetchFailureCount > 0)
    );
  };
  const failed = useSyncExternalStore(
    useCallback((notify) => queryClient.getQueryCache().subscribe(notify), [queryClient]),
    () => keys.some(missing),
    () => false
  );
  return {
    failed,
    // Reset, not refetch: a read waiting for its next attempt would ignore that.
    retry: () => {
      for (const queryKey of keys.filter(missing)) {
        void queryClient.resetQueries({ queryKey, exact: true });
      }
    }
  };
}

/** The match the editor draws with: the one on air, else the latest played, else the platform's example. */
export function usePreview(
  workspaceId: number,
  workspace: Workspace | undefined,
  longNames: boolean,
  phase: PreviewPhase
) {
  const t = useTranslations("cast.editor.preview");
  const [picked, setPicked] = useState<string | null>(null);
  const [pauseUntil] = useState(() => Date.now() + PAUSE_MS);
  const state = useCastState(workspaceId).data;

  const matchesQuery = useQuery({
    queryKey: [...castQueryKeys.all(workspaceId), "preview-matches"],
    queryFn: () =>
      encounterService.getAll(1, "", null, RECENT, "played_at", "desc", workspaceId, {
        entities: ["tournament", "teams"]
      })
  });

  const matches = useMemo(
    () =>
      (matchesQuery.data?.results ?? [])
        .filter(({ slot_count, teams }) => slot_count === 2 && teams.length === 2)
        .map((encounter): PreviewMatch => ({
          id: encounter.id,
          tournamentId: encounter.tournament_id,
          label: t("match", { a: encounter.teams[0].name, b: encounter.teams[1].name }),
          tournament: encounter.tournament?.name ?? "",
          played: encounter.is_live || encounter.status === "completed"
        })),
    [matchesQuery.data, t]
  );

  const onAirId = state?.encounter_id ?? null;
  // The match on air may be older than the list reaches.
  const onAir =
    matches.find((match) => match.id === onAirId) ??
    (onAirId !== null && state?.tournament_id != null
      ? {
          id: onAirId,
          tournamentId: state.tournament_id,
          label: t("onAir"),
          tournament: "",
          played: true
        }
      : undefined);
  const options = onAir && !matches.includes(onAir) ? [onAir, ...matches] : matches;
  const settled = state !== undefined && !matchesQuery.isPending;
  const fallback = onAir ?? matches.find((match) => match.played) ?? matches[0];
  const value = picked ?? (settled ? String(fallback?.id ?? SAMPLE) : null);
  const match = options.find((option) => String(option.id) === value);

  const real = useCastData({
    workspaceId,
    tournamentId: match?.tournamentId ?? null,
    encounterId: phase === "none" ? null : (match?.id ?? null),
    upNext: phase === "next",
    nextEncounterId:
      phase === "none"
        ? null
        : ((match && match.id === onAirId ? state?.next_encounter_id : null) ??
          matches.find(
            (other) => other.id !== match?.id && other.tournamentId === match?.tournamentId
          )?.id ??
          match?.id ??
          null),
    swapped: match?.id === onAirId ? (state?.swapped ?? false) : false,
    marks: match && match.id === onAirId ? (state?.marks ?? NO_MARKS) : NO_MARKS,
    pauseUntil
  });
  const sample = useSampleCastData(workspace);
  // The example stands in until the picked match has arrived, so the canvas is never bare.
  const drawn = match && real.data && isDrawn(real.data, match, phase) ? real.data : null;
  const example = useMemo(() => sample.data && exampleIn(sample.data, phase), [sample.data, phase]);
  const own = useMemo(() => {
    // The match that shows the state "next" may have been played long ago.
    if (phase === "next" && drawn?.bracket) {
      return { ...drawn, bracket: unplayed(drawn.bracket, drawn.match?.encounterId) };
    }
    return drawn && inPhase(drawn, phase);
  }, [drawn, phase]);
  const reads = useFailedReads(
    match && !drawn
      ? [
          adminQueryKeys.workspace(workspaceId),
          tournamentQueryKeys.detail(match.tournamentId),
          ...(phase === "none" ? [] : [encounterQueryKeys.detail(match.id)])
        ]
      : []
  );

  return {
    options,
    onAirId,
    value,
    pick: setPicked,
    /** The example is drawn because the picked match could not be read. */
    failed: reads.failed,
    retry: reads.retry,
    /** The example is drawn because the picked match has nothing like this to show. */
    lacking: drawn !== null && own === null,
    data: useMemo(() => {
      // Nobody is named as casting in a preview: the made-up ones show where they will stand.
      const data = own && example ? { ...own, casters: example.casters } : (own ?? example);
      return data && longNames ? withLongNames(data, { a: t("longA"), b: t("longB") }) : data;
    }, [own, example, longNames, t])
  };
}
