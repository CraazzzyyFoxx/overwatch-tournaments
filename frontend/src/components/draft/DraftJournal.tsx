"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { Ban, Check, Pause, Play, Timer, Undo2, UserPlus, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatClock } from "@/hooks/usePickCountdown";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { tint } from "@/lib/colors";
import { useFormatter } from "@/lib/datetime/client";
import {
  isPickAction,
  JOURNAL_FILTERS,
  journalRounds,
  journalRows,
  matchesJournalFilter,
  type JournalFilter,
  type JournalRow
} from "@/lib/draft/journal-model";
import { slotRankForPlayer } from "@/lib/draft/workspace-model";
import { splitHandle } from "@/lib/player";
import { roleTint, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import type { DraftBoard, DraftJournalEntry, DraftPlayer } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

interface DraftJournalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  board: DraftBoard;
  /** Newest first. */
  entries: readonly DraftJournalEntry[] | undefined;
  ontology: RoleOntology | null;
  divisionGrid: DivisionGrid;
  isLoading: boolean;
  /** Why the first load failed. */
  error: unknown;
  /** Refetch the journal after a failed load. */
  onRetry: () => void;
  onOpenProfile: (playerId: number) => void;
}

/** What happened to the draft itself, as opposed to who was picked. */
const EVENTS: Record<string, { icon: LucideIcon; color: string }> = {
  started: { icon: Play, color: "var(--aqt-teal)" },
  resumed: { icon: Play, color: "var(--aqt-teal)" },
  paused: { icon: Pause, color: "var(--aqt-amber)" },
  pick_extended: { icon: Timer, color: "var(--aqt-blue)" },
  rollback: { icon: Undo2, color: "var(--aqt-rose)" },
  completed: { icon: Check, color: "var(--aqt-positive)" },
  cancelled: { icon: Ban, color: "var(--aqt-rose)" }
};

const EVENT_TITLES = ["started", "resumed", "paused", "completed", "cancelled"] as const;

/** Written by the server when an organizer gave no reason: it repeats the badge. */
const DEFAULT_OVERRIDE_REASON = "Admin override";

