"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState, type CSSProperties } from "react";

import { HandleLabel } from "@/components/HandleLabel";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { useSubRoleLabel } from "@/hooks/useSubRoleLabel";
import { getDivisionLabel, resolveDivisionFromRank } from "@/lib/divisions/grid";
import { outcomeRows, type OutcomeRow, type OutcomeSeat, type OutcomeSort } from "@/lib/draft/outcome-model";
import { roundDirection, roundNumbers, type TeamView } from "@/lib/draft/room-model";
import {
  allPlayerHeroes,
  filterDraftPlayers,
  slotRankForPlayer,
  type DraftTeamsTab,
  type DraftViewParams
} from "@/lib/draft/workspace-model";
import { roleTint, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import { isRoleSlot, slotCodesOf, type SlotCode } from "@/lib/roster/shape";
import { cn } from "@/lib/utils";
import type { DraftBoard, DraftPick } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { DirectionIcon } from "./DraftOrderGrid";
import { HeroFilter } from "./pool/HeroFilter";
import { PoolEmpty } from "./pool/PoolEmpty";
import { SortHead } from "./SortHead";
import { FilterToggle } from "./TeamRosters";
import { TeamSeat } from "./TeamSeat";

interface FinishedDraftProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  /** A table; narrower, a block per team and the picks as a list. */
  wide: boolean;
  viewParams: DraftViewParams;
  onViewParamsChange: (patch: Partial<DraftViewParams>) => void;
  followed: ReadonlySet<number>;
  onToggleFollow: (teamId: number) => void;
  myTeamId: number | null;
  profileId: number | null;
  onOpenProfile: (playerId: number) => void;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
}

/** The seat, the team, its average, then a column per player. */
const TABLE_GRID =
  "grid grid-cols-[36px_minmax(0,0.8fr)_84px_repeat(var(--seats),minmax(0,1.12fr))] items-center px-4";

