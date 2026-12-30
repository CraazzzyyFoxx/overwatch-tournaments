import typing
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by, distinct_on
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.core import enums, pagination
from shared.core.chrono import last_maps, played_at_order, tournament_chrono_key
from shared.repository.stats_queries import stat_value
from shared.services.tournament.visibility import community_scope, visible_tournaments_predicate
from src.domain.moments import Kill
from src.domain.season import FIRST_SEASON, SeasonResult
from src.services.discipline_queries import DisciplineQueries
from src.services.encounter_seats import Seat

__all__ = ("LOW_SAMPLE_TOURNAMENTS", "MAP_STAT_RECORDS", "StatisticsQueries", "TournamentRanks", "encounter_query")


class TournamentRanks(typing.TypedDict):
    """Every player's tournament ranks, keyed by player (``WorkspaceMember.player_id``).

    ``stats``: ``(stat, value, rank desc, rank asc, ranked rows per stat)`` per averaged stat the player has;
    ``mvp``: ``(average placement, rank, ranked players)``; ``winrate``: ``(win rate, rank, highest rank)``.
    A player without rows in one of them is absent from it.
    """

    stats: dict[int, list[tuple[enums.LogStatsName, Decimal, int, int, int]]]
    mvp: dict[int, tuple[Decimal, int, int]]
    winrate: dict[int, tuple[Decimal, int, int]]


_seat = Seat(name="statistics_seat")
# One row per player and two-seat encounter their team played; ``maps_won`` /
# ``maps_lost`` are the series score of the team's seat and of the others.
encounter_query = _seat.join(
    sa.select(
        models.Player.id,
        _seat.maps_won.label("maps_won"),
        _seat.maps_lost.label("maps_lost"),
    )
    .select_from(models.Player)
    .join(models.Team, models.Team.id == models.Player.team_id),
    models.Team.id,
).subquery("encounters")

#: A player with this many tournaments or fewer is below the win-rate board (a low sample).
LOW_SAMPLE_TOURNAMENTS = 3

#: The single-map player-total records, in response order: record code -> the game's stat.
MAP_STAT_RECORDS = {
    "hero_damage": enums.LogStatsName.HeroDamageDealt,
    "healing": enums.LogStatsName.HealingDealt,
    "eliminations": enums.LogStatsName.Eliminations,
    "damage_blocked": enums.LogStatsName.DamageBlocked,
    "solo_kills": enums.LogStatsName.SoloKills,
}

#: A team title: first overall outside a group stage (``StageItem`` outer-joined onto the standing); only
#: ``get_underdog_champion``, a team read, still uses it.
_TITLE = (
    models.Standing.overall_position == 1,
    sa.or_(models.Standing.stage_item_id.is_(None), models.StageItem.type != enums.StageItemType.GROUP),
)

#: The season a tournament belongs to: the UTC year of its end, or of its start without one.
_SEASON_YEAR = sa.cast(
    sa.extract(
        "year", sa.func.timezone("UTC", sa.func.coalesce(models.Tournament.end_date, models.Tournament.start_date))
    ),
    sa.Integer,
)

# The seats of a completed two-seat series that one of them won outright (a shared first place has no loser).
_winner = aliased(models.EncounterTeam, name="series_winner")
_loser = aliased(models.EncounterTeam, name="series_loser")


