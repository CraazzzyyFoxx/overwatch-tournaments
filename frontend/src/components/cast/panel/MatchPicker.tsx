"use client";

import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { cn } from "@/lib/utils";
import tournamentService from "@/services/tournament.service";
import type { CastState } from "@/types/cast.types";

import { CastButton, targetClass } from "./CastButton";
import { LobbyCall } from "./LobbyCall";
import { useCastUpdate } from "./hooks";
import { selectableTournaments, type MatchOption } from "./model";
import type { CastMatches } from "./useCastMatches";

const HEADING = "text-caption font-semibold text-[color:var(--aqt-fg-muted)]";
const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";

type PickerProps = Readonly<{ state: ReceivedCastState; matches: CastMatches }>;

/** Nothing on air: a tournament, a match of it, and the button that puts it on air. */
export function MatchPicker({ state, matches }: PickerProps) {
  const t = useTranslations("cast.panel.next");
  const next = findMatch(matches, state.next_encounter_id);
  return (
    <>
      <div className="space-y-4">
        <TournamentSelect state={state} />
        {state.tournament_id === null ? null : <MatchList state={state} matches={matches} />}
      </div>
      {next ? (
        <section className="space-y-3">
          <h2 className={HEADING}>{t("title")}</h2>
          <NextMatch state={state} match={next} />
        </section>
      ) : null}
    </>
  );
}

