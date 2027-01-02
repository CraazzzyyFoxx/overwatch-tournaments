"""Player-vs-population and hero-vs-hero comparison queries."""

import functools
import typing

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.core import enums
from shared.disciplines import DISCIPLINES
from shared.division_grid import DivisionGrid, division_filter_predicates
from shared.models.achievements.achievement import AchievementRule
from shared.repository.stats_queries import stat_value
from shared.schemas.role import RoleRef
from shared.services.achievement_effective import build_effective_achievement_rows_subquery, earned_in_sight
from shared.services.tournament.visibility import community_history_scope, community_scope
from src.services.discipline_queries import DisciplineQueries
from src.services.encounter_seats import Seat, user_live_seat_ids

from ._scope import _compare_user_scope_exists, canonical_division_predicates, player_role_filter

COMPARE_METRIC_DEFINITIONS: tuple[tuple[str, str, bool], ...] = (
    ("tournaments_count", "Tournaments", True),
    ("achievements_count", "Achievements", True),
    ("maps_total", "Maps Played", True),
    ("maps_won", "Maps Won", True),
    ("maps_winrate", "Map Winrate", True),
    ("avg_placement", "Average Placement", False),
    ("avg_playoff_placement", "Average Playoff Placement", False),
    ("avg_group_placement", "Average Group Placement", False),
    ("avg_closeness", "Average Closeness", True),
    ("mvp_score_avg", "MVP Score", False),
    ("eliminations_avg_10", "Eliminations", True),
    ("final_blows_avg_10", "Final Blows", True),
    ("hero_damage_dealt_avg_10", "Hero Damage", True),
    ("healing_dealt_avg_10", "Healing Dealt", True),
)


def _per_10(lines: sa.CTE, stat: str) -> sa.ColumnElement[float]:
    """Column ``stat`` per 10 minutes of the matches it was observed in. Reduced in the keys' order: a float sum must
    not depend on the plan."""
    order = (lines.c.match_id, lines.c.workspace_member_id, lines.c.entity_id)
    value = lines.c[stat]
    seconds = sa.func.sum(aggregate_order_by(lines.c.duration_s, *order)).filter(value.is_not(None))
    return sa.func.sum(aggregate_order_by(value, *order)) / sa.func.nullif(seconds, 0) * 600