/** A draft that is over: every team in one line and every player once, over their roles or over the rounds. */
export function FinishedDraft({
  board,
  teamViews,
  wide,
  viewParams,
  onViewParamsChange,
  followed,
  onToggleFollow,
  myTeamId,
  profileId,
  onOpenProfile,
  divisionGrid,
  ontology
}: Readonly<FinishedDraftProps>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const subRoleName = useSubRoleLabel();
  // Uncontrolled for the same reason as the pool's: the URL is written late and would eat what is being typed.
  const searchRef = useRef<HTMLInputElement>(null);
  const [heroes, setHeroes] = useState<ReadonlySet<string>>(() => new Set());
  const [followedOnly, setFollowedOnly] = useState(false);
  const [pickedSort, setSort] = useState<OutcomeSort>("order");
  // Under a shape of open slots nobody holds a role, whatever they registered for.
  const named = showsRoles(ontology) && board.session.roster_shape.has_role_slots;
  const roles = named ? slotCodesOf(board.session.roster_shape.slots).filter(isRoleSlot) : [];
  const tab: DraftTeamsTab = viewParams.teams === "order" ? "order" : "rosters";
  const byRounds = tab === "order";
  // A round is a column of the other view only.
  const sort = byRounds || typeof pickedSort !== "number" ? pickedSort : "order";
  const { query } = viewParams;
  // A filter left over from the live room counts only where a button here can lift it.
  const role = roles.find((code) => code === viewParams.role) ?? "all";

  const rounds = useMemo(() => roundNumbers(board), [board]);
  const rows = useMemo(() => outcomeRows(board, teamViews, sort), [board, teamViews, sort]);
  const players = useMemo(() => board.players.filter((player) => player.drafted_by_team_id != null), [board.players]);
  /** Whom the name and the heroes leave; `null` while neither asks. */
  const found = useMemo(() => {
    if (query === "" && heroes.size === 0) return null;
    return new Set(
      filterDraftPlayers(players, { role: "all", sort: "rank", query }, null, {
        sorted: false,
        roleName: slotLabel,
        subRoleName
      })
        .filter((player) => heroes.size === 0 || allPlayerHeroes(player).some((hero) => heroes.has(hero.slug)))
        .map((player) => player.id)
    );
  }, [players, query, heroes, slotLabel, subRoleName]);

  const isMine = (teamId: number) => followed.has(teamId) || teamId === myTeamId;
  const matches = (seat: OutcomeSeat) =>
    seat.player != null &&
    (found == null || found.has(seat.player.id)) &&
    // Of the picks only: a captain was never picked on a role, and every team has somebody on each.
    (role === "all" || (seat.pick != null && seat.role === role));
  const filtering = found != null || role !== "all";
  const shown = rows.filter(
    ({ view, byRole }) =>
      (!followedOnly || isMine(view.team.id)) &&
      (found == null || byRole.some((seat) => seat.player != null && found.has(seat.player.id)))
  );
  const followCount = board.teams.filter((team) => isMine(team.id)).length;
  const resetFilters = () => {
    setHeroes(new Set());
    setFollowedOnly(false);
    if (searchRef.current) searchRef.current.value = "";
    onViewParamsChange({ role: "all", query: "" });
  };

  const tabsList = (
    <TabsList aria-label={t("finished.viewLabel")} className="-ms-3 w-auto flex-none">
      <TabsTrigger value="rosters" className="h-12 xl:h-13">
        {named ? t("finished.byRole") : t("teams.tabs.rosters")}
      </TabsTrigger>
      <TabsTrigger value="order" className="h-12 xl:h-13">
        {t("finished.byRound")}
      </TabsTrigger>
    </TabsList>
  );
  const search = (
    <SearchField
      ref={searchRef}
      label={t("pool.search")}
      defaultValue={query}
      onChange={(event) => onViewParamsChange({ query: event.target.value })}
      placeholder={t("pool.search")}
      containerClassName={cn("min-w-0 flex-1", wide && "max-w-60")}
      className="max-sm:h-11"
    />
  );
  const heroFilter = <HeroFilter players={players} selected={heroes} onChange={setHeroes} />;
  const toggles =
    roles.length > 0 || followCount > 0 ? (
      <div role="group" aria-label={t("finished.filterLabel")} className="-me-2 flex min-w-0 flex-wrap items-center gap-0.5 max-xl:-ms-2 xl:flex-none">
        {roles.map((code) => {
          const count = board.picks.filter(
            (pick) => pick.picked_player_id != null && roleOf(pick.target_role) === code
          ).length;
          return (
            <FilterToggle
              key={code}
              active={role === code}
              hue={roleTint(ontology, code)}
              label={t("finished.roleAria", { role: slotLabel(code), count })}
              onPress={() => onViewParamsChange({ role: role === code ? "all" : code })}
            >
              <PlayerRoleIcon role={code} ontology={ontology} size={16} decorative />
              {count}
            </FilterToggle>
          );
        })}
        {followCount > 0 ? (
          <FilterToggle
            active={followedOnly}
            hue="var(--aqt-teal)"
            label={t("teams.chips.followAria", { count: followCount })}
            onPress={() => setFollowedOnly(!followedOnly)}
          >
            <Star aria-hidden />
            <span>{t("teams.chips.follow")}</span>
            {followCount}
          </FilterToggle>
        ) : null}
      </div>
    ) : null;

  const seatProps = { divisionGrid, ontology, named, hasRoleSlots: board.session.roster_shape.has_role_slots, onOpenProfile };
  const orderHead = (
    <SortHead
      label={t("teams.col.seat")}
      title={t("teams.sort.order")}
      active={sort === "order"}
      ascending
      onPress={() => setSort("order")}
      className="justify-self-start"
    />
  );
  const averageHead = (
    <SortHead
      label={t("teams.col.avg")}
      title={t("teams.sort.avg")}
      active={sort === "avg"}
      onPress={() => setSort("avg")}
      className="justify-self-start"
    />
  );

  const table = () => {
    // The widest roster names the columns: the server may have seated more than the shape holds.
    const widest = rows.reduce<OutcomeSeat[]>((most, row) => (row.byRole.length > most.length ? row.byRole : most), []);
    const groups: { code: SlotCode; span: number }[] = [];
    for (const { code } of widest) {
      const last = groups.at(-1);
      if (last?.code === code) last.span += 1;
      else groups.push({ code, span: 1 });
    }
    return (
      <div
        role="table"
        aria-label={t("teams.listLabel")}
        style={{ "--seats": Math.max(byRounds ? rounds.length + 1 : widest.length, 1) } as CSSProperties}
      >
        <div
          role="row"
          data-pinned=""
          className={cn(
            TABLE_GRID,
            "sticky top-[calc(var(--aqt-header-h)+3.25rem)] z-10 h-10 border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] text-caption text-[color:var(--aqt-fg-dim)]"
          )}
        >
          <span role="columnheader" aria-sort={sort === "order" ? "ascending" : undefined}>
            {orderHead}
          </span>
          <span role="columnheader">{t("teams.col.team")}</span>
          <span role="columnheader" aria-sort={sort === "avg" ? "descending" : undefined}>
            {averageHead}
          </span>
          {byRounds ? (
            <>
              <span role="columnheader" className="ps-[11px]">
                {/* A mix may have crowned somebody the team had picked: the first seat is then no captain's. */}
                {rows.every(({ byRound: [seated] }) => seated?.player?.is_captain ?? true) ? t("captain") : t("finished.seated")}
              </span>
              {rounds.map((round) => {
                const direction = roundDirection(board, round);
                return (
                  <span
                    key={round}
                    role="columnheader"
                    aria-sort={sort === round ? "ascending" : undefined}
                    className="flex min-w-0 items-center gap-1.5 ps-[11px]"
                  >
                    <SortHead
                      label={t("stage.round", { n: round })}
                      title={t("teams.order.roundTitle", { n: round, direction })}
                      active={sort === round}
                      ascending
                      onPress={() => setSort(sort === round ? "order" : round)}
                    />
                    {sort === round ? null : <DirectionIcon direction={direction} />}
                  </span>
                );
              })}
            </>
          ) : named ? (
            groups.map(({ code, span }, index) => (
              <span
                key={`${code}-${index}`}
                role="columnheader"
                aria-colspan={span}
                className="flex min-w-0 items-center gap-1.5 ps-[11px]"
                style={{ gridColumn: `span ${span}` }}
              >
                <PlayerRoleIcon role={isRoleSlot(code) ? code : null} ontology={ontology} size={16} decorative />
                <span className="truncate">{slotLabel(code)}</span>
              </span>
            ))
          ) : (
            <span role="columnheader" aria-colspan={widest.length} className="ps-[11px]" style={{ gridColumn: `span ${Math.max(widest.length, 1)}` }}>
              {t("finished.players")}
            </span>
          )}
        </div>
        {shown.map((row) => {
          const { team } = row.view;
          return (
            <div
              key={team.id}
              role="row"
              data-team={team.id}
              className={cn(TABLE_GRID, "group/team min-h-13 border-b border-[color:var(--aqt-border)]")}
            >
              <span role="cell">
                <TeamSeat team={team} followed={followed.has(team.id)} onToggleFollow={onToggleFollow} />
              </span>
              <span role="rowheader" className="flex min-w-0 pe-3">
                <TeamName view={row.view} mine={team.id === myTeamId} />
              </span>
              <span role="cell">
                <Average view={row.view} divisionGrid={divisionGrid} />
              </span>
              {(byRounds ? row.byRound : row.byRole).map((seat, index) => (
                <span role="cell" key={seat?.player?.id ?? `none-${index}`} className="@container/seat min-w-0">
                  {seat?.player ? (
                    <Seat
                      seat={seat}
                      roleShown={byRounds}
                      faded={filtering && !matches(seat)}
                      active={seat.player.id === profileId}
                      {...seatProps}
                    />
                  ) : (
                    <NoSeat />
                  )}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    );
  };

  const blocks = () => (
    <>
      <div className="flex min-h-11 items-center gap-5 border-b border-[color:var(--aqt-border)] px-4 text-caption">
        {orderHead}
        {averageHead}
      </div>
      <div role="list" aria-label={t("teams.listLabel")} className="grid md:grid-cols-2">
        {shown.map((row) => (
          <TeamBlock
            key={row.view.team.id}
            row={row}
            mine={row.view.team.id === myTeamId}
            followed={followed.has(row.view.team.id)}
            onToggleFollow={onToggleFollow}
            faded={(seat) => filtering && !matches(seat)}
            profileId={profileId}
            {...seatProps}
          />
        ))}
      </div>
    </>
  );

  const pickList = () => {
    const picks = shown
      .flatMap(({ view, byRole }) =>
        byRole.flatMap((seat) => (seat.pick && matches(seat) ? [{ team: view.team, seat, pick: seat.pick }] : []))
      )
      .sort((left, right) => left.pick.overall_no - right.pick.overall_no);
    // A filtered list has gaps, so it drops the round heads.
    const whole = !filtering && !followedOnly;
    if (picks.length === 0) return <PoolEmpty kind={whole ? "none" : "filtered"} onReset={resetFilters} />;
    return (
      <ol aria-label={t("finished.picks")}>
        {picks.map(({ team, seat, pick }, index) => (
          <li key={pick.id}>
            {whole && pick.round_no !== picks[index - 1]?.pick.round_no ? (
              <h3 className="border-b border-[color:var(--aqt-border)] px-4 pb-2 pt-4 text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
                {t("stage.round", { n: pick.round_no })}
              </h3>
            ) : null}
            <PickRow team={team.name} seat={seat} pick={pick} active={seat.player?.id === profileId} {...seatProps} />
          </li>
        ))}
      </ol>
    );
  };

  return (
    <Tabs value={tab} onValueChange={(value) => onViewParamsChange({ teams: value as DraftTeamsTab })} asChild>
      <Card asChild className="min-w-0 overflow-clip">
        <section aria-labelledby="finished-draft-heading">
          <h2 id="finished-draft-heading" className="sr-only">
            {t("teams.title")}
          </h2>
          <div
            data-pinned=""
            className="sticky top-[var(--aqt-header-h)] z-10 flex items-center gap-2 border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-4 xl:h-13"
          >
            {tabsList}
            {wide ? (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                {search}
                {heroFilter}
                {toggles}
              </div>
            ) : null}
          </div>
          {wide ? null : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[color:var(--aqt-border)] px-4 py-2">
              <div className="flex min-w-0 flex-[1_1_220px] items-center gap-2">
                {search}
                {heroFilter}
              </div>
              {toggles}
            </div>
          )}
          {(["rosters", "order"] as const).map((value) => (
            <TabsContent
              key={value}
              value={value}
              // `relative` keeps the rows' screen-reader text inside the box: unanchored it would stretch the page.
              className="relative mt-0 focus-visible:ring-inset"
            >
              {value !== tab ? null : byRounds && !wide ? (
                pickList()
              ) : shown.length === 0 ? (
                <PoolEmpty kind="filtered" onReset={resetFilters} />
              ) : wide ? (
                table()
              ) : (
                blocks()
              )}
            </TabsContent>
          ))}
        </section>
      </Card>
    </Tabs>
  );
}

interface SeatContext {
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  /** The game has roles to tell apart. */
  named: boolean;
  hasRoleSlots: boolean;
  onOpenProfile: (playerId: number) => void;
}

function TeamName({ view, mine }: Readonly<{ view: TeamView; mine: boolean }>) {
  return (
    <HandleLabel
      handle={view.team.name}
      title={view.team.name}
      className={cn("text-ui font-semibold", mine && "text-[color:var(--aqt-teal)]")}
      tagClassName="hidden"
    />
  );
}

function Average({ view, divisionGrid }: Readonly<{ view: TeamView; divisionGrid: DivisionGrid }>) {
  const t = useTranslations("draftRedesign");
  return (
    <span title={t("teams.col.avgTitle")} className="flex text-body font-medium">
      <RankCrest rank={view.avgRank} grid={divisionGrid} size={20} showValue />
    </span>
  );
}

function NoSeat() {
  const t = useTranslations("draftRedesign");
  return (
    <span title={t("teams.order.skipped")} className="ps-[11px] text-body text-[color:var(--aqt-fg-faint)]">
      —<span className="sr-only">{t("teams.order.skipped")}</span>
    </span>
  );
}

/** What a seat says in words: the glyphs and numbers of its cell are too short to be read out. */
function useSeatTitle({ divisionGrid, ontology, named, hasRoleSlots }: Omit<SeatContext, "onOpenProfile">) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  return ({ player, role, offRole, pick }: OutcomeSeat) => {
    const rank = player ? slotRankForPlayer(player, role, { has_role_slots: hasRoleSlots }) : null;
    const division = resolveDivisionFromRank(divisionGrid, rank);
    return [
      player?.display.name,
      named && role != null ? slotLabel(role) : null,
      rank == null ? null : `${Math.round(rank)} SR`,
      division == null ? null : getDivisionLabel(divisionGrid, division),
      pick ? t(`finished.made.${madeBy(pick)}`, { n: pick.overall_no }) : null,
      player?.is_captain ? t("captain") : null,
      offRole ? t("teams.cell.offRole") : null
    ]
      .filter(Boolean)
      .join(" · ");
  };
}

/** Who made the pick. An override may stand on a pick the clock had already made: the organizer's word is the last. */
const madeBy = (pick: DraftPick) => (pick.is_admin_override ? "override" : pick.is_autopick ? "auto" : "pick");

const SEAT_BUTTON =
  "flex w-full min-w-0 items-center overflow-hidden rounded-lg border border-transparent text-left hover:bg-[color:var(--aqt-overlay-3)]";
const ACTIVE_SEAT = "border-[color:var(--aqt-teal)] bg-[color:color-mix(in_srgb,var(--aqt-teal)_16%,transparent)]";

/** One player of the table: who, on what rating, and which pick brought them. */
function Seat({
  seat,
  roleShown,
  faded,
  active,
  onOpenProfile,
  ...context
}: Readonly<SeatContext & { seat: OutcomeSeat; roleShown: boolean; faded: boolean; active: boolean }>) {
  const t = useTranslations("draftRedesign");
  const title = useSeatTitle(context)(seat);
  const { player, role, offRole, pick } = seat;
  if (!player) return null;
  const rank = slotRankForPlayer(player, role, { has_role_slots: context.hasRoleSlots });
  const how = pick ? t(`finished.made.${madeBy(pick)}`, { n: pick.overall_no }) : player.is_captain ? t("finished.captain") : null;
  return (
    <RowButton
      data-player-name={player.id}
      aria-current={active ? "true" : undefined}
      aria-label={title}
      title={title}
      onClick={() => onOpenProfile(player.id)}
      className={cn(
        SEAT_BUTTON,
        // At 1280 a column is only just as wide as the longest line under a name.
        "h-11 gap-2.5 px-2.5 @max-[190px]/seat:gap-1.5 @max-[190px]/seat:pe-0",
        offRole && "border-dashed border-[color:var(--aqt-amber)]",
        faded && "opacity-35",
        active && ACTIVE_SEAT
      )}
    >
      <RankCrest rank={rank} grid={context.divisionGrid} size={26} tooltip={false} />
      <span className="grid min-w-0">
        <PersonLabel display={player.display} tag="hidden" className="text-body font-medium leading-[1.3]" />
        <span className="flex min-w-0 items-center text-label tabular-nums leading-[1.3] text-[color:var(--aqt-fg-dim)]">
          {/* Over its own column a role needs no glyph; a flex seat's column does not say who sat in it. */}
          {context.named && role != null && (roleShown || role !== seat.code) ? (
            <span className="me-1.5 inline-flex @max-[190px]/seat:me-1">
              <PlayerRoleIcon role={role} ontology={context.ontology} size={12} decorative />
            </span>
          ) : null}
          {rank == null ? null : (
            <span className={cn(how && "@max-[128px]/seat:hidden")}>
              {Math.round(rank)}
              {how ? <span className="mx-1.5 opacity-60 @max-[190px]/seat:mx-0.5">·</span> : null}
            </span>
          )}
          <span className={cn("truncate", pick?.is_admin_override && "font-medium text-[color:var(--aqt-amber)]")}>{how}</span>
        </span>
      </span>
    </RowButton>
  );
}

/** A team where the table does not fit: its players under each other by role. */
function TeamBlock({
  row,
  mine,
  followed,
  onToggleFollow,
  faded,
  profileId,
  onOpenProfile,
  ...context
}: Readonly<
  SeatContext & {
    row: OutcomeRow;
    mine: boolean;
    followed: boolean;
    onToggleFollow: (teamId: number) => void;
    faded: (seat: OutcomeSeat) => boolean;
    profileId: number | null;
  }
>) {
  const titleOf = useSeatTitle(context);
  const { view, byRole } = row;
  const codes = [...new Set(byRole.map((seat) => seat.code))];
  return (
    <div
      role="listitem"
      data-team={view.team.id}
      className="group/team grid content-start gap-0.5 border-b border-[color:var(--aqt-border)] px-4 py-2.5"
    >
      <div className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center">
        <TeamSeat team={view.team} followed={followed} onToggleFollow={onToggleFollow} />
        <TeamName view={view} mine={mine} />
        <Average view={view} divisionGrid={context.divisionGrid} />
      </div>
      {codes.map((code) => (
        <div key={code} className="grid grid-cols-[28px_minmax(0,1fr)] items-start">
          <span className="flex h-8 items-center">
            {context.named ? (
              <PlayerRoleIcon role={isRoleSlot(code) ? code : null} ontology={context.ontology} size={15} decorative />
            ) : null}
          </span>
          <div className="-ms-1.5 grid grid-cols-2">
            {byRole
              .filter((seat) => seat.code === code)
              .map((seat, index) => {
                const { player } = seat;
                if (!player) return <NoSeat key={`none-${index}`} />;
                const title = titleOf(seat);
                return (
                  <RowButton
                    key={player.id}
                    data-player-name={player.id}
                    aria-current={player.id === profileId ? "true" : undefined}
                    aria-label={title}
                    title={title}
                    onClick={() => onOpenProfile(player.id)}
                    className={cn(
                      SEAT_BUTTON,
                      "h-8 gap-1.5 px-1.5 text-body",
                      seat.offRole && "border-dashed border-[color:var(--aqt-amber)]",
                      faded(seat) && "opacity-35",
                      player.id === profileId && ACTIVE_SEAT
                    )}
                  >
                    <RankCrest
                      rank={slotRankForPlayer(player, seat.role, { has_role_slots: context.hasRoleSlots })}
                      grid={context.divisionGrid}
                      size={20}
                      tooltip={false}
                    />
                    <PersonLabel display={player.display} tag="hidden" />
                  </RowButton>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** One pick of the list a narrow screen reads the rounds as. */
function PickRow({
  team,
  seat,
  pick,
  active,
  onOpenProfile,
  ...context
}: Readonly<SeatContext & { team: string; seat: OutcomeSeat; pick: DraftPick; active: boolean }>) {
  const t = useTranslations("draftRedesign");
  const { player, role } = seat;
  const made = madeBy(pick);
  if (!player) return null;
  return (
    <RowButton
      data-player-name={player.id}
      aria-current={active ? "true" : undefined}
      title={t("pool.row.open")}
      onClick={() => onOpenProfile(player.id)}
      className="grid min-h-13 w-full grid-cols-[28px_20px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-[color:var(--aqt-border)] px-4 py-1.5 text-left"
    >
      <span className="text-caption tabular-nums text-[color:var(--aqt-fg-dim)]">{pick.overall_no}</span>
      <span className="flex">
        {context.named && role != null ? <PlayerRoleIcon role={role} ontology={context.ontology} size={18} /> : null}
      </span>
      <span className="grid min-w-0">
        <PersonLabel display={player.display} tag="hidden" className="text-ui font-semibold" />
        <span className="flex min-w-0 items-center text-caption text-[color:var(--aqt-fg-muted)]">
          <HandleLabel handle={team} tagClassName="hidden" />
          {made === "pick" ? null : (
            <span className={cn("shrink-0", made === "override" && "text-[color:var(--aqt-amber)]")}>
              <span aria-hidden className="mx-1.5 text-[color:var(--aqt-fg-faint)]">
                ·
              </span>
              {t(`finished.madeShort.${made}`)}
            </span>
          )}
        </span>
      </span>
      <RankCrest
        rank={slotRankForPlayer(player, role, { has_role_slots: context.hasRoleSlots })}
        grid={context.divisionGrid}
        size={20}
        showValue
        className="text-body"
      />
    </RowButton>
  );
}
