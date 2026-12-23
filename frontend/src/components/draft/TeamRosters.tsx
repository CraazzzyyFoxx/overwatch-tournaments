"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, type CSSProperties } from "react";

import { RankCrest } from "@/components/RankCrest";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
import { isRoleSlot, OPEN_SLOT_CODE, slotCodesOf, type SlotCode } from "@/lib/roster/shape";
import { cn } from "@/lib/utils";
import type { DraftBoard, DraftRole } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { slotColor } from "./TeamSockets";

interface TeamRostersProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  /** Already filtered and sorted (`filterSortTeams`). */
  teams: readonly TeamView[];
  filter: TeamFilter;
  onFilterChange: (filter: TeamFilter) => void;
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

const TEAM_SORTS: readonly TeamSort[] = ["order", "next", "avg"];

/** Consecutive runs of one slot code: the header spans one icon over each run. */
function headerGroups(codes: readonly SlotCode[]): { code: SlotCode; span: number }[] {
  const groups: { code: SlotCode; span: number }[] = [];
  for (const code of codes) {
    const last = groups.at(-1);
    if (last?.code === code) last.span += 1;
    else groups.push({ code, span: 1 });
  }
  return groups;
}

export function TeamRosters({
  board,
  teamViews,
  teams,
  filter,
  onFilterChange,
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
  const slotLabel = useSlotLabel(ontology);
  const shape = board.session.roster_shape;
  // A one-role game names no role here: no need chips, no slot heads, no role in a cell.
  const named = showsRoles(ontology);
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

  // Columns: the shape's slots, widened when the server seated more than it holds.
  const shapeCodes = slotCodesOf(shape.slots).flatMap((code) =>
    Array.from({ length: shape.slots[code] ?? 0 }, () => code)
  );
  let columns = shapeCodes.length;
  for (const view of teamViews.values()) columns = Math.max(columns, view.cells.length);
  const columnCodes: SlotCode[] = [
    ...shapeCodes,
    ...Array.from({ length: columns - shapeCodes.length }, () => OPEN_SLOT_CODE)
  ];
  // Every seat gets the same share of what is left once the team has had its
  // 150px: a BattleTag's name part is what these cells exist to show. In a panel
  // under 720px the seats drop to their own row instead of shrinking into
  // 4-character stubs.
  const over = board.session.status === "completed" || board.session.status === "cancelled";
  const rowVars = {
    "--roster-cols": `24px minmax(150px,1.35fr) repeat(${Math.max(columns, 1)}, minmax(0,1fr))`
  } as CSSProperties;
  const rowClass =
    "grid grid-cols-[24px_minmax(0,1fr)] items-center gap-x-1.5 px-4 @[720px]/roster:grid-cols-[var(--roster-cols)]";

  const roleCodes = named ? slotCodesOf(shape.slots).filter(isRoleSlot) : [];
  const followCount = board.teams.filter((team) => followed.has(team.id) || team.id === myTeamId).length;
  const chips: { value: TeamFilter; label: string; count: number; aria: string; role: DraftRole | null }[] = [
    { value: "all", label: t("teams.chips.all"), count: teamViews.size, aria: t("teams.chips.allAria", { count: teamViews.size }), role: null },
    { value: "follow", label: t("teams.chips.follow"), count: followCount, aria: t("teams.chips.followAria", { count: followCount }), role: null },
    // Nobody needs anyone once the draft is over.
    ...(over ? [] : roleCodes).map((role) => {
      const count = teamsNeedingRole(teamViews, role);
      return { value: role, label: t("teams.chips.need"), count, aria: t("teams.chips.needAria", { role, label: slotLabel(role), count }), role };
    })
  ];

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--aqt-border)] px-4 py-3">
        <FilterChipGroup label={t("teams.chips.label")}>
          {chips.filter((chip) => chip.role == null || chip.count > 0 || chip.value === filter).map((chip) => (
            <FilterChip
              key={chip.value}
              active={filter === chip.value}
              accent={chip.role ? roleTint(ontology, chip.role) : undefined}
              aria-label={chip.aria}
              title={chip.role ? chip.aria : undefined}
              count={chip.count}
              onClick={() => onFilterChange(chip.value)}
              className="min-h-11 max-w-full whitespace-nowrap sm:min-h-8"
            >
              {chip.role ? (
                <PlayerRoleIcon role={chip.role} ontology={ontology} size={17} decorative />
              ) : (
                <span className="truncate">{chip.label}</span>
              )}
            </FilterChip>
          ))}
        </FilterChipGroup>
        <ToggleGroup
          variant="pill"
          size="sm"
          value={sort}
          onValueChange={(value) => onSortChange(value as TeamSort)}
          aria-label={t("teams.sort.label")}
          className="ml-auto"
        >
          {TEAM_SORTS.filter((value) => !over || value !== "next").map((value) => (
            <ToggleGroupItem key={value} value={value} className="min-h-11 whitespace-nowrap sm:min-h-0">
              {t(`teams.sort.${value}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div
        className={cn(
          rowClass,
          "h-9 overflow-hidden border-b border-[color:var(--aqt-border)] text-caption text-[color:var(--aqt-fg-dim)] [scrollbar-gutter:stable]"
        )}
        style={rowVars}
      >
        <span>#</span>
        <span>{t("teams.col.team")}</span>
        <span className="hidden @[720px]/roster:contents">
          {headerGroups(columnCodes).map((group, index) => (
            <span
              key={`${group.code}-${index}`}
              title={named ? slotLabel(group.code) : undefined}
              className="flex justify-center"
              style={{ gridColumn: `span ${group.span}` }}
            >
              {named ? (
                <PlayerRoleIcon
                  role={group.code === OPEN_SLOT_CODE ? null : group.code}
                  ontology={ontology}
                  size={16}
                  color={slotColor(ontology, group.code)}
                  label={slotLabel(group.code)}
                />
              ) : null}
            </span>
          ))}
        </span>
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
        className="relative min-h-0 flex-1 overflow-y-auto pb-[var(--draft-layer-h,0px)] outline-hidden xl:pb-14 [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--aqt-teal)]"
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
              className={cn(rowClass, "group/team min-h-12 border-b border-[color:var(--aqt-border)] py-1.5")}
              style={{
                ...rowVars,
                // The on-clock wash is the clock's own colour, never a fixed
                // teal: teal means "mine" everywhere else in the room.
                background: isCur ? tint(clockColor, 10) : isMe ? "var(--aqt-overlay-3)" : "transparent",
                boxShadow: isCur ? `inset 3px 0 0 ${clockColor}` : "none"
              }}
            >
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
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  {over ? null : (
                    /* Shape, not just hue: filled = the captain is here, hollow = not. */
                    <span
                      role="img"
                      aria-label={online ? t("teams.captainOnline") : t("teams.captainOffline")}
                      title={online ? t("teams.captainOnline") : t("teams.captainOffline")}
                      className="size-2 flex-none rounded-full border"
                      style={{
                        background: online ? "var(--aqt-positive)" : "transparent",
                        borderColor: online ? "var(--aqt-positive)" : "var(--aqt-fg-faint)"
                      }}
                    />
                  )}
                  <HandleLabel
                    handle={team.name}
                    title={team.name}
                    className={cn("text-body font-semibold leading-tight", isMe && "text-[color:var(--aqt-teal)]")}
                  />
                </div>
                <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
                  <span
                    title={
                      view.avgRank == null
                        ? t("teams.avgEmpty")
                        : [t("teams.col.avgTitle"), avgLabel].filter(Boolean).join(" · ")
                    }
                    className="flex shrink-0 items-center gap-1"
                  >
                    <RankCrest division={avgDivision} grid={divisionGrid} size={16} tooltip={false} />
                    {view.avgRank == null ? "—" : Math.round(view.avgRank)}
                  </span>
                  {turn ? (
                    <span className="truncate" style={isCur ? { color: clockColor } : undefined}>
                      {turn}
                    </span>
                  ) : null}
                </div>
              </div>
              {/* Wide: `contents` hands the seats straight to the row grid. Narrow:
                  they wrap onto their own row under the team name. */}
              <div className="col-span-full row-start-2 grid grid-cols-[repeat(auto-fit,minmax(88px,1fr))] gap-1 pb-0.5 ps-7 pt-1.5 @[720px]/roster:contents">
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
                {/* Pad a team the server seated fewer cells for, so the avg column stays aligned. */}
                {view.cells.length < columns && (
                  <span
                    className="hidden @[720px]/roster:block"
                    style={{ gridColumn: `span ${columns - view.cells.length}` }}
                  />
                )}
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
    const boxClass = "grid h-8 min-w-0 place-items-center rounded-md border border-dashed";
    const borderColor = tint(color, onClock ? 80 : 32);
    const glyph = named ? (
      <span className={onClock ? undefined : "opacity-50"}>
        <PlayerRoleIcon role={isRoleSlot(code) ? code : null} ontology={ontology} size={14} color={color} decorative />
      </span>
    ) : null;
    if (filterRole != null && onSlotFilter) {
      return (
        <RowButton
          aria-label={t("filterBySlot", { role: slotLabel })}
          title={t("teams.cell.openFilter", { role: slotLabel })}
          onClick={() => onSlotFilter(filterRole)}
          className={cn(boxClass, "hover:bg-[color:var(--aqt-overlay-3)]")}
          style={{ borderColor }}
        >
          {glyph}
        </RowButton>
      );
    }
    const label = named ? t("teams.cell.open", { role: slotLabel }) : t("teams.cell.openSeat");
    return (
      <span title={label} className={boxClass} style={{ borderColor }}>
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
        "flex h-8 min-w-0 items-center gap-1 overflow-hidden rounded-md border border-transparent bg-[color:var(--aqt-overlay-2)] px-1 text-caption font-medium text-[color:var(--aqt-fg)] hover:bg-[color:var(--aqt-overlay-4)]",
        cell.offRole && "border-dashed border-[color:var(--aqt-amber)]"
      )}
    >
      <RankCrest division={division} grid={divisionGrid} size={17} tooltip={false} />
      <PersonLabel display={player.display} tag="hidden" />
    </RowButton>
  );
}