class UserCompareQueries(DisciplineQueries):
    """Compare-tab queries: cohort metrics, hero-vs-hero stats and their catalogs."""

    def _average(self, lines: sa.CTE, stat: str) -> sa.ColumnElement[float]:
        """A summed stat per 10 minutes; a share or a ratio (accuracy, K/D) as its mean over the maps, a best as the
        best: scaled by time, neither would mean anything."""
        aggregation = next((d.aggregation for d in DISCIPLINES[self.discipline].stat_defs if d.code == stat), "sum")
        if aggregation not in ("avg", "max"):
            return _per_10(lines, stat)
        order = (lines.c.match_id, lines.c.workspace_member_id, lines.c.entity_id)
        return getattr(sa.func, aggregation)(aggregate_order_by(lines.c[stat], *order))

    @property
    def comparable_stats(self) -> tuple[enums.LogStatsName, ...]:
        """The game's declared character stats outside the hidden ``team`` and ``impact`` groups, playtime aside: what a
        character comparison reports when the caller names none. ``()`` for a game that declares none (LoL) — never
        another game's vocabulary."""
        declared = {d.code for d in DISCIPLINES[self.discipline].stat_defs if d.group not in ("team", "impact")}
        return tuple(
            stat for stat in enums.LogStatsName if stat.value in declared and stat != enums.LogStatsName.HeroTimePlayed
        )

    async def get_compare_catalog_entities(
        self,
        session: AsyncSession,
        *,
        left_hero_id: int | None,
        right_hero_id: int | None,
        map_id: int | None,
    ) -> tuple[models.CatalogEntity | None, models.CatalogEntity | None, models.CatalogEntity | None]:
        """Load the optional left character, right character, and map of this game in one round trip."""
        if left_hero_id is None and right_hero_id is None and map_id is None:
            return None, None, None
        left_hero = aliased(models.CatalogEntity, name="compare_left_hero")
        right_hero = aliased(models.CatalogEntity, name="compare_right_hero")
        compare_map = aliased(models.CatalogEntity, name="compare_map")
        anchor = sa.select(sa.literal(1).label("anchor")).subquery("compare_catalog_anchor")

        statement = (
            sa.select(left_hero, right_hero, compare_map)
            .select_from(anchor)
            .outerjoin(
                left_hero,
                sa.and_(
                    left_hero.id == left_hero_id if left_hero_id is not None else sa.false(),
                    left_hero.kind == "character",
                    left_hero.discipline == self.discipline,
                ),
            )
            .outerjoin(
                right_hero,
                sa.and_(
                    right_hero.id == right_hero_id if right_hero_id is not None else sa.false(),
                    right_hero.kind == "character",
                    right_hero.discipline == self.discipline,
                ),
            )
            .outerjoin(
                compare_map,
                sa.and_(
                    compare_map.id == map_id if map_id is not None else sa.false(),
                    compare_map.kind == "map",
                    compare_map.discipline == self.discipline,
                ),
            )
        )
        row = (await session.execute(statement)).one()
        return row[0], row[1], row[2]

    def _compare_scoped_players_cte(
        self,
        *,
        role: RoleRef | None,
        div_min: int | None,
        div_max: int | None,
        tournament_id: int | None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
        name: str = "compare_scoped_players",
        require_finished: bool = True,
        user_ids: list[int] | None = None,
    ) -> sa.CTE:
        """Resolve eligible roster rows once for all grouped compare metrics. MATERIALIZED: inlined into its one reader,
        the planner re-runs the division lookup for every stat line."""

        filters: list[typing.Any] = [
            models.Player.is_substitution.is_(False),
            community_history_scope(models.Tournament.workspace_id, models.Tournament.id, workspace_id, tournament_id),
        ]
        if user_ids is not None:
            filters.append(models.WorkspaceMember.player_id.in_(user_ids))
        if require_finished:
            filters.extend(
                [
                    models.Tournament.is_finished.is_(True),
                ]
            )
        if role is not None:
            filters.append(player_role_filter(models.Player, role))
        # All-workspaces bounds are canonical ladder numbers, the workspace grid's tier numbers otherwise.
        if workspace_id is None:
            filters.extend(
                canonical_division_predicates(
                    models.Player.rank, models.Player.tournament_id, self.discipline, div_min=div_min, div_max=div_max
                )
            )
        else:
            filters.extend(division_filter_predicates(models.Player.rank, div_min, div_max, grid))
        if tournament_id is not None:
            filters.append(models.Player.tournament_id == tournament_id)

        return (
            sa.select(
                models.WorkspaceMember.player_id.label("user_id"),
                models.Player.team_id.label("team_id"),
                models.Player.tournament_id.label("tournament_id"),
            )
            .select_from(models.Player)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
            .where(models.Tournament.discipline == self.discipline)
            .where(*filters)
            .cte(name)
            .prefix_with("MATERIALIZED")
        )

    def _compare_metrics_query_v2(
        self,
        *,
        user_ids: list[int] | None,
        role: RoleRef | None = None,
        div_min: int | None = None,
        div_max: int | None = None,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> sa.Select:
        """Build one set-based query instead of correlated subqueries per user."""

        scoped_players = self._compare_scoped_players_cte(
            user_ids=user_ids,
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
        )
        stat_scoped_players = self._compare_scoped_players_cte(
            user_ids=user_ids,
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
            name="compare_stat_scoped_players",
            require_finished=False,
        )
        has_scope_filter = role is not None or div_min is not None or div_max is not None or tournament_id is not None
        # Which roster rows count: role/division narrow them, and so does the
        # workspace — a workspace's tournaments are a subset, and a candidate's
        # rows from someone else's workspace must not reach the metrics. The
        # per-stat joins below key on (user_id, team_id), which a tournament_id
        # filter handles via Encounter instead, hence the two separate flags.
        has_roster_filter = role is not None or div_min is not None or div_max is not None or workspace_id is not None

        encounter_tournament = aliased(models.Tournament)

        map_seat = Seat(name="map_seat")
        # The maps of a seat are counted once, not again for each player of its team.
        seat_maps = (
            map_seat.join(
                sa.select(
                    models.Team.id.label("team_id"),
                    map_seat.maps_won.label("maps_won"),
                    map_seat.maps_lost.label("maps_lost"),
                )
                .select_from(models.Team)
                .where(models.Team.id.in_(sa.select(scoped_players.c.team_id))),
                models.Team.id,
            )
            .join(encounter_tournament, encounter_tournament.id == models.Encounter.tournament_id)
            .where(
                encounter_tournament.is_finished.is_(True),
                *([models.Encounter.tournament_id == tournament_id] if tournament_id is not None else []),
            )
            .cte("compare_seat_maps")
            .prefix_with("MATERIALIZED")
        )
        team_map_sides = (
            sa.select(
                scoped_players.c.user_id,
                scoped_players.c.tournament_id,
                seat_maps.c.maps_won,
                seat_maps.c.maps_lost,
            )
            .select_from(scoped_players)
            .join(seat_maps, seat_maps.c.team_id == scoped_players.c.team_id)
        )
        map_side_reads = [team_map_sides]
        if role is None and div_min is None and div_max is None:
            # A team-less seat (an individual Swiss lobby) has no roster row, so no role or division to filter by.
            loose = Seat(name="compare_loose_seat")
            map_side_reads.append(
                loose.teamless_sides(
                    models.WorkspaceMember.player_id,
                    models.Encounter.tournament_id,
                    loose.maps_won,
                    loose.maps_lost,
                )
                .join(encounter_tournament, encounter_tournament.id == models.Encounter.tournament_id)
                .where(
                    encounter_tournament.is_finished.is_(True),
                    encounter_tournament.discipline == self.discipline,
                    *([encounter_tournament.id == tournament_id] if tournament_id is not None else []),
                    community_history_scope(
                        encounter_tournament.workspace_id, encounter_tournament.id, workspace_id, tournament_id
                    ),
                    *([models.WorkspaceMember.player_id.in_(user_ids)] if user_ids is not None else []),
                )
            )
        map_sides = sa.union_all(*map_side_reads).cte("compare_map_sides")
        map_totals = (
            sa.select(
                map_sides.c.user_id,
                sa.func.coalesce(sa.func.sum(map_sides.c.maps_won), 0).label("maps_won"),
                sa.func.coalesce(sa.func.sum(map_sides.c.maps_lost), 0).label("maps_lost"),
            )
            .group_by(map_sides.c.user_id)
            .cte("compare_map_totals")
        )

        # The cohort, expressed once as something pushable into a subquery. Everything
        # downstream that would otherwise scan a whole table and only meet the cohort at
        # the final join takes this instead.
        # A baseline is the people who played a map: a bare account or roster row has nothing to average.
        cohort_scope: typing.Any = (
            user_ids
            if user_ids is not None
            else sa.select(map_totals.c.user_id).where(map_totals.c.maps_won + map_totals.c.maps_lost > 0)
        )
        candidates = (
            sa.select(models.User.id.label("id"), models.User.name.label("name"))
            .where(models.User.id.in_(cohort_scope))
            .cte("compare_candidates")
        )

        # Rostered, or seated without a team.
        entered = sa.union(
            sa.select(scoped_players.c.user_id, scoped_players.c.tournament_id),
            sa.select(map_sides.c.user_id, map_sides.c.tournament_id),
        ).subquery("compare_entered_tournaments")
        tournament_counts = (
            sa.select(entered.c.user_id, sa.func.count().label("tournaments_count"))
            .group_by(entered.c.user_id)
            .cte("compare_tournament_counts")
        )

        # Placements count a tournament once, by the member's final team: a league re-drafts teams every week.
        final_teams = (
            sa.select(
                scoped_players.c.user_id,
                scoped_players.c.tournament_id,
                scoped_players.c.team_id,
                models.ParticipantResult.placement,
            )
            .select_from(scoped_players)
            .join(models.WorkspaceMember, models.WorkspaceMember.player_id == scoped_players.c.user_id)
            .join(
                models.ParticipantResult,
                sa.and_(
                    models.ParticipantResult.tournament_id == scoped_players.c.tournament_id,
                    models.ParticipantResult.final_team_id == scoped_players.c.team_id,
                    models.ParticipantResult.workspace_member_id == models.WorkspaceMember.id,
                    models.ParticipantResult.placement.is_not(None),
                ),
            )
            .cte("compare_final_teams")
        )
        team_positions = (
            sa.select(
                final_teams.c.user_id,
                sa.func.min(final_teams.c.placement).label("overall_position"),
            )
            .group_by(final_teams.c.user_id, final_teams.c.tournament_id)
            .cte("compare_team_positions")
        )
        average_placements = (
            sa.select(
                team_positions.c.user_id,
                sa.func.avg(team_positions.c.overall_position).label("avg_placement"),
            )
            .group_by(team_positions.c.user_id)
            .cte("compare_average_placements")
        )
        phase_placements = (
            sa.select(
                final_teams.c.user_id,
                sa.func.avg(models.Standing.position)
                .filter(models.Standing.buchholz.is_(None))
                .label("avg_playoff_placement"),
                sa.func.avg(models.Standing.position)
                .filter(models.Standing.buchholz.isnot(None))
                .label("avg_group_placement"),
            )
            .select_from(final_teams)
            .join(
                models.Standing,
                sa.and_(
                    models.Standing.team_id == final_teams.c.team_id,
                    models.Standing.tournament_id == final_teams.c.tournament_id,
                ),
            )
            .group_by(final_teams.c.user_id)
            .cte("compare_phase_placements")
        )

        closeness_seat = Seat(name="closeness_seat")
        closeness_sides = (
            closeness_seat.join(
                sa.select(
                    scoped_players.c.user_id,
                    models.Encounter.closeness.label("closeness"),
                )
                .select_from(scoped_players)
                .join(models.Team, models.Team.id == scoped_players.c.team_id),
                models.Team.id,
                duel=False,
            )
            .where(
                models.Encounter.closeness.isnot(None),
                *([models.Encounter.tournament_id == tournament_id] if tournament_id is not None else []),
            )
            .subquery("compare_closeness_sides")
        )
        average_closeness = (
            sa.select(
                closeness_sides.c.user_id,
                sa.func.avg(closeness_sides.c.closeness).label("avg_closeness"),
            )
            .group_by(closeness_sides.c.user_id)
            .cte("compare_average_closeness")
        )

        # Scoped to the cohort here because the ``candidates`` join below cannot be
        # pushed through the subquery's GROUP BY: unscoped, it scans every evaluation
        # result and grant and runs the correlated revoke NOT EXISTS over all of them.
        # ``candidates.id`` is a primary key, so joining it and filtering by
        # membership in it are the same thing.
        effective_achievements = build_effective_achievement_rows_subquery(
            workspace_id=workspace_id,
            discipline=self.discipline,
            user_ids=cohort_scope,
            name="compare_effective_achievement_rows_v2",
        )
        achievement_match = self._matches.alias()
        achievement_encounter = aliased(models.Encounter)
        achievements_query = (
            sa.select(
                effective_achievements.c.user_id,
                sa.func.count(sa.distinct(effective_achievements.c.achievement_rule_id)).label("achievements_count"),
            )
            .select_from(effective_achievements)
            .join(candidates, candidates.c.id == effective_achievements.c.user_id)
        )
        if tournament_id is None:
            achievements_query = achievements_query.where(earned_in_sight(effective_achievements))
        if workspace_id is None:
            achievements_query = achievements_query.join(
                AchievementRule, AchievementRule.id == effective_achievements.c.achievement_rule_id
            ).where(community_scope(AchievementRule.workspace_id, None, tournament_id))
        if has_scope_filter:
            achievements_query = (
                achievements_query.outerjoin(
                    achievement_match,
                    achievement_match.c.id == effective_achievements.c.match_id,
                )
                .outerjoin(
                    achievement_encounter,
                    achievement_encounter.id == achievement_match.c.encounter_id,
                )
                .join(
                    scoped_players,
                    sa.and_(
                        scoped_players.c.user_id == effective_achievements.c.user_id,
                        sa.or_(
                            scoped_players.c.tournament_id == effective_achievements.c.tournament_id,
                            scoped_players.c.tournament_id == achievement_encounter.tournament_id,
                        ),
                    ),
                )
            )
        achievements = achievements_query.group_by(effective_achievements.c.user_id).cte("compare_achievement_counts")

        per_10_metrics = (
            (enums.LogStatsName.Eliminations, "eliminations_avg_10"),
            (enums.LogStatsName.FinalBlows, "final_blows_avg_10"),
            (enums.LogStatsName.HeroDamageDealt, "hero_damage_dealt_avg_10"),
            (enums.LogStatsName.HealingDealt, "healing_dealt_avg_10"),
        )
        # One pass over the lines: a player's total carries the MVP placement, a character played for more than 60 s the
        # per-10 metrics. MATERIALIZED, so that the two sorts below carry these columns and not whole ``values``.
        # Not joined to ``candidates``: the final outer joins keep only those anyway, and the planner takes the cohort for
        # a few dozen players and reads every line by index.
        lines = self._lines
        observed = functools.partial(stat_value, lines.c["values"], discipline=self.discipline)
        stat_lines = (
            sa.select(
                lines.c.player_id.label("user_id"),
                lines.c.match_id,
                lines.c.workspace_member_id,
                lines.c.entity_id,
                self._matches.c.duration_s,
                observed(enums.LogStatsName.ImpactRank).label("impact_rank"),
                *[observed(name).label(label) for name, label in per_10_metrics],
            )
            .select_from(lines)
            .join(self._matches, self._matches.c.id == lines.c.match_id)
            .where(
                # Mix stats live only inside the mix (mix encounters have no tournament).
                lines.c.tournament_id.is_not(None),
                sa.or_(lines.c.entity_id.is_(None), observed(enums.LogStatsName.HeroTimePlayed) > 60),
            )
        )
        if user_ids is not None:
            # The constant reaches the member scan inside ``player_lines``.
            stat_lines = stat_lines.where(lines.c.player_id.in_(user_ids))
        if workspace_id is None:
            # One workspace's lines are the roster filter's below.
            stat_lines = stat_lines.where(
                community_history_scope(lines.c.workspace_id, lines.c.tournament_id, None, tournament_id)
            )
        if has_roster_filter:
            stat_lines = stat_lines.where(
                sa.tuple_(lines.c.player_id, lines.c.tournament_team_id).in_(
                    sa.select(stat_scoped_players.c.user_id, stat_scoped_players.c.team_id)
                )
            )
        if tournament_id is not None:
            stat_lines = stat_lines.where(lines.c.tournament_id == tournament_id)
        stat_lines = stat_lines.cte("compare_stat_lines").prefix_with("MATERIALIZED")

        per_10_stats = (
            sa.select(stat_lines.c.user_id, *[_per_10(stat_lines, label).label(label) for _, label in per_10_metrics])
            .where(stat_lines.c.entity_id.is_not(None))
            .group_by(stat_lines.c.user_id)
            .cte("compare_match_stats")
        )
        # The same per-match average as services.user.queries.encounters.get_roster_avg_mvp_bulk: a match without an
        # impact rank does not count.
        mvp_stats = (
            sa.select(
                stat_lines.c.user_id,
                sa.func.avg(aggregate_order_by(stat_lines.c.impact_rank, stat_lines.c.match_id)).label("mvp_score_avg"),
            )
            .where(stat_lines.c.entity_id.is_(None))
            .group_by(stat_lines.c.user_id)
            .cte("compare_mvp_stats")
        )

        maps_won = sa.func.coalesce(map_totals.c.maps_won, 0)
        maps_total = maps_won + sa.func.coalesce(map_totals.c.maps_lost, 0)
        return (
            sa.select(
                candidates.c.id,
                candidates.c.name,
                sa.func.coalesce(tournament_counts.c.tournaments_count, 0).label("tournaments_count"),
                sa.func.coalesce(achievements.c.achievements_count, 0).label("achievements_count"),
                maps_won.label("maps_won"),
                maps_total.label("maps_total"),
                (maps_won / sa.func.nullif(maps_total, 0)).label("maps_winrate"),
                average_placements.c.avg_placement,
                phase_placements.c.avg_playoff_placement,
                phase_placements.c.avg_group_placement,
                average_closeness.c.avg_closeness,
                mvp_stats.c.mvp_score_avg,
                per_10_stats.c.eliminations_avg_10,
                per_10_stats.c.final_blows_avg_10,
                per_10_stats.c.hero_damage_dealt_avg_10,
                per_10_stats.c.healing_dealt_avg_10,
            )
            .select_from(candidates)
            .outerjoin(tournament_counts, tournament_counts.c.user_id == candidates.c.id)
            .outerjoin(achievements, achievements.c.user_id == candidates.c.id)
            .outerjoin(map_totals, map_totals.c.user_id == candidates.c.id)
            .outerjoin(average_placements, average_placements.c.user_id == candidates.c.id)
            .outerjoin(phase_placements, phase_placements.c.user_id == candidates.c.id)
            .outerjoin(average_closeness, average_closeness.c.user_id == candidates.c.id)
            .outerjoin(mvp_stats, mvp_stats.c.user_id == candidates.c.id)
            .outerjoin(per_10_stats, per_10_stats.c.user_id == candidates.c.id)
        )

    def _normalize_compare_value(self, value: typing.Any) -> float | int | None:
        if value is None:
            return None
        if isinstance(value, int):
            return value
        try:
            return float(value)
        except TypeError, ValueError:
            return None

    async def get_compare_population(
        self,
        session: AsyncSession,
        *,
        user_ids: list[int] | None = None,
        role: RoleRef | None = None,
        div_min: int | None = None,
        div_max: int | None = None,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> list[dict[str, typing.Any]]:
        if user_ids is not None and not user_ids:
            return []

        query = self._compare_metrics_query_v2(
            user_ids=user_ids,
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
        )

        result = await session.execute(query)
        payload: list[dict[str, typing.Any]] = []

        for row in result.mappings().all():
            item: dict[str, typing.Any] = {
                "id": row["id"],
                "name": row["name"],
            }
            for key, _label, _higher_is_better in COMPARE_METRIC_DEFINITIONS:
                item[key] = self._normalize_compare_value(row.get(key))
            payload.append(item)

        return payload

    async def get_head_to_head(
        self,
        session: AsyncSession,
        *,
        user_id: int,
        rival_id: int,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
    ) -> tuple[int, int, int]:
        """``(wins, losses, draws)`` of the decided encounters the two played from different seats: the better place wins,
        so a lobby of more than two seats scores the pair too."""
        seat = aliased(models.EncounterTeam, name="h2h_seat")
        rival = aliased(models.EncounterTeam, name="h2h_rival")
        query = (
            sa.select(
                sa.func.count().filter(seat.placement < rival.placement),
                sa.func.count().filter(seat.placement > rival.placement),
                sa.func.count().filter(seat.placement == rival.placement),
            )
            .select_from(seat)
            .join(rival, sa.and_(rival.encounter_id == seat.encounter_id, rival.id != seat.id))
            .join(models.Encounter, models.Encounter.id == seat.encounter_id)
            .join(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .where(
                seat.id.in_(user_live_seat_ids(user_id)),
                rival.id.in_(user_live_seat_ids(rival_id)),
                models.Tournament.discipline == self.discipline,
                models.Tournament.is_hidden.is_(False),
                *([models.Tournament.id == tournament_id] if tournament_id is not None else []),
                community_scope(models.Tournament.workspace_id, workspace_id, tournament_id),
            )
        )
        wins, losses, draws = (await session.execute(query)).one()
        return wins, losses, draws

    async def compare_population_exists(
        self,
        session: AsyncSession,
        *,
        role: RoleRef | None = None,
        div_min: int | None = None,
        div_max: int | None = None,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> bool:
        """Does the baseline cohort contain anybody?

        ``_compare_user_scope_exists`` without materializing the cohort: its caller
        only needs this to tell "empty cohort" from "empty result" apart — the two are
        different 404s.
        """
        query = sa.select(sa.literal(1)).select_from(models.User)
        if (
            role is not None
            or div_min is not None
            or div_max is not None
            or tournament_id is not None
            or workspace_id is not None
        ):
            query = query.where(
                _compare_user_scope_exists(
                    models.User.id,
                    discipline=self.discipline,
                    role=role,
                    div_min=div_min,
                    div_max=div_max,
                    tournament_id=tournament_id,
                    workspace_id=workspace_id,
                    grid=grid,
                )
            )
        return await session.scalar(query.limit(1)) is not None

    def compare_hero_candidates_select(
        self,
        *,
        user_ids: list[int] | None,
        role: RoleRef | None,
        div_min: int | None,
        div_max: int | None,
        tournament_id: int | None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> sa.Select:
        """The users a hero-compare baseline covers, as a selectable.

        Public (not ``_``-prefixed) so a test can execute the real predicate instead
        of a re-implementation.

        ``user_ids=None`` = the whole cohort, filtered exactly the way
        ``compare_population_exists`` tests it. An explicit list is passed through
        unchanged for callers that really do hold a few ids.
        """
        query = sa.select(models.User.id.label("user_id"))
        if user_ids is not None:
            return query.where(models.User.id.in_(user_ids))
        if role is None and div_min is None and div_max is None and tournament_id is None and workspace_id is None:
            return query
        finished = self._compare_scoped_players_cte(
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
        )
        return query.where(models.User.id.in_(sa.select(finished.c.user_id)))

    def _users_hero_compare_query_v2(
        self,
        *,
        user_ids: list[int] | None,
        hero_id: int | None,
        map_id: int | None,
        stats: list[enums.LogStatsName],
        role: RoleRef | None,
        div_min: int | None,
        div_max: int | None,
        tournament_id: int | None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> sa.Select:
        """One row per candidate: the playtime, then one average (``_average``) for each of ``stats``, in that order.

        ``user_ids=None`` means "the whole baseline population", resolved HERE as a
        subquery; the list form is for callers that genuinely hold a few ids. The
        population must not travel through Python as an ``IN`` list: the planner
        cannot estimate selectivity through a list that long, and a statement whose
        text changes whenever the population size does never reuses a prepared plan.

        Only finished tournaments establish eligibility for the baseline.
        Stat rows themselves may also come from unfinished tournaments.
        """

        candidates = self.compare_hero_candidates_select(
            user_ids=user_ids,
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
        ).cte("compare_hero_candidates")
        scoped_players = self._compare_scoped_players_cte(
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
            name="compare_hero_scoped_players",
            require_finished=False,
            user_ids=user_ids,
        )

        # Same reasoning as ``_compare_metrics_query_v2``: the workspace narrows which
        # roster rows — and therefore which stat rows — belong to the baseline.
        has_roster_filter = role is not None or div_min is not None or div_max is not None or workspace_id is not None
        lines = self._lines
        observed = functools.partial(stat_value, lines.c["values"], discipline=self.discipline)
        playtime = observed(enums.LogStatsName.HeroTimePlayed)
        # A character's every line adds playtime; its stats count only where it was played for more than 60 s.
        played = (
            sa.select(
                lines.c.player_id,
                lines.c.match_id,
                lines.c.workspace_member_id,
                lines.c.entity_id,
                self._matches.c.duration_s,
                playtime.label("playtime"),
                *[sa.case((playtime > 60, observed(stat))).label(stat.value) for stat in stats],
            )
            .select_from(lines)
            .join(self._matches, self._matches.c.id == lines.c.match_id)
            .join(candidates, candidates.c.user_id == lines.c.player_id)
            .where(
                lines.c.entity_id.isnot(None),
                playtime.is_not(None),
                lines.c.tournament_id.is_not(None),
            )
        )
        if user_ids is not None:
            # Explicit ids also go straight onto the lines, not only through the ``candidates`` join: the constant
            # reaches the member scan inside ``player_lines``, so a one-player compare reads that player's lines
            # instead of joining every player's and only then meeting ``candidates``.
            played = played.where(lines.c.player_id.in_(user_ids))
        if workspace_id is None:
            # One workspace's lines are the roster filter's below.
            played = played.where(
                community_history_scope(lines.c.workspace_id, lines.c.tournament_id, None, tournament_id)
            )
        if tournament_id is not None:
            played = played.where(lines.c.tournament_id == tournament_id)
        if hero_id is not None:
            played = played.where(lines.c.entity_id == hero_id)
        if map_id is not None:
            played = played.where(self._matches.c.map_entity_id == map_id)
        if has_roster_filter:
            played = played.join(
                scoped_players,
                sa.and_(
                    scoped_players.c.user_id == lines.c.player_id,
                    scoped_players.c.team_id == lines.c.tournament_team_id,
                ),
            )
        played = played.cte("compare_hero_lines")

        # One column per stat, not one row: every aggregate shares one sort of the lines, where a row per stat would
        # sort the population x all stats.
        averages = (
            sa.select(
                played.c.player_id,
                sa.func.sum(
                    aggregate_order_by(
                        played.c.playtime, played.c.match_id, played.c.workspace_member_id, played.c.entity_id
                    )
                ).label("playtime_seconds"),
                *[self._average(played, stat.value).label(stat.value) for stat in stats],
            )
            .group_by(played.c.player_id)
            .cte("compare_hero_stats")
        )
        return (
            sa.select(
                candidates.c.user_id,
                sa.func.coalesce(averages.c.playtime_seconds, 0.0).label("playtime_seconds"),
                *[averages.c[stat.value] for stat in stats],
            )
            .select_from(candidates)
            .outerjoin(averages, averages.c.player_id == candidates.c.user_id)
        )

    async def get_users_hero_compare_stats(
        self,
        session: AsyncSession,
        *,
        user_ids: list[int] | None,
        hero_id: int | None,
        map_id: int | None,
        stats: list[enums.LogStatsName],
        role: RoleRef | None = None,
        div_min: int | None = None,
        div_max: int | None = None,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> tuple[dict[int, float], dict[tuple[int, enums.LogStatsName], float]]:
        """``user_ids=None`` resolves the baseline population in SQL — see
        ``_users_hero_compare_query_v2``. An empty LIST still means "nobody"."""
        if user_ids is not None and not user_ids:
            return {}, {}

        stats = list(dict.fromkeys(stats))
        result = await session.execute(
            self._users_hero_compare_query_v2(
                user_ids=user_ids,
                hero_id=hero_id,
                map_id=map_id,
                stats=stats,
                role=role,
                div_min=div_min,
                div_max=div_max,
                tournament_id=tournament_id,
                workspace_id=workspace_id,
                grid=grid,
            )
        )

        playtime_payload: dict[int, float] = {}
        stats_payload: dict[tuple[int, enums.LogStatsName], float] = {}
        for user_id, playtime_seconds, *averages in result.all():
            playtime_payload[user_id] = playtime_seconds
            for stat, avg_10 in zip(stats, averages, strict=True):
                if avg_10 is not None:
                    stats_payload[user_id, stat] = avg_10

        return playtime_payload, stats_payload

    async def get_user_hero_compare_stats(
        self,
        session: AsyncSession,
        *,
        user_id: int,
        hero_id: int | None,
        map_id: int | None,
        stats: list[enums.LogStatsName],
        role: RoleRef | None = None,
        div_min: int | None = None,
        div_max: int | None = None,
        tournament_id: int | None = None,
        workspace_id: int | None = None,
        grid: DivisionGrid,
    ) -> tuple[float, dict[enums.LogStatsName, float]]:
        playtime_by_user, stats_by_user = await self.get_users_hero_compare_stats(
            session,
            user_ids=[user_id],
            hero_id=hero_id,
            map_id=map_id,
            stats=stats,
            role=role,
            div_min=div_min,
            div_max=div_max,
            tournament_id=tournament_id,
            workspace_id=workspace_id,
            grid=grid,
        )
        return (
            playtime_by_user.get(user_id, 0.0),
            {
                stat_name: value
                for (resolved_user_id, stat_name), value in stats_by_user.items()
                if resolved_user_id == user_id
            },
        )