class StatisticsQueries(DisciplineQueries):
    """Analytical statistics reads (leaderboards, per-tournament ranks, top-N pages)."""

    # ---- shared query builders -------------------------------------------------

    def _public_tournaments(
        self, workspace_id: int | None, *, almanac: bool = True
    ) -> tuple[sa.ColumnElement[bool], ...]:
        """What a public board counts: this game, this workspace (``None``: all), and the ``/statistics`` set -- every
        tournament an anonymous viewer may see (the overall figures' and ``/encounters``' set).
        ``almanac=False`` is the champion/win-rate boards' (home, hall of fame): the same set, plus a hidden
        workspace's tournaments when the board is that workspace's own. The caller gates it."""
        game = self.discipline_filter(models.Tournament.discipline)
        if not almanac:
            scope = community_scope(models.Tournament.workspace_id, workspace_id)
            return models.Tournament.is_hidden.is_(False), scope, *game
        return (
            visible_tournaments_predicate(None),
            *game,
            *([models.Tournament.workspace_id == workspace_id] if workspace_id is not None else []),
        )

    def _scored_participations(self, *columns: typing.Any, workspace_id: int | None, almanac: bool = True) -> sa.Select:
        """``columns`` over one row per non-substitute roster entry and two-seat encounter its team played
        (``encounter_query``) in a public tournament: the win-rate board's participation rule."""
        return (
            sa.select(*columns)
            .select_from(models.Player)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .join(encounter_query, encounter_query.c.id == models.Player.id)
            .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
            .where(models.Player.is_substitution.is_(False), *self._public_tournaments(workspace_id, almanac=almanac))
        )

    def _final_placements(self, *columns: typing.Any, workspace_id: int | None, almanac: bool = True) -> sa.Select:
        """``columns`` over one row per member's final placement in a public tournament, as a non-substitute of the
        final team."""
        result = models.ParticipantResult
        return (
            sa.select(*columns)
            .select_from(models.Player)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .join(
                result,
                sa.and_(
                    result.tournament_id == models.Player.tournament_id,
                    result.workspace_member_id == models.Player.workspace_member_id,
                    result.final_team_id == models.Player.team_id,
                ),
            )
            .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
            .where(
                models.Player.is_substitution.is_(False),
                *self._public_tournaments(workspace_id, almanac=almanac),
            )
        )

    def _championships(self, *columns: typing.Any, workspace_id: int | None, almanac: bool = True) -> sa.Select:
        """``columns`` over one row per tournament won (the member's final placement, 1st) in a public tournament."""
        return self._final_placements(*columns, workspace_id=workspace_id, almanac=almanac).where(
            models.ParticipantResult.placement == 1
        )

    def _season_results(self, *columns: typing.Any, workspace_id: int | None) -> sa.Select:
        """``columns`` over the placements the season counts: a finished tournament, a final team of two or more."""
        mate = aliased(models.Player, name="season_mate")
        return self._final_placements(*columns, workspace_id=workspace_id).where(
            models.Tournament.is_finished.is_(True),
            models.ParticipantResult.placement.is_not(None),
            sa.exists().where(
                mate.team_id == models.Player.team_id,
                mate.workspace_member_id != models.Player.workspace_member_id,
                mate.is_substitution.is_(False),
            ),
        )

    def _decided_series(self, *columns: typing.Any, workspace_id: int | None) -> sa.Select:
        """``columns`` over every completed two-seat series of a public tournament with an outright winner
        (``_winner``/``_loser``)."""
        return (
            sa.select(*columns)
            .select_from(models.Encounter)
            .join(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .join(_winner, sa.and_(_winner.encounter_id == models.Encounter.id, _winner.active, _winner.placement == 1))
            .join(_loser, sa.and_(_loser.encounter_id == models.Encounter.id, _loser.active, _loser.placement > 1))
            .where(
                models.Encounter.slot_count == 2,
                models.Encounter.status == enums.EncounterStatus.COMPLETED,
                *self._public_tournaments(workspace_id),
            )
        )

    def _rated_teams(self, workspace_id: int | None) -> sa.CTE:
        """Public tournaments' teams with a roster average SR (non-substitutes), ranked strongest first WITHIN their
        own tournament: communities rate on different scales, so SR never compares across tournaments. A roster
        with an unranked (``rank`` NULL) player has no meaningful average and is left out."""
        avg_sr = sa.func.avg(models.Player.rank)
        return (
            sa.select(
                models.Team.id.label("team_id"),
                models.Team.name,
                models.Team.tournament_id,
                avg_sr.label("avg_sr"),
                sa.func.rank().over(partition_by=models.Team.tournament_id, order_by=avg_sr.desc()).label("sr_rank"),
                sa.func.count().over(partition_by=models.Team.tournament_id).label("rated_teams"),
            )
            .select_from(models.Team)
            .join(
                models.Player,
                sa.and_(models.Player.team_id == models.Team.id, models.Player.is_substitution.is_(False)),
            )
            .join(models.Tournament, models.Tournament.id == models.Team.tournament_id)
            .where(*self._public_tournaments(workspace_id))
            .group_by(models.Team.id)
            # Every rank set and positive, as ONE boolean aggregate: the planner guesses 50% of groups pass it but
            # 0.2% pass ``count(rank) = count(*) AND min(rank) > 0``, and at ~20 estimated rows (thousands real) the
            # biggest-upset self-join of this CTE costed a quadratic nested loop as cheap as a hash join (timeout).
            .having(sa.func.bool_and(sa.func.coalesce(models.Player.rank, 0) > 0))
            .cte("rated_teams")
        )

    async def _page_with_window_total(
        self,
        session: AsyncSession,
        query: sa.Select,
        params: pagination.PaginationSortParams,
    ) -> tuple[typing.Sequence[tuple[typing.Any, typing.Any]], int]:
        """Fetch one page AND its grand total in a single round trip.

        ``count(*) OVER ()`` is evaluated after GROUP BY/HAVING but before
        LIMIT/OFFSET, so every returned row carries the full group count and no
        separate ``SELECT count(*) FROM (<page query>)`` round trip is needed.
        ``only_count`` requests are the one exception: they paginate to
        ``LIMIT 0``, which would starve the window of rows, so they ask for the
        count alone (still one round trip).
        """
        if params.only_count:
            total = await session.scalar(sa.select(sa.func.count()).select_from(query.order_by(None).subquery()))
            return [], total or 0
        paged = params.apply_pagination_sort(query.add_columns(sa.func.count().over().label("total")))
        rows = (await session.execute(paged)).all()
        return [(row[0], row[1]) for row in rows], (rows[0][2] if rows else 0)

    def _tournament_match_ids_cte(self, tournament_id: int, *, cte_name: str) -> sa.CTE:
        """Materialize the tournament's native match ids to drive bounded line probes."""
        return (
            sa.select(self._matches.c.id.label("match_id"), self._matches.c.played_at)
            .select_from(self._matches)
            .join(models.Encounter, models.Encounter.id == self._matches.c.encounter_id)
            .where(models.Encounter.tournament_id == tournament_id)
            .cte(cte_name)
            .prefix_with("MATERIALIZED")
        )

    def _mvp_placement_stats_cte(self, tournament_id: int, *, cte_prefix: str) -> sa.CTE:
        """Per-user average MVP placement, dense-ranked ascending (1 = best).

        The placement is the ``ImpactRank`` fact (competition rank, 1 = best); a player or match without one
        simply does not count, same per-match average as
        ``services.user.queries.encounters.get_roster_avg_mvp_bulk``.
        """
        tournament_matches = self._tournament_match_ids_cte(tournament_id, cte_name=f"{cte_prefix}matches")
        lines = self._lines
        placement = stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=self.discipline)
        average = sa.func.avg(aggregate_order_by(placement, lines.c.match_id))

        return (
            sa.select(
                lines.c.player_id.label("user_id"),
                average.cast(sa.Numeric(10, 2)).label("value"),
                sa.func.dense_rank().over(order_by=sa.asc(average)).label("rank"),
            )
            .select_from(lines)
            .join(tournament_matches, tournament_matches.c.match_id == lines.c.match_id)
            .where(lines.c.entity_id.is_(None), placement.is_not(None))
            .group_by(lines.c.player_id)
        ).cte(f"{cte_prefix}stats")

    def _ranked_leaderboard_query(self, stats_query: sa.CTE, limit: int) -> sa.Select:
        """``(user_id, name, value, rank)`` rows ordered by rank, for any ranked stats CTE."""
        return (
            sa.select(
                stats_query.c.user_id,
                models.User.name.label("name"),
                stats_query.c.value,
                stats_query.c.rank,
            )
            .join(models.User, models.User.id == stats_query.c.user_id)
            .order_by(stats_query.c.rank.asc(), models.User.name.asc())
            .limit(limit)
        )

    # ---- top-N leaderboards ---------------------------------------------------

    async def get_top_champions(
        self,
        session: AsyncSession,
        params: pagination.PaginationSortParams,
        workspace_id: int | None = None,
    ) -> tuple[typing.Sequence[tuple[models.Player, int]], int]:
        """Paginated players with their championship counts, plus the total player count."""
        query = (
            self._championships(
                models.User, sa.func.count("*").label("value"), workspace_id=workspace_id, almanac=False
            )
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .group_by(models.User.id)
        )
        return await self._page_with_window_total(session, query, params)  # type: ignore[return-value]

    async def get_top_winrate_players(
        self,
        session: AsyncSession,
        params: pagination.PaginationSortParams,
        workspace_id: int | None = None,
    ) -> tuple[typing.Sequence[tuple[models.Player, float]], int]:
        """Paginated players with their win rates (more than ``LOW_SAMPLE_TOURNAMENTS``), plus the total count."""
        won, lost = sa.func.sum(encounter_query.c.maps_won), sa.func.sum(encounter_query.c.maps_lost)
        query = (
            self._scored_participations(
                models.User,
                (won / sa.func.nullif(won + lost, 0)).label("value"),
                workspace_id=workspace_id,
                almanac=False,
            )
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .group_by(models.User.id)
            .having(sa.func.count(models.Tournament.id.distinct()) > LOW_SAMPLE_TOURNAMENTS)
        )
        return await self._page_with_window_total(session, query, params)  # type: ignore[return-value]

    async def get_player_leaderboard(
        self,
        session: AsyncSession,
        *,
        sort: typing.Literal["titles", "tournaments", "maps_won", "winrate"],
        descending: bool,
        search: str,
        page: int,
        per_page: int,
        workspace_id: int | None = None,
    ) -> tuple[typing.Sequence[sa.Row], int]:
        """One page of every player with a tournament under the win-rate participation rule, plus the total.

        ``rank`` is the competition rank by ``sort`` over the whole population (only the
        above-``LOW_SAMPLE_TOURNAMENTS`` players when sorting by win rate), computed before ``search`` filters
        the page, so a search never renumbers it. Ties: win rate desc (none last), then name.
        """
        won, lost = sa.func.sum(encounter_query.c.maps_won), sa.func.sum(encounter_query.c.maps_lost)
        results = (
            self._scored_participations(
                models.WorkspaceMember.player_id.label("user_id"),
                sa.func.count(models.Tournament.id.distinct()).label("tournaments"),
                won.label("maps_won"),
                lost.label("maps_lost"),
                workspace_id=workspace_id,
            )
            .group_by(models.WorkspaceMember.player_id)
            .cte("player_results")
        )
        titles = (
            self._championships(
                models.WorkspaceMember.player_id.label("user_id"),
                sa.func.count().label("titles"),
                workspace_id=workspace_id,
            )
            .group_by(models.WorkspaceMember.player_id)
            .cte("player_titles")
        )
        title_count = sa.func.coalesce(titles.c.titles, 0)
        winrate = results.c.maps_won / sa.func.nullif(results.c.maps_won + results.c.maps_lost, 0)
        metric = {
            "titles": title_count,
            "tournaments": results.c.tournaments,
            "maps_won": results.c.maps_won,
            "winrate": winrate,
        }[sort]
        ranked = (
            sa.select(
                sa.func.rank()
                .over(order_by=sa.nulls_last(metric.desc() if descending else metric.asc()))
                .label("rank"),
                models.User.id,
                models.User.name,
                title_count.label("titles"),
                results.c.tournaments,
                results.c.maps_won,
                results.c.maps_lost,
                winrate.label("winrate"),
                (results.c.tournaments <= LOW_SAMPLE_TOURNAMENTS).label("low_sample"),
            )
            .select_from(results)
            .join(models.User, models.User.id == results.c.user_id)
            .outerjoin(titles, titles.c.user_id == results.c.user_id)
            .where(*([results.c.tournaments > LOW_SAMPLE_TOURNAMENTS] if sort == "winrate" else []))
            .subquery("ranked_players")
        )
        query = (
            sa.select(*ranked.c, sa.func.count().over().label("total"))
            .where(*([ranked.c.name.icontains(search, autoescape=True)] if search else []))
            .order_by(ranked.c.rank, sa.nulls_last(ranked.c.winrate.desc()), ranked.c.name, ranked.c.id)
            .offset((page - 1) * per_page)
            .limit(per_page)
        )
        rows = (await session.execute(query)).all()
        return rows, (rows[0].total if rows else 0)

    # ---- season ---------------------------------------------------------------

    async def get_season_years(self, session: AsyncSession, workspace_id: int | None = None) -> list[int]:
        """The seasons with results, newest first."""
        query = (
            self._season_results(_SEASON_YEAR.label("year"), workspace_id=workspace_id)
            .where(_SEASON_YEAR >= FIRST_SEASON)
            .distinct()
            .order_by(sa.desc("year"))
        )
        return list(await session.scalars(query))

    async def get_season_results(
        self, session: AsyncSession, year: int, workspace_id: int | None = None
    ) -> list[SeasonResult]:
        """Every player's counted-eligible places of the season."""
        # A tournament keeps the teams that registered and never showed up, so the field is the ones that played.
        # A place from a leaderboard is out of that leaderboard's rows, which ``field_size`` counts.
        played = (
            sa.select(models.Standing.tournament_id, sa.func.count(models.Standing.team_id.distinct()).label("teams"))
            .where(models.Standing.matches > 0)
            .group_by(models.Standing.tournament_id)
            .cte("season_fields")
            # The planner expects one placement and would count the standings again for every one of them.
            .prefix_with("MATERIALIZED")
        )
        query = (
            self._season_results(
                models.User.id,
                models.User.name,
                models.Tournament.id,
                models.Tournament.name,
                models.Tournament.slug,
                models.ParticipantResult.placement,
                sa.func.coalesce(played.c.teams, models.ParticipantResult.field_size),
                workspace_id=workspace_id,
            )
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .outerjoin(
                played,
                sa.and_(
                    played.c.tournament_id == models.Tournament.id,
                    models.ParticipantResult.source_node_id.is_(None),
                ),
            )
            .where(_SEASON_YEAR == year)
            # Merged accounts may leave a member two roster rows in one team.
            .distinct()
        )
        return [SeasonResult(*row) for row in await session.execute(query)]

    # ---- records --------------------------------------------------------------
    #
    # One row (or none) per record, every column under the label ``StatisticsService`` maps: ``value``,
    # ``{player,team,opponent,tournament}_{id,name}``, ``encounter_id``, ``match_id``, ``map_{id,name,slug,image_path}``,
    # ``score``/``opponent_score``, ``duration_s``, ``started_at``/``ended_at``, ``relative``, ``of_total``.

    async def get_win_streak(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The longest run of consecutive series a player's team won, across tournaments.

        Series order: the tournament chronology, then the series' play date (``chrono.played_at_order``); a draw or a
        loss ends the run. The span shows real series times, else the tournament's dates: imported history carries
        only its import time.
        """
        seat = Seat(name="streak_seat")
        e, t = models.Encounter, models.Tournament
        start, end, _ = tournament_chrono_key()
        maps = last_maps()
        series = (
            seat.join(
                sa.select(
                    models.WorkspaceMember.player_id.label("user_id"),
                    seat.won.label("won"),
                    start.label("chrono_start"),
                    end.label("chrono_end"),
                    t.id.label("tournament_id"),
                    played_at_order(maps.c.last_map).label("played_at"),
                    e.id.label("encounter_id"),
                    sa.func.coalesce(e.ended_at, e.started_at, e.scheduled_at, t.start_date).label("started_at"),
                    sa.func.coalesce(e.ended_at, e.started_at, e.scheduled_at, t.end_date, t.start_date).label(
                        "ended_at"
                    ),
                )
                .select_from(models.Player)
                .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
                .join(t, t.id == models.Player.tournament_id),
                models.Player.team_id,
            )
            .outerjoin(maps, maps.c.encounter_id == e.id)
            .where(
                models.Player.is_substitution.is_(False),
                e.status == enums.EncounterStatus.COMPLETED,
                *self._public_tournaments(workspace_id),
            )
            .subquery("streak_series")
        )
        # Gaps and islands: every non-win opens a new island, so an island's wins are one unbroken run.
        islands = sa.select(
            series.c.user_id,
            series.c.won,
            series.c.started_at,
            series.c.ended_at,
            sa.func.sum(sa.case((series.c.won, 0), else_=1))
            .over(
                partition_by=series.c.user_id,
                order_by=(
                    series.c.chrono_start,
                    series.c.chrono_end,
                    series.c.tournament_id,
                    series.c.played_at,
                    series.c.encounter_id,
                ),
            )
            .label("island"),
        ).subquery("streak_islands")
        streaks = (
            sa.select(
                islands.c.user_id,
                sa.func.count().label("value"),
                sa.func.min(islands.c.started_at).label("started_at"),
                sa.func.max(islands.c.ended_at).label("ended_at"),
            )
            .where(islands.c.won)
            .group_by(islands.c.user_id, islands.c.island)
            .subquery("streaks")
        )
        query = (
            sa.select(
                streaks.c.value,
                streaks.c.user_id.label("player_id"),
                models.User.name.label("player_name"),
                streaks.c.started_at,
                streaks.c.ended_at,
            )
            .join(models.User, models.User.id == streaks.c.user_id)
            .order_by(streaks.c.value.desc(), streaks.c.ended_at.desc(), models.User.name)
            .limit(1)
        )
        return (await session.execute(query)).first()

    async def get_biggest_upset(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The series won by the weaker roster (avg SR) with the largest gap relative to the loser's average."""
        rated = self._rated_teams(workspace_id)
        winner_sr, loser_sr = rated.alias("winner_sr"), rated.alias("loser_sr")
        gap = loser_sr.c.avg_sr - winner_sr.c.avg_sr
        relative = gap / loser_sr.c.avg_sr
        query = (
            self._decided_series(
                gap.label("value"),
                relative.label("relative"),
                _winner.team_id.label("team_id"),
                _winner.name.label("team_name"),
                _loser.team_id.label("opponent_id"),
                _loser.name.label("opponent_name"),
                _winner.score.label("score"),
                _loser.score.label("opponent_score"),
                models.Tournament.id.label("tournament_id"),
                models.Tournament.name.label("tournament_name"),
                models.Encounter.id.label("encounter_id"),
                workspace_id=workspace_id,
            )
            .join(winner_sr, winner_sr.c.team_id == _winner.team_id)
            .join(loser_sr, loser_sr.c.team_id == _loser.team_id)
            .where(gap > 0)
            .order_by(
                relative.desc(),
                gap.desc(),
                *(c.desc() for c in tournament_chrono_key()),
                models.Encounter.id.desc(),
            )
            .limit(1)
        )
        return (await session.execute(query)).first()

    async def get_underdog_champion(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The champion ranked lowest by roster avg SR among its own tournament's rated teams (``sr_rank`` over
        ``rated_teams``, at least two), most recent first on a tie."""
        rated = self._rated_teams(workspace_id)
        champions = (
            sa.select(models.Standing.team_id)
            .outerjoin(models.StageItem, models.StageItem.id == models.Standing.stage_item_id)
            .where(*_TITLE)
        )
        query = (
            sa.select(
                rated.c.sr_rank.label("value"),
                rated.c.rated_teams.label("of_total"),
                rated.c.team_id,
                rated.c.name.label("team_name"),
                models.Tournament.id.label("tournament_id"),
                models.Tournament.name.label("tournament_name"),
            )
            .join(models.Tournament, models.Tournament.id == rated.c.tournament_id)
            .where(rated.c.team_id.in_(champions), rated.c.rated_teams > 1)
            .order_by(
                (sa.cast(rated.c.sr_rank, sa.Float) / rated.c.rated_teams).desc(),
                *(c.desc() for c in tournament_chrono_key()),
            )
            .limit(1)
        )
        return (await session.execute(query)).first()

    async def get_closest_final(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The finished tournament's final with the highest ``closeness``; a smaller margin, then recency, breaks ties.

        A final is a completed encounter in the highest round of a bracket stage of the tournament's last
        bracket stage order (parallel divisions each have one).
        """
        be, stage = models.BracketEncounter, models.Stage
        stage_order = sa.func.coalesce(stage.order, 0)
        bracket = (
            sa.select(
                be.encounter_id,
                sa.and_(
                    stage_order == sa.func.max(stage_order).over(partition_by=be.tournament_id),
                    be.round == sa.func.max(be.round).over(partition_by=be.stage_id),
                ).label("is_final"),
            )
            .join(stage, stage.id == be.stage_id)
            .join(models.Encounter, models.Encounter.id == be.encounter_id)
            .where(
                models.Encounter.status == enums.EncounterStatus.COMPLETED,
                stage.stage_type.in_((enums.StageType.SINGLE_ELIMINATION, enums.StageType.DOUBLE_ELIMINATION)),
            )
            .subquery("bracket_rounds")
        )
        closeness = models.Encounter.closeness
        query = (
            self._decided_series(
                closeness.label("value"),
                _winner.team_id.label("team_id"),
                _winner.name.label("team_name"),
                _loser.team_id.label("opponent_id"),
                _loser.name.label("opponent_name"),
                _winner.score.label("score"),
                _loser.score.label("opponent_score"),
                models.Tournament.id.label("tournament_id"),
                models.Tournament.name.label("tournament_name"),
                models.Encounter.id.label("encounter_id"),
                workspace_id=workspace_id,
            )
            .join(bracket, sa.and_(bracket.c.encounter_id == models.Encounter.id, bracket.c.is_final))
            .where(closeness.is_not(None), models.Tournament.is_finished.is_(True))
            .order_by(
                closeness.desc(),
                sa.func.abs(_winner.score - _loser.score),
                *(c.desc() for c in tournament_chrono_key()),
                models.Encounter.id.desc(),
            )
            .limit(1)
        )
        return (await session.execute(query)).first()

    async def get_map_stat_records(self, session: AsyncSession, workspace_id: int | None = None) -> list[sa.Row]:
        """The highest single-map player total of each :data:`MAP_STAT_RECORDS` stat this game has; on a tie the newest
        map, on that map the lowest member id. An opponent seat per row: a lobby's map repeats its row once per other
        team (callers keep the first)."""
        facts = self._facts
        m, e, t, wm = models.StatsMatch, models.Encounter, models.Tournament, models.WorkspaceMember
        top = (
            sa.select(
                facts.c.stat_code,
                facts.c.value,
                facts.c.match_id,
                facts.c.workspace_member_id,
                facts.c.encounter_team_id,
            )
            .join(t, t.id == facts.c.tournament_id)
            .where(
                facts.c.stat_code.in_(list(MAP_STAT_RECORDS.values())),
                facts.c.entity_id.is_(None),
                *self._public_tournaments(workspace_id),
            )
            .ext(distinct_on(facts.c.stat_code))
            .order_by(facts.c.stat_code, facts.c.value.desc(), facts.c.match_id.desc(), facts.c.workspace_member_id)
            .subquery("map_stat_records")
        )
        own_seat = aliased(models.EncounterTeam, name="own_seat")
        other_side = aliased(models.StatsMatchTeam, name="other_side")
        other_seat = aliased(models.EncounterTeam, name="other_seat")
        query = (
            sa.select(
                top.c.stat_code,
                top.c.value,
                wm.player_id.label("player_id"),
                models.User.name.label("player_name"),
                own_seat.team_id.label("team_id"),
                own_seat.name.label("team_name"),
                other_seat.team_id.label("opponent_id"),
                other_seat.name.label("opponent_name"),
                t.id.label("tournament_id"),
                t.name.label("tournament_name"),
                m.encounter_id,
                top.c.match_id,
                m.duration_s,
                *self._map_columns(),
            )
            .select_from(top)
            .join(wm, wm.id == top.c.workspace_member_id)
            .join(models.User, models.User.id == wm.player_id)
            .join(own_seat, own_seat.id == top.c.encounter_team_id)
            .join(m, m.id == top.c.match_id)
            .join(e, e.id == m.encounter_id)
            .join(t, t.id == e.tournament_id)
            .join(models.CatalogEntity, models.CatalogEntity.id == m.map_entity_id)
            .outerjoin(
                other_side,
                sa.and_(other_side.match_id == top.c.match_id, other_side.encounter_team_id != top.c.encounter_team_id),
            )
            .outerjoin(other_seat, other_seat.id == other_side.encounter_team_id)
            .order_by(top.c.stat_code, other_side.source_position)
        )
        return list((await session.execute(query)).all())

    async def get_most_mvps(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The player with the most maps at ``impact_rank`` 1 (the map's MVP)."""
        lines = self._lines
        mvps = (
            sa.select(lines.c.player_id, sa.func.count().label("value"))
            .join(models.Tournament, models.Tournament.id == lines.c.tournament_id)
            .where(
                stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=self.discipline) == 1,
                lines.c.entity_id.is_(None),
                *self._public_tournaments(workspace_id),
            )
            .group_by(lines.c.player_id)
            .subquery("mvps")
        )
        query = (
            sa.select(mvps.c.value, mvps.c.player_id, models.User.name.label("player_name"))
            .join(models.User, models.User.id == mvps.c.player_id)
            .order_by(mvps.c.value.desc(), models.User.name)
            .limit(1)
        )
        return (await session.execute(query)).first()

    async def get_longest_map(self, session: AsyncSession, workspace_id: int | None = None) -> sa.Row | None:
        """The longest parsed map; its teams in observed (source) order."""
        matches = self._matches
        top = (
            sa.select(
                matches.c.id,
                matches.c.duration_s,
                matches.c.encounter_id,
                matches.c.tournament_id,
                matches.c.map_entity_id,
            )
            .join(models.Tournament, models.Tournament.id == matches.c.tournament_id)
            .where(matches.c.duration_s.is_not(None), *self._public_tournaments(workspace_id))
            .order_by(matches.c.duration_s.desc(), matches.c.id.desc())
            .limit(1)
            .subquery("longest_map")
        )
        sides = [aliased(models.StatsMatchTeam, name=f"side_{n}") for n in (1, 2)]
        seats = [aliased(models.EncounterTeam, name=f"seat_{n}") for n in (1, 2)]
        query = sa.select(
            top.c.duration_s.label("value"),
            top.c.duration_s,
            top.c.id.label("match_id"),
            top.c.encounter_id,
            top.c.tournament_id,
            models.Tournament.name.label("tournament_name"),
            seats[0].team_id.label("team_id"),
            seats[0].name.label("team_name"),
            seats[1].team_id.label("opponent_id"),
            seats[1].name.label("opponent_name"),
            *self._map_columns(),
        ).select_from(top)
        for position, (side, seat) in enumerate(zip(sides, seats, strict=True), 1):
            query = query.outerjoin(
                side, sa.and_(side.match_id == top.c.id, side.source_position == position)
            ).outerjoin(seat, seat.id == side.encounter_team_id)
        query = query.join(models.Tournament, models.Tournament.id == top.c.tournament_id).join(
            models.CatalogEntity, models.CatalogEntity.id == top.c.map_entity_id
        )
        return (await session.execute(query)).first()

    @staticmethod
    def _map_columns() -> tuple[sa.ColumnElement[typing.Any], ...]:
        entity = models.CatalogEntity
        return (
            entity.id.label("map_id"),
            entity.name.label("map_name"),
            entity.slug.label("map_slug"),
            entity.image_path.label("map_image_path"),
        )

    # ---- maps -----------------------------------------------------------------

    async def get_map_stats(self, session: AsyncSession, workspace_id: int | None = None) -> typing.Sequence[sa.Row]:
        """Per (map, mode) of this game: the map's catalog entity, the mode played, games and average parsed length.

        Games are those of completed series in public tournaments: a series' confirmed games with a map when it
        has any, else its parsed maps (imported history has logs but no game rows), so nothing counts twice.
        ``avg_duration_s`` averages every parsed map of those series. The mode is the game's/match's own column,
        never the map's catalog parent: one map can be played in several modes.
        """
        game, match = models.EncounterGame, models.StatsMatch
        official = sa.and_(game.state == enums.EncounterGameState.CONFIRMED, game.map_id.is_not(None))
        has_games = sa.exists().where(game.encounter_id == match.encounter_id, official)
        played = sa.union_all(
            sa.select(game.encounter_id, game.map_id.label("map_id"), game.mode_id.label("mode_id")).where(official),
            sa.select(match.encounter_id, match.map_entity_id, match.mode_entity_id).where(~has_games),
        ).subquery("played_maps")
        scope = (models.Encounter.status == enums.EncounterStatus.COMPLETED, *self._public_tournaments(workspace_id))
        games = (
            sa.select(played.c.map_id, played.c.mode_id, sa.func.count().label("games"))
            .join(models.Encounter, models.Encounter.id == played.c.encounter_id)
            .join(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .where(*scope)
            .group_by(played.c.map_id, played.c.mode_id)
            .subquery("map_games")
        )
        durations = (
            sa.select(
                match.map_entity_id.label("map_id"),
                match.mode_entity_id.label("mode_id"),
                sa.func.avg(match.duration_s).label("avg_duration_s"),
            )
            .join(models.Encounter, models.Encounter.id == match.encounter_id)
            .join(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .where(*scope)
            .group_by(match.map_entity_id, match.mode_entity_id)
            .subquery("map_durations")
        )
        mode = aliased(models.CatalogEntity, name="mode")
        query = (
            sa.select(
                *self._map_columns(),
                mode.id.label("mode_id"),
                mode.name.label("mode_name"),
                mode.slug.label("mode_slug"),
                mode.image_path.label("mode_image_path"),
                games.c.games,
                durations.c.avg_duration_s,
            )
            .select_from(games)
            .join(models.CatalogEntity, models.CatalogEntity.id == games.c.map_id)
            .outerjoin(mode, mode.id == games.c.mode_id)
            .outerjoin(
                durations,
                sa.and_(
                    durations.c.map_id == games.c.map_id,
                    durations.c.mode_id.is_not_distinct_from(games.c.mode_id),
                ),
            )
        )
        return (await session.execute(query)).all()

    # ---- per-tournament stats -------------------------------------------------

    async def get_tournament_kills(self, session: AsyncSession, tournament_id: int) -> list[Kill]:
        """The tournament's kills between known players of known teams, in time order within each round."""
        event, kind, actor = models.StatsEvent, models.EventType, models.WorkspaceMember
        matches = self._tournament_match_ids_cte(tournament_id, cte_name="tournament_kill_matches")
        query = (
            sa.select(
                event.match_id,
                event.segment,
                event.t,
                actor.player_id,
                event.actor_team_id,
                event.target_member_id,
                event.target_team_id,
                event.entity_id,
            )
            .select_from(matches)
            .join(event, event.match_id == matches.c.match_id)
            .join(kind, sa.and_(kind.id == event.type_id, kind.discipline == self.discipline))
            .join(actor, actor.id == event.actor_member_id)
            .where(
                kind.code == "kill",
                event.target_member_id.is_not(None),
                event.actor_team_id.is_not(None),
                event.target_team_id.is_not(None),
            )
            .order_by(event.match_id, event.segment, event.t, event.id)
        )
        return [Kill(*row) for row in await session.execute(query)]

    async def get_tournament_avg_match_stat_for_user_bulk(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        user_id: int,
        stats_names: list[enums.LogStatsName],
    ) -> typing.Sequence[tuple[enums.LogStatsName, int, float, int, int, int]]:
        """Per-stat averages for a user in a tournament as ``(stat name, user id, average,
        descending rank, ascending rank, ranked user count)`` rows, one per requested stat.
        """
        tournament_matches = self._tournament_match_ids_cte(tournament.id, cte_name="tournament_stat_matches")
        avg_value = sa.func.avg(
            aggregate_order_by(self._facts.c.value, self._facts.c.match_id, self._facts.c.workspace_member_id)
        )
        stats_query = (
            sa.select(
                self._facts.c.stat_code.label("name"),
                self._facts.c.player_id.label("user_id"),
                avg_value.cast(sa.Numeric(10, 2)).label("value"),
                sa.func.dense_rank()
                .over(
                    order_by=sa.desc(avg_value),
                    partition_by=self._facts.c.stat_code,
                )
                .label("rank"),
                sa.func.dense_rank()
                .over(
                    order_by=sa.asc(avg_value),
                    partition_by=self._facts.c.stat_code,
                )
                .label("rank_asc"),
            )
            .select_from(self._facts)
            .join(tournament_matches, tournament_matches.c.match_id == self._facts.c.match_id)
            .where(self._facts.c.stat_code.in_(stats_names), self._facts.c.entity_id.is_(None))
            .group_by(self._facts.c.player_id, self._facts.c.stat_code)
        ).cte("stats_query")

        query = sa.select(
            stats_query,
            sa.select(sa.func.count(stats_query.c.user_id) / len(stats_names)).scalar_subquery(),
        ).where(stats_query.c.user_id == user_id)

        result = await session.execute(query)
        return [(enums.LogStatsName(code), *values) for code, *values in result.all()]

    async def get_tournament_mvp_stat_for_user(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        user_id: int,
    ) -> sa.Row | None:
        """Average MVP placement + rank/total for ONE user in a tournament.

        Mirrors the ``(value, rank, total)`` shape
        ``get_tournament_avg_match_stat_for_user_bulk`` returns for the other
        ranked tournament stats, so ``get_tournament_with_stats`` can slot it
        into that same ``stats[LogStatsName.ImpactRank]`` entry.

        Ranked ascending (1 = best, dense-ranked so ties share a rank) among every
        player with an MVP placement in this tournament. Returns ``None`` when the
        user has no such matches.
        """
        stats_query = self._mvp_placement_stats_cte(tournament.id, cte_prefix="tournament_mvp_")

        query = sa.select(
            stats_query,
            sa.select(sa.func.count(stats_query.c.user_id)).scalar_subquery().label("total"),
        ).where(stats_query.c.user_id == user_id)

        result = await session.execute(query)
        return result.first()

    async def get_tournament_ranks(
        self,
        session: AsyncSession,
        tournament_id: int,
        stats_names: list[enums.LogStatsName],
    ) -> TournamentRanks:
        """Every player's ``stats_names`` averages, MVP placement and win rate in the tournament, with their ranks.

        A rank needs the whole tournament anyway, so one call serves every player's card
        (``UserService._tournament_ranks_cached``). The averages and the MVP placement are
        ``get_tournament_avg_match_stat_for_user_bulk`` and ``get_tournament_mvp_stat_for_user`` in one statement: the
        tournament's totals are read once from the tables, MATERIALIZED, and both rankings aggregate that.
        """
        line, d, m, wm = models.StatsMatchLine, models.StatDef, models.StatsMatch, models.WorkspaceMember
        value = line.values[d.slot]
        matches = self._tournament_match_ids_cte(tournament_id, cte_name="tournament_rank_matches")
        facts = (
            sa.select(
                wm.player_id.label("user_id"),
                line.match_id,
                line.workspace_member_id,
                d.code.label("stat_code"),
                value.label("value"),
            )
            .select_from(matches)
            .join(line, line.match_id == matches.c.match_id)
            .join(m, m.id == line.match_id)
            .join(d, d.discipline == m.discipline)
            .join(wm, sa.and_(wm.id == line.workspace_member_id, wm.workspace_id == m.workspace_id))
            .where(
                d.code.in_([*stats_names, enums.LogStatsName.ImpactRank]),
                line.entity_id.is_(None),
                value.is_not(None),
            )
            .cte("tournament_rank_facts")
            .prefix_with("MATERIALIZED")
        )
        avg_value = sa.func.avg(aggregate_order_by(facts.c.value, facts.c.match_id, facts.c.workspace_member_id))
        stats = (
            sa.select(
                facts.c.stat_code.label("name"),
                facts.c.user_id,
                avg_value.cast(sa.Numeric(10, 2)).label("value"),
                sa.func.dense_rank().over(order_by=sa.desc(avg_value), partition_by=facts.c.stat_code).label("rank"),
                sa.func.dense_rank().over(order_by=sa.asc(avg_value), partition_by=facts.c.stat_code).label("rank_asc"),
            )
            .where(facts.c.stat_code.in_(stats_names))
            .group_by(facts.c.user_id, facts.c.stat_code)
        ).cte("tournament_rank_stats")
        average = sa.func.avg(aggregate_order_by(facts.c.value, facts.c.match_id))
        mvp = (
            sa.select(
                facts.c.user_id,
                average.cast(sa.Numeric(10, 2)).label("value"),
                sa.func.dense_rank().over(order_by=sa.asc(average)).label("rank"),
            )
            .where(facts.c.stat_code == enums.LogStatsName.ImpactRank)
            .group_by(facts.c.user_id)
        ).cte("tournament_rank_mvp")
        query = sa.union_all(
            sa.select(
                stats.c.name,
                stats.c.user_id,
                stats.c.value,
                stats.c.rank,
                stats.c.rank_asc,
                sa.select(sa.func.count(stats.c.user_id) / len(stats_names)).scalar_subquery().label("total"),
            ),
            # The MVP rows: no stat name, the ascending rank in both rank columns.
            sa.select(
                sa.literal(None, sa.String).label("name"),
                mvp.c.user_id,
                mvp.c.value,
                mvp.c.rank,
                mvp.c.rank,
                sa.select(sa.func.count(mvp.c.user_id)).scalar_subquery(),
            ),
        )
        ranks: TournamentRanks = {
            "stats": {},
            "mvp": {},
            "winrate": await self.get_tournament_winrates(session, tournament_id),
        }
        for name, user_id, value, rank, rank_asc, total in (await session.execute(query)).all():
            if name is None:
                ranks["mvp"][user_id] = (value, rank, total)
            else:
                ranks["stats"].setdefault(user_id, []).append((enums.LogStatsName(name), value, rank, rank_asc, total))
        return ranks

    async def get_tournament_mvp_stat_leaderboard(
        self,
        session: AsyncSession,
        tournament_id: int,
        *,
        limit: int = 500,
    ) -> typing.Sequence[tuple[int, str, float, int]]:
        """Full ranked MVP-placement list of every player in a tournament.

        ``get_tournament_stat_leaderboard``'s counterpart for the MVP placement
        stat — see ``_mvp_placement_stats_cte`` for why it needs its own query
        instead of that function's single-stat-code shape.
        Returns rows shaped ``(user_id, name, value, rank)`` ordered by rank, same
        contract as ``get_tournament_stat_leaderboard``.
        """
        stats_query = self._mvp_placement_stats_cte(tournament_id, cte_prefix="tournament_mvp_leaderboard_")

        result = await session.execute(self._ranked_leaderboard_query(stats_query, limit))
        return result.all()  # type: ignore

    async def get_tournament_player_context(
        self, session: AsyncSession, tournament_id: int
    ) -> typing.Sequence[sa.Row[tuple[int, int, int | None, str | None, int | None, int | None]]]:
        """``(user_id, placed_maps, team_id, team_name, placement, rank)`` of everyone in the tournament's match lines.

        ``placed_maps``: the maps their MVP placement averages over. The team is the one they played most of those for
        (of equals, the one of the latest played), never the one a stand-in is rostered on elsewhere; a map without a
        tournament team (an individual Swiss lobby) counts only for someone who has none. ``placement``: that team's
        final place (tournament-service's ``resolve_team_placement``), once the tournament is finished. ``rank``: their
        roster row's on that team, unranked or not; without such a row, that of another team; only someone on no roster
        has the one they started the individual Swiss with.
        """
        matches = self._tournament_match_ids_cte(tournament_id, cte_name="player_context_matches")
        lines, standing, roster, swiss = self._lines, models.Standing, models.Player, models.PlayerStanding
        impact = stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=self.discipline)
        sides = (
            sa.select(
                lines.c.player_id,
                lines.c.workspace_member_id,
                lines.c.tournament_team_id,
                sa.func.count(impact).label("placed"),
                sa.func.count().label("maps"),
                sa.func.max(matches.c.played_at).filter(impact.is_not(None)).label("last_placed_at"),
                sa.func.array_agg(
                    aggregate_order_by(
                        lines.c.match_id, matches.c.played_at.desc().nulls_last(), lines.c.match_id.desc()
                    ),
                    type_=ARRAY(sa.BigInteger()),
                )
                .filter(impact.is_not(None))
                .label("placed_match_ids"),
                sa.func.max(lines.c.match_id).label("last_match_id"),
            )
            .select_from(lines)
            .join(matches, matches.c.match_id == lines.c.match_id)
            .where(lines.c.entity_id.is_(None))
            .group_by(lines.c.player_id, lines.c.workspace_member_id, lines.c.tournament_team_id)
            .cte("player_context_sides")
        )
        main = (
            sa.select(
                sides.c.player_id,
                sides.c.workspace_member_id,
                sides.c.tournament_team_id,
                sa.func.sum(sides.c.placed).over(partition_by=sides.c.player_id).cast(sa.Integer).label("placed_maps"),
            )
            .ext(distinct_on(sides.c.player_id))
            .order_by(
                sides.c.player_id,
                sides.c.tournament_team_id.is_(None),
                sides.c.placed.desc(),
                sides.c.last_placed_at.desc().nulls_last(),
                sides.c.placed_match_ids[1].desc().nulls_last(),
                # Only someone without a single placed map gets this far.
                sides.c.maps.desc(),
                sides.c.last_match_id.desc(),
            )
            .cte("player_context_main")
        )
        placement = (
            sa.select(sa.func.min(standing.overall_position))
            .join(models.Tournament, models.Tournament.id == standing.tournament_id)
            .where(
                standing.team_id == main.c.tournament_team_id,
                standing.overall_position > 0,
                models.Tournament.is_finished.is_(True),
            )
            .scalar_subquery()
        )
        rostered = (
            roster.tournament_id == tournament_id,
            roster.workspace_member_id == main.c.workspace_member_id,
        )
        roster_rank = (
            sa.select(roster.rank)
            .where(*rostered)
            .order_by(
                (roster.team_id == main.c.tournament_team_id).desc().nulls_last(),
                roster.rank.is_(None),
                roster.id.desc(),
            )
            .limit(1)
            .scalar_subquery()
        )
        start_rank = (
            sa.select(swiss.start_rank)
            .join(models.Stage, models.Stage.id == swiss.stage_id)
            .where(
                swiss.tournament_id == tournament_id,
                swiss.workspace_member_id == main.c.workspace_member_id,
            )
            .order_by(models.Stage.order, swiss.stage_id)
            .limit(1)
            .scalar_subquery()
        )
        query = (
            sa.select(
                main.c.player_id.label("user_id"),
                main.c.placed_maps,
                models.Team.id.label("team_id"),
                models.Team.name.label("team_name"),
                placement.label("placement"),
                sa.case((sa.exists().where(*rostered), roster_rank), else_=start_rank).label("rank"),
            )
            .select_from(main)
            .outerjoin(models.Team, models.Team.id == main.c.tournament_team_id)
        )
        return (await session.execute(query)).all()

    async def get_tournament_stat_leaderboard(
        self,
        session: AsyncSession,
        tournament_id: int,
        stat_name: enums.LogStatsName,
        *,
        limit: int = 500,
    ) -> typing.Sequence[tuple[int, str, float, int]]:
        """Full ranked list of every player in a tournament for a single stat.

        Generalizes ``get_tournament_avg_match_stat_for_user_bulk``: the same
        per-user ``AVG(value)`` cast to ``Numeric(10, 2)`` + ``dense_rank()`` window
        over the tournament's player lines
        (character-agnostic totals via ``entity_id IS NULL``), but WITHOUT narrowing to a
        single ``user_id`` — so it returns EVERY player's row. Inverse
        "lower-is-better" stats (Deaths, etc. — see ``enums.is_ascending_stat``)
        rank ascending so the lowest average is rank 1; every other stat ranks
        descending. This mirrors the ``rank_asc``/``rank`` pick the tournament-stats
        flow makes, so a player's rank/value here matches their tournament-stats row.

        Returns rows shaped ``(user_id, name, value, rank)`` ordered by rank.
        ``limit`` is a defensive cap — lobbies are small (< ~200 players).
        """
        lines = self._lines
        value = stat_value(lines.c["values"], stat_name, discipline=self.discipline)
        avg_value = sa.func.avg(aggregate_order_by(value, lines.c.match_id, lines.c.workspace_member_id))
        order_by = sa.asc(avg_value) if enums.is_ascending_stat(stat_name) else sa.desc(avg_value)

        tournament_matches = self._tournament_match_ids_cte(tournament_id, cte_name="leaderboard_matches")
        stats_query = (
            sa.select(
                lines.c.player_id.label("user_id"),
                avg_value.cast(sa.Numeric(10, 2)).label("value"),
                sa.func.dense_rank().over(order_by=order_by).label("rank"),
            )
            .select_from(lines)
            .join(tournament_matches, tournament_matches.c.match_id == lines.c.match_id)
            .where(lines.c.entity_id.is_(None), value.is_not(None))
            .group_by(lines.c.player_id)
        ).cte("leaderboard_stats")

        result = await session.execute(self._ranked_leaderboard_query(stats_query, limit))
        return result.all()  # type: ignore

    async def get_tournament_winrates(
        self, session: AsyncSession, tournament_id: int
    ) -> dict[int, tuple[Decimal, int, int]]:
        """Every player's tournament win rate as ``{player: (win rate, rank, highest rank)}``; a player without
        encounters in the tournament is absent. Team-less seats (an individual Swiss lobby) count beside the team ones.
        """

        seat, loose = Seat(name="winrate_seat"), Seat(name="winrate_loose_seat")
        team_sides = seat.join(
            sa.select(
                models.WorkspaceMember.player_id.label("user_id"),
                seat.maps_won.label("maps_won"),
                seat.maps_lost.label("maps_lost"),
            )
            .select_from(models.Team)
            .join(models.Player, models.Player.team_id == models.Team.id)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id),
            models.Team.id,
        )
        teamless_sides = loose.teamless_sides(models.WorkspaceMember.player_id, loose.maps_won, loose.maps_lost)
        sides = sa.union_all(
            *(q.where(models.Encounter.tournament_id == tournament_id) for q in (team_sides, teamless_sides))
        ).subquery("tournament_winrate_sides")
        winrate = sa.func.coalesce(
            sa.func.sum(sides.c.maps_won)
            / sa.func.nullif(sa.func.sum(sides.c.maps_won) + sa.func.sum(sides.c.maps_lost), 0),
            0,
        ).label("winrate")

        stats_query = (
            sa.select(
                sides.c.user_id,
                winrate.cast(sa.Numeric(10, 2)).label("winrate"),
                sa.func.dense_rank().over(order_by=(sa.desc(winrate))).label("rank"),
            )
            .select_from(sides)
            .group_by(sides.c.user_id)
        ).subquery()

        query = sa.select(stats_query, sa.select(sa.func.max(stats_query.c.rank)).scalar_subquery())
        rows = (await session.execute(query)).all()
        return {user_id: (winrate, rank, highest) for user_id, winrate, rank, highest in rows}
