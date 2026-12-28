"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

import { RankCrest } from "@/components/RankCrest";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { useDraftLayerPad } from "@/hooks/useDraftLayerPad";
import { tint } from "@/lib/colors";
import { getDivisionLabel, resolveDivisionFromRank } from "@/lib/divisions/grid";
import {
  teamsNeedingRole,
  turnsUntil,
  type TeamFilter,
  type TeamSlotCell,
  type TeamSort,
  type TeamView
} from "@/lib/draft/room-model";
import { slotRankForPlayer } from "@/lib/draft/workspace-model";
import { HandleLabel } from "@/components/HandleLabel";
import { PersonLabel } from "@/components/PlayerName";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { roleTint, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { isRoleSlot, OPEN_SLOT_CODE, slotCodesOf } from "@/lib/roster/shape";
import { cn } from "@/lib/utils";
import type { DraftBoard, DraftRole } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { slotColor } from "./slot-color";
import { SortHead } from "./SortHead";

interface TeamRostersProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  /** Already filtered and sorted (`filterSortTeams`). */
  teams: readonly TeamView[];
  filter: TeamFilter;
  sort: TeamSort;
  onSortChange: (sort: TeamSort) => void;
  followed: ReadonlySet<number>;
  onToggleFollow: (teamId: number) => void;
  myTeamId: number | null;
  onlineCaptainIds: ReadonlySet<number>;
  onOpenProfile: (playerId: number) => void;
  onSlotFilter?: (role: DraftRole) => void;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary: names, glyphs and colours of every slot. */
  ontology: RoleOntology | null;
  /** The on-clock accent (paused / overtime / my turn). */
  clockColor: string;
}

interface TeamFiltersProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  filter: TeamFilter;
  onFilterChange: (filter: TeamFilter) => void;
  followed: ReadonlySet<number>;
  myTeamId: number | null;
  ontology: RoleOntology | null;
}

/** Which teams the rosters show: those still looking for a role, those the viewer follows. A second press shows all again. */
export function TeamFilters({
  board,
  teamViews,
  filter,
  onFilterChange,
  followed,
  myTeamId,
  ontology
}: Readonly<TeamFiltersProps>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const { session } = board;
  // Nobody needs anyone once the draft is over, and a one-role game names no role.
  const over = session.status === "completed" || session.status === "cancelled";
  const roles = over || !showsRoles(ontology) ? [] : slotCodesOf(session.roster_shape.slots).filter(isRoleSlot);
  const needs = roles
    .map((role) => ({ role, count: teamsNeedingRole(teamViews, role) }))
    .filter(({ role, count }) => count > 0 || filter === role);
  const followCount = board.teams.filter((team) => followed.has(team.id) || team.id === myTeamId).length;

  return (
    <div role="group" aria-label={t("teams.chips.label")} className="-me-2 flex flex-wrap items-center gap-0.5">
      {needs.length > 0 ? (
        <span aria-hidden className="me-1 text-caption text-[color:var(--aqt-fg-dim)] @max-[640px]/teams:hidden">
          {t("teams.chips.need")}
        </span>
      ) : null}
      {needs.map(({ role, count }) => {
        const label = t("teams.chips.needAria", { role, label: slotLabel(role), count });
        return (
          <FilterToggle
            key={role}
            active={filter === role}
            hue={roleTint(ontology, role)}
            label={label}
            onPress={() => onFilterChange(filter === role ? "all" : role)}
          >
            <PlayerRoleIcon role={role} ontology={ontology} size={16} decorative />
            {count}
          </FilterToggle>
        );
      })}
      {followCount > 0 || filter === "follow" ? (
        <FilterToggle
          active={filter === "follow"}
          hue="var(--aqt-teal)"
          label={t("teams.chips.followAria", { count: followCount })}
          onPress={() => onFilterChange(filter === "follow" ? "all" : "follow")}
        >
          <Star aria-hidden />
          <span className="@max-[560px]/teams:hidden">{t("teams.chips.follow")}</span>
          {followCount}
        </FilterToggle>
      ) : null}
    </div>
  );
}