/** The organizer's log of the room, newest first: every pick and every hand laid on the draft, by round. */
export function DraftJournal({
  open,
  onOpenChange,
  board,
  entries,
  ontology,
  divisionGrid,
  isLoading,
  error,
  onRetry,
  onOpenProfile
}: Readonly<DraftJournalProps>) {
  const t = useTranslations("draftRedesign.shell.journal");
  const tStage = useTranslations("draftRedesign.stage");
  const format = useFormatter();
  const [filter, setFilter] = useState<JournalFilter>("all");
  const [query, setQuery] = useState("");
  // A name pressed here opens the player's card, which takes the focus itself.
  const leavingForCard = useRef(false);

  const rows = useMemo(() => journalRows(entries ?? [], board.picks), [entries, board.picks]);
  const players = useMemo(() => new Map(board.players.map((player) => [player.id, player])), [board.players]);
  const teamNames = useMemo(
    () => new Map(board.teams.map((team) => [team.id, splitHandle(team.name).name])),
    [board.teams]
  );

  const needle = query.trim().toLocaleLowerCase();
  const found = rows.filter((row) => {
    if (needle === "") return true;
    const { entry, previousPlayerId } = row;
    return [
      players.get(entry.player_id ?? 0)?.display.name,
      players.get(previousPlayerId ?? 0)?.display.name,
      teamNames.get(entry.team_id ?? 0),
      entry.actor_name
    ].some((name) => name?.toLocaleLowerCase().includes(needle));
  });
  const shown = found.filter((row) => matchesJournalFilter(row, filter));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        variant="panel"
        className="w-full focus-visible:outline-hidden sm:max-w-[560px]"
        // Not into the search field: on a phone that would open the keyboard over the log.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (leavingForCard.current) event.preventDefault();
          leavingForCard.current = false;
        }}
      >
        <SheetHeader variant="panel">
          <SheetTitle>{t("label")}</SheetTitle>
          <SheetDescription>{entries ? t("count", { count: entries.length }) : t("loading")}</SheetDescription>
        </SheetHeader>

        <div className="grid gap-2.5 border-b border-[color:var(--aqt-border)] px-5 py-3">
          <SearchField
            label={t("search")}
            placeholder={t("search")}
            value={query}
            onValueChange={setQuery}
            className="max-sm:h-11"
          />
          <FilterChipGroup label={t("filterLabel")}>
            {JOURNAL_FILTERS.map((value) => (
              <FilterChip
                key={value}
                active={filter === value}
                count={found.filter((row) => matchesJournalFilter(row, value)).length}
                onClick={() => setFilter(value)}
                className="max-sm:min-h-11"
              >
                {t(`filter.${value}`)}
              </FilterChip>
            ))}
          </FilterChipGroup>
        </div>

        <div
          role="log"
          aria-label={t("label")}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[color:var(--aqt-card)] pb-6 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {isLoading ? (
            <div aria-hidden className="grid gap-5 px-5 py-5">
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-full" />
                  <span className="grid flex-1 gap-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-56" />
                  </span>
                  <Skeleton className="h-3 w-14" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="p-4">
              <LoadErrorNote title={t("error")} error={error} onRetry={onRetry} />
            </div>
          ) : shown.length === 0 ? (
            <p className="px-5 py-14 text-center text-body text-[color:var(--aqt-fg-muted)]">
              {rows.length === 0 ? t("empty") : t("noMatch")}
            </p>
          ) : (
            journalRounds(shown).map((group) => (
              <section key={group[0].entry.id}>
                <h3 className="sticky top-0 z-10 flex items-baseline justify-between gap-3 border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-5 pb-2 pt-4 text-body font-semibold">
                  {group[0].round == null ? t("beforeStart") : tStage("round", { n: group[0].round })}
                  <span className="text-caption font-normal text-[color:var(--aqt-fg-dim)]">
                    {format.dateTime(new Date(group[0].entry.created_at), { day: "numeric", month: "long" })}
                  </span>
                </h3>
                <ol className="py-1.5">
                  {group.map((row) => (
                    <JournalItem
                      key={row.entry.id}
                      row={row}
                      player={players.get(row.entry.player_id ?? 0) ?? null}
                      previous={players.get(row.previousPlayerId ?? 0) ?? null}
                      teamName={teamNames.get(row.entry.team_id ?? 0) ?? null}
                      hasRoleSlots={board.session.roster_shape.has_role_slots}
                      ontology={ontology}
                      divisionGrid={divisionGrid}
                      onOpenProfile={(playerId) => {
                        leavingForCard.current = true;
                        onOpenChange(false);
                        onOpenProfile(playerId);
                      }}
                    />
                  ))}
                </ol>
              </section>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function JournalItem({
  row,
  player,
  previous,
  teamName,
  hasRoleSlots,
  ontology,
  divisionGrid,
  onOpenProfile
}: Readonly<{
  row: JournalRow;
  player: DraftPlayer | null;
  previous: DraftPlayer | null;
  teamName: string | null;
  hasRoleSlots: boolean;
  ontology: RoleOntology | null;
  divisionGrid: DivisionGrid;
  onOpenProfile: (playerId: number) => void;
}>) {
  const t = useTranslations("draftRedesign.shell.journal");
  const tStage = useTranslations("draftRedesign.stage");
  const tBadge = useTranslations("draftRedesign.badge");
  const format = useFormatter();
  const slotLabel = useSlotLabel(ontology);
  const { entry, tookMs } = row;
  const { action } = entry;
  const at = new Date(entry.created_at);
  // A one-role game names no role: every seat is that role.
  const role = entry.role && showsRoles(ontology) ? roleOf(entry.role) : null;
  const event = EVENTS[action];
  const Icon = event?.icon ?? UserPlus;
  const color = event?.color ?? (role ? roleTint(ontology, role) : "var(--aqt-fg-muted)");
  const pickNo = entry.pick_no == null ? null : tStage("pick", { n: entry.pick_no });

  const rank = player
    ? slotRankForPlayer(player, entry.role ? roleOf(entry.role) : null, { has_role_slots: hasRoleSlots })
    : null;

  let title: ReactNode;
  let facts: (string | null)[] = [pickNo, teamName];
  let reason: string | null = null;
  if (isPickAction(action) || action === "player_role_added") {
    title = player ? (
      <>
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={() => onOpenProfile(player.id)}
          className="min-w-0 text-ui font-semibold text-[color:var(--aqt-fg)] hover:text-[color:var(--aqt-teal)]"
        >
          <PersonLabel display={player.display} tag="hidden" />
        </Button>
        {rank == null ? null : (
          <RankCrest
            rank={rank}
            grid={divisionGrid}
            size={18}
            showValue
            className="shrink-0 gap-1 text-caption text-[color:var(--aqt-fg-muted)]"
          />
        )}
      </>
    ) : (
      t("unknownPlayer")
    );
    if (action === "pick_made") {
      facts = [pickNo, teamName, tookMs == null ? null : t("took", { time: formatClock(tookMs, false) })];
    } else if (action === "pick_autopicked") {
      facts = [pickNo, teamName, entry.actor_auth_user_id == null ? t("timeUp") : null];
    } else if (action === "pick_overridden") {
      facts = [pickNo, teamName, previous ? t("instead", { player: previous.display.name }) : null];
      reason = entry.reason === DEFAULT_OVERRIDE_REASON ? null : entry.reason;
    } else {
      facts = [role ? t("roleAdded", { role: slotLabel(role) }) : t("roleAddedPlain")];
      reason = entry.reason;
    }
  } else if (action === "rollback") {
    title = t("rollback", { pick: entry.pick_no ?? "\u2014" });
    facts = [teamName, previous ? t("returned", { player: previous.display.name }) : null];
  } else if (action === "pick_extended") {
    title = t("extended", { seconds: entry.seconds ?? 0 });
  } else {
    const known = EVENT_TITLES.find((name) => name === action);
    title = known ? t(`event.${known}`) : action;
  }

  return (
    // The line runs behind the discs and ties the entries of a round together.
    <li className="relative grid grid-cols-[32px_minmax(0,1fr)_auto] gap-x-3 px-5 py-2 before:absolute before:inset-y-0 before:start-9 before:w-px before:bg-[color:var(--aqt-border)] first:before:top-6 last:before:bottom-[calc(100%-1.5rem)]">
      <span
        aria-hidden
        className="relative grid size-8 place-items-center rounded-full bg-[color:var(--aqt-card)]"
        style={{ boxShadow: `inset 0 0 0 1px ${tint(color, 45)}`, backgroundImage: `linear-gradient(${tint(color, 14)}, ${tint(color, 14)})`, color }}
      >
        {role && !event ? (
          <PlayerRoleIcon role={role} ontology={ontology} size={16} decorative />
        ) : (
          <Icon className="size-4" />
        )}
      </span>
      <div className="min-w-0">
        <div className="flex min-h-6 min-w-0 items-center gap-2 text-ui font-semibold">
          {title}
          {action === "pick_autopicked" ? (
            <Badge hue="var(--aqt-fg-muted)" voice="label" className="shrink-0">
              {tBadge("auto")}
            </Badge>
          ) : action === "pick_overridden" ? (
            <Badge hue="var(--aqt-amber)" voice="label" className="shrink-0">
              {tBadge("override")}
            </Badge>
          ) : null}
          {role && !event ? <span className="sr-only">{slotLabel(role)}</span> : null}
        </div>
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{facts.filter(Boolean).join(" · ")}</p>
        {reason ? (
          <p className="mt-1 border-s-2 border-[color:var(--aqt-border-3)] ps-2.5 text-body text-[color:var(--aqt-fg)]">
            {reason}
          </p>
        ) : null}
      </div>
      <div className="max-w-32 text-end text-caption">
        <time
          dateTime={entry.created_at}
          title={format.dateTime(at, { dateStyle: "long", timeStyle: "medium" })}
          className="block leading-6 tabular-nums text-[color:var(--aqt-fg-muted)]"
        >
          {format.dateTime(at, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
        </time>
        <span className="block truncate text-[color:var(--aqt-fg-dim)]" title={entry.actor_name ?? undefined}>
          {entry.actor_name ?? t("system")}
        </span>
      </div>
    </li>
  );
}