/** A match is on air: the next one can be chosen already, out of the way of the score. */
export function NextMatchFold({ state, matches }: PickerProps) {
  const t = useTranslations("cast.panel");
  const next = findMatch(matches, state.next_encounter_id);
  return (
    <Collapsible className="space-y-3">
      <CollapsibleTrigger asChild>
        <Button variant="outline" className={cn(targetClass, "group/trigger w-full justify-between text-left")}>
          <span className="min-w-0 wrap-anywhere">
            {t("next.fold")}
            {next ? <span className={cn(HINT, "block font-normal")}>{t("pair", pairOf(next))}</span> : null}
          </span>
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4">
        {next ? <NextMatch state={state} match={next} /> : null}
        <MatchList state={state} matches={matches} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function TournamentSelect({ state }: Readonly<{ state: CastState }>) {
  const t = useTranslations("cast.panel.picker");
  const update = useCastUpdate(state.workspace_id);
  const tournaments = useQuery({
    queryKey: [...castQueryKeys.all(state.workspace_id), "tournaments"],
    queryFn: () => tournamentService.getAll(state.workspace_id, null, []),
    select: (page) => selectableTournaments(page.results)
  });

  if (tournaments.isPending) return <Skeleton className="h-10 w-full" />;
  if (tournaments.isLoadingError) return <ReadFailed onRetry={tournaments.refetch} />;
  if (tournaments.data?.length === 0) return <p className={HINT}>{t("noTournaments")}</p>;
  return (
    <Select
      value={state.tournament_id === null ? "" : String(state.tournament_id)}
      disabled={update.isPending}
      onValueChange={(value) => update.mutate({ tournament_id: Number(value) })}
    >
      <SelectTrigger aria-label={t("tournament")} className="min-h-10 pointer-coarse:min-h-11">
        <SelectValue placeholder={t("chooseTournament")} />
      </SelectTrigger>
      <SelectContent>
        {tournaments.data?.map((tournament) => (
          <SelectItem key={tournament.id} value={String(tournament.id)}>
            {tournament.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function MatchList({ state, matches }: PickerProps) {
  const t = useTranslations("cast.panel.picker");
  const update = useCastUpdate(state.workspace_id);
  if (matches.isError) return <ReadFailed onRetry={matches.refetch} />;
  if (!matches.isReady) return <Skeleton className="h-44 w-full" />;

  // What is on air is not next.
  const notOnAir = (match: MatchOption) => match.id !== state.encounter_id;
  const open = matches.open
    .map((group) => ({ ...group, matches: group.matches.filter(notOnAir) }))
    .filter((group) => group.matches.length > 0);
  const finished = matches.finished.filter(notOnAir);
  const pendingId = update.isPending ? update.variables.next_encounter_id : undefined;
  const rows = (options: MatchOption[]) => (
    <MatchRows
      matches={options}
      selectedId={state.next_encounter_id}
      pendingId={pendingId}
      onSelect={(id) => update.mutate({ next_encounter_id: id })}
    />
  );

  return (
    <div className="space-y-4">
      {open.length === 0 ? (
        <p className={HINT}>{t(finished.length > 0 ? "allFinished" : "noMatches")}</p>
      ) : null}
      {open.map((group) => (
        <section key={group.key} className="space-y-2">
          <h2 className={cn(HEADING, "wrap-anywhere")}>{group.heading}</h2>
          {rows(group.matches)}
        </section>
      ))}
      {finished.length > 0 ? (
        <Collapsible className="space-y-2">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" className={cn(targetClass, "group/trigger w-full justify-between")}>
              {t("finished", { count: finished.length })}
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>{rows(finished)}</CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

function MatchRows({
  matches,
  selectedId,
  pendingId,
  onSelect
}: Readonly<{
  matches: MatchOption[];
  selectedId: number | null;
  pendingId: number | null | undefined;
  onSelect: (id: number | null) => void;
}>) {
  const t = useTranslations("cast.panel");
  return (
    <ul className="divide-y divide-[color:var(--aqt-border)] overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
      {matches.map((match) => {
        const { kind, ...details } = match.stage;
        const selected = match.id === selectedId;
        return (
          <li key={match.id}>
            <RowButton
              aria-pressed={selected}
              aria-busy={pendingId === match.id || undefined}
              disabled={!match.selectable || pendingId !== undefined}
              // A second press on the chosen match lets it go.
              onClick={() => onSelect(selected ? null : match.id)}
              className={cn(
                "flex min-h-11 flex-wrap items-center justify-between gap-x-3 px-3 py-2.5",
                selected &&
                  "rounded-xl bg-[color:color-mix(in_srgb,var(--aqt-teal)_10%,transparent)] ring-1 ring-inset ring-[color:var(--aqt-teal)]"
              )}
            >
              <span className="text-body font-semibold wrap-anywhere">
                {match.selectable
                  ? t("pair", pairOf(match))
                  : t("picker.noOpponent", { team: match.names[0] ?? match.names[1] ?? "" })}
              </span>
              {match.selectable ? <span className={HINT}>{t(`stage.${kind}`, details)}</span> : null}
            </RowButton>
          </li>
        );
      })}
    </ul>
  );
}

function NextMatch({ state, match }: Readonly<{ state: ReceivedCastState; match: MatchOption }>) {
  const t = useTranslations("cast.panel");
  const { kind, ...details } = match.stage;
  const stageId = useId();
  return (
    <div className="space-y-3">
      <div>
        <p className="font-display text-heading font-bold wrap-anywhere">{t("pair", pairOf(match))}</p>
        <p id={stageId} className={HINT}>
          {t(`next.stage.${kind}`, details)}
        </p>
      </div>
      <div className="flex gap-2">
        <CastButton
          workspaceId={state.workspace_id}
          update={{ encounter_id: match.id }}
          variant="default"
          aria-describedby={stageId}
          className="min-h-11 flex-1"
        >
          {t("next.onAir")}
        </CastButton>
        <CastButton workspaceId={state.workspace_id} update={{ next_encounter_id: null }}>
          {t("cancel")}
        </CastButton>
      </div>
      {kind === "done" ? null : <LobbyCall state={state} encounterId={match.id} />}
    </div>
  );
}

function ReadFailed({ onRetry }: Readonly<{ onRetry: () => Promise<unknown> }>) {
  const t = useTranslations("cast.panel");
  return (
    <div role="alert" className="flex items-center justify-between gap-3">
      <p className={HINT}>{t("picker.failed")}</p>
      <Button variant="outline" className={targetClass} onClick={() => void onRetry()}>
        {t("retry")}
      </Button>
    </div>
  );
}

function findMatch(matches: CastMatches, id: number | null): MatchOption | undefined {
  return [...matches.open.flatMap((group) => group.matches), ...matches.finished].find((match) => match.id === id);
}

function pairOf({ names }: MatchOption) {
  return { a: names[0] ?? "", b: names[1] ?? "" };
}