function FilterToggle({
  active,
  hue,
  label,
  onPress,
  children
}: Readonly<{ active: boolean; hue: string; label: string; onPress: () => void; children: ReactNode }>) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={onPress}
      className={cn(
        "gap-1.5 px-2 font-medium tabular-nums @max-[560px]/teams:px-1.5 max-xl:h-11",
        active ? "text-[color:var(--aqt-fg)] ring-1 ring-inset ring-[color:var(--toggle-hue)]" : "text-[color:var(--aqt-fg-muted)]"
      )}
      style={{ "--toggle-hue": hue, background: active ? tint(hue, 16) : undefined } as CSSProperties}
    >
      {children}
    </Button>
  );
}

/** The head and every team's first line: the seat, the team, its average, its turn. */
const TEAM_LINE =
  "grid grid-cols-[28px_minmax(0,1fr)_60px_102px] items-center gap-x-2 @[440px]/roster:grid-cols-[32px_minmax(0,1fr)_72px_104px]";

export function TeamRosters({
  board,
  teamViews,
  teams,
  filter,
  sort,
  onSortChange,
  followed,
  onToggleFollow,
  myTeamId,
  onlineCaptainIds,
  onOpenProfile,
  onSlotFilter,
  divisionGrid,
  ontology,
  clockColor
}: Readonly<TeamRostersProps>) {
  const t = useTranslations("draftRedesign");
  const shape = board.session.roster_shape;
  const listRef = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  useDraftLayerPad(listRef);
  const currentPickId = board.current_pick?.id ?? null;
  const onClockId = board.current_pick?.draft_team_id ?? null;

  // Bring the team on the clock into view whenever the pick changes — unless
  // the viewer is reading the list, where a jump would yank rows from under them.
  useEffect(() => {
    const list = listRef.current;
    if (list == null || onClockId == null || hovering.current) return;
    const row = list.querySelector<HTMLElement>(`[data-team="${onClockId}"]`);
    if (row) list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight / 2 + 24);
  }, [currentPickId, onClockId]);

  // As many seats as the shape's slots, or as the widest roster the server seated.
  let seats = slotCodesOf(shape.slots).reduce((sum, code) => sum + (shape.slots[code] ?? 0), 0);
  for (const view of teamViews.values()) seats = Math.max(seats, view.cells.length);
  const over = board.session.status === "completed" || board.session.status === "cancelled";
  // In a room full of captains the ones missing stand out; before anybody has come the mark would only repeat itself.
  const someoneOnline = board.teams.some(
    (team) => team.captain_auth_user_id != null && onlineCaptainIds.has(team.captain_auth_user_id)
  );

  return (
    <>
      <div
        role="group"
        aria-label={t("teams.sort.label")}
        className={cn(
          TEAM_LINE,
          "min-h-10 overflow-hidden border-b border-[color:var(--aqt-border)] px-4 text-caption text-[color:var(--aqt-fg-dim)] xl:[scrollbar-gutter:stable]"
        )}
      >
        <SortHead
          label={t("teams.col.seat")}
          title={t("teams.sort.order")}
          active={sort === "order"}
          ascending
          onPress={() => onSortChange("order")}
          className="justify-self-start"
        />
        <span>{t("teams.col.team")}</span>
        <SortHead
          label={t("teams.col.avg")}
          title={t("teams.sort.avg")}
          active={sort === "avg"}
          onPress={() => onSortChange("avg")}
          className="justify-self-start"
        />
        {over ? null : (
          <SortHead
            label={t("teams.col.turn")}
            title={t("teams.sort.next")}
            active={sort === "next"}
            ascending
            onPress={() => onSortChange("next")}
            className="justify-self-end"
          />
        )}
      </div>

      <div
        ref={listRef}
        role="list"
        tabIndex={0}
        aria-label={t("teams.listLabel")}
        onPointerEnter={() => {
          hovering.current = true;
        }}
        onPointerLeave={() => {
          hovering.current = false;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto pb-[var(--draft-layer-h,0px)] outline-hidden xl:pb-14 xl:[scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--aqt-teal)]"
      >
        {teams.map((view) => {
          const { team } = view;
          const isCur = team.id === onClockId;
          const isMe = team.id === myTeamId;
          const isFollowed = followed.has(team.id);
          const online = team.captain_auth_user_id != null && onlineCaptainIds.has(team.captain_auth_user_id);
          const turns = turnsUntil(board, team.id);
          const turn = isCur
            ? t("teams.sub.picking")
            : view.full || turns == null
              ? null
              : turns === 0
                ? t("teams.sub.first")
                : t("teams.sub.in", { n: turns });
          const avgDivision = resolveDivisionFromRank(divisionGrid, view.avgRank);
          const avgLabel = avgDivision == null ? null : getDivisionLabel(divisionGrid, avgDivision);

          return (
            <div
              key={team.id}
              role="listitem"
              data-team={team.id}
              className="group/team grid grid-cols-[minmax(0,1fr)] gap-1.5 border-b border-[color:var(--aqt-border)] px-4 pb-2 pt-1.5"
              style={{
                // The on-clock wash is the clock's own colour, never a fixed
                // teal: teal means "mine" everywhere else in the room.
                background: isCur ? tint(clockColor, 10) : undefined,
                boxShadow: isCur ? `inset 3px 0 0 ${clockColor}` : undefined
              }}
            >
              <div className={TEAM_LINE}>
              {/* The seat's number gives way to its star once the row is pointed at or the team is followed. */}
              <span className="relative grid h-6 items-center">
                <span
                  className={cn(
                    "text-caption tabular-nums text-[color:var(--aqt-fg-faint)] pointer-fine:group-hover/team:opacity-0",
                    isFollowed && "opacity-0"
                  )}
                >
                  {team.draft_position}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-pressed={isFollowed}
                  aria-label={
                    isFollowed ? t("teams.unfollow", { team: team.name }) : t("teams.follow", { team: team.name })
                  }
                  title={t("teams.followTitle")}
                  onClick={() => onToggleFollow(team.id)}
                  className={cn(
                    "absolute -start-1.5 top-0 size-6 focus-visible:opacity-100 group-hover/team:opacity-100",
                    !isFollowed && "opacity-0"
                  )}
                  style={{ color: isFollowed ? "var(--aqt-follow)" : "var(--aqt-fg-faint)" }}
                >
                  <Star aria-hidden fill={isFollowed ? "currentColor" : "none"} />
                </Button>
              </span>
              <span className="flex min-w-0 items-center gap-2">
                <HandleLabel
                  handle={team.name}
                  title={team.name}
                  className={cn("text-ui font-semibold", isMe && "text-[color:var(--aqt-teal)]")}
                  tagClassName="hidden"
                />
                {!over && someoneOnline && !online ? (
                  <span
                    title={t("teams.captainOffline")}
                    className="shrink-0 whitespace-nowrap text-label text-[color:var(--aqt-amber)]"
                  >
                    {t("teams.offline")}
                  </span>
                ) : null}
              </span>
              <span
                title={
                  view.avgRank == null
                    ? t("teams.avgEmpty")
                    : [t("teams.col.avgTitle"), avgLabel].filter(Boolean).join(" · ")
                }
                className="flex items-center gap-1 text-body font-medium tabular-nums"
              >
                <RankCrest division={avgDivision} grid={divisionGrid} size={18} tooltip={false} />
                {view.avgRank == null ? "—" : Math.round(view.avgRank)}
              </span>
              <span
                className={cn("truncate text-end text-caption tabular-nums", isCur ? "font-semibold" : "text-[color:var(--aqt-fg-muted)]")}
                style={isCur ? { color: clockColor } : undefined}
              >
                {turn}
              </span>
              </div>
              {/* A seat each, side by side; in a phone's width the open ones shrink to their glyph so the names fit. */}
              <div
                className="flex flex-wrap gap-1 @[440px]/roster:grid @[440px]/roster:grid-cols-[repeat(var(--seats),minmax(0,1fr))]"
                style={{ "--seats": Math.max(seats, 1) } as CSSProperties}
              >
                {view.cells.map((cell, index) => (
                  <RosterCell
                    key={cell.player?.id ?? `open-${index}`}
                    cell={cell}
                    hasRoleSlots={shape.has_role_slots}
                    onClock={isCur}
                    onSlotFilter={isMe ? onSlotFilter : undefined}
                    onOpenProfile={onOpenProfile}
                    divisionGrid={divisionGrid}
                    ontology={ontology}
                  />
                ))}
              </div>
            </div>
          );
        })}
        {teams.length === 0 && (
          <p className="px-[18px] py-12 text-center text-body text-[color:var(--aqt-fg-muted)]">
            {filter === "follow" ? t("teams.empty.follow") : t("teams.empty.role")}
          </p>
        )}
      </div>
    </>
  );
}

function RosterCell({
  cell,
  hasRoleSlots,
  onClock,
  onSlotFilter,
  onOpenProfile,
  divisionGrid,
  ontology
}: Readonly<{
  cell: TeamSlotCell;
  hasRoleSlots: boolean;
  onClock: boolean;
  /** Set only for MY team's row. */
  onSlotFilter?: (role: DraftRole) => void;
  onOpenProfile: (playerId: number) => void;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
}>) {
  const t = useTranslations("draftRedesign");
  const nameOf = useSlotLabel(ontology);
  const color = slotColor(ontology, cell.code);
  const slotLabel = nameOf(cell.code);
  const named = showsRoles(ontology);

  if (cell.player == null) {
    const { code } = cell;
    const filterRole = onSlotFilter && named && isRoleSlot(code) ? code : null;
    const boxClass = cn(
      "grid h-8 w-7 shrink-0 place-items-center rounded-md border @[440px]/roster:w-auto @[440px]/roster:min-w-0",
      !onClock && "border-dashed"
    );
    const style = { borderColor: tint(color, onClock ? 75 : 32), background: onClock ? tint(color, 13) : undefined };
    const glyph = named ? (
      <span className={onClock ? undefined : "opacity-50"}>
        <PlayerRoleIcon role={isRoleSlot(code) ? code : null} ontology={ontology} size={15} color={color} decorative />
      </span>
    ) : null;
    if (filterRole != null && onSlotFilter) {
      return (
        <RowButton
          aria-label={t("filterBySlot", { role: slotLabel })}
          title={t("teams.cell.openFilter", { role: slotLabel })}
          onClick={() => onSlotFilter(filterRole)}
          className={cn(boxClass, "hover:bg-[color:var(--aqt-overlay-3)]")}
          style={style}
        >
          {glyph}
        </RowButton>
      );
    }
    const label = named ? t("teams.cell.open", { role: slotLabel }) : t("teams.cell.openSeat");
    return (
      <span title={label} className={boxClass} style={style}>
        {glyph}
        <span className="sr-only">{label}</span>
      </span>
    );
  }

  const { player } = cell;
  const tag = player.display.name;
  const rank = slotRankForPlayer(player, cell.role, { has_role_slots: hasRoleSlots });
  const division = resolveDivisionFromRank(divisionGrid, rank);
  const divisionLabel = division == null ? null : getDivisionLabel(divisionGrid, division);
  // Under a role-less shape nobody holds a role: the slot is all there is to name.
  const roleLabel = !named
    ? null
    : !hasRoleSlots || cell.role == null
      ? slotLabel
      : cell.code === OPEN_SLOT_CODE
        ? `${slotLabel} · ${nameOf(cell.role)}`
        : nameOf(cell.role);
  const title = [
    tag,
    roleLabel,
    rank != null ? `${Math.round(rank)} SR` : null,
    divisionLabel,
    player.is_captain ? t("captain") : null,
    cell.offRole ? t("teams.cell.offRole") : null
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <RowButton
      title={title}
      aria-label={title}
      onClick={() => onOpenProfile(player.id)}
      className={cn(
        "flex h-8 w-auto min-w-0 items-center gap-0.5 overflow-hidden rounded-md border border-transparent bg-[color:var(--aqt-overlay-3)] px-1 @[440px]/roster:gap-1 @[440px]/roster:px-1.5 text-caption text-[color:var(--aqt-fg)] hover:bg-[color:var(--aqt-overlay-4)]",
        cell.offRole && "border-dashed border-[color:var(--aqt-amber)]"
      )}
    >
      <RankCrest division={division} grid={divisionGrid} size={16} tooltip={false} />
      <PersonLabel display={player.display} tag="hidden" />
    </RowButton>
  );
}
