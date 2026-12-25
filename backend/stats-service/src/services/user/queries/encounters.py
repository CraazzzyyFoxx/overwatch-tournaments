"""Encounter / roster queries for the user Matches and Tournaments tabs.

Private to ``services/user/`` — the only consumer.
"""

from __future__ import annotations

import typing

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from shared import models
from shared.core import enums, pagination
from shared.core.chrono import last_maps, played_at_order
from shared.disciplines import discipline, identity_provider
from shared.models.catalog.role import leaf_code
from shared.repository.participant_result import is_member_tournament_row
from shared.repository.stats_queries import stat_value
from shared.repository.stats_reads import MatchReadContext, get_match_members, get_match_reads
from shared.schemas.catalog import CatalogEntityRead
from shared.schemas.identity import PersonDisplayRead
from shared.schemas.match import NativeFact
from shared.schemas.role import RoleRef
from shared.services.person_display import game_handle_of
from src.core.workspace import workspace_filter
from src.schemas.user import UserMatchViewer
from src.services.discipline_queries import DisciplineQueries
from src.services.encounter_seats import Seat, user_live_seat_ids
from src.services.user import _mappers

_LAST_MAPS = last_maps()
_PLAYED_AT = played_at_order(_LAST_MAPS.c.last_map)


def _team_encounter_match_identity(
    row: typing.Sequence[typing.Any],
) -> tuple[int | None, int, int | None]:
    team, encounter, match_id, *_ = row
    return team.id if team is not None else None, encounter.id, match_id


def _encounter_match_identity(
    row: typing.Sequence[typing.Any],
) -> tuple[int, int | None]:
    encounter, match_id, *_ = row
    return encounter.id, match_id


def _user_history_seats(user_id: int, matches: sa.Subquery) -> sa.CompoundSelect:
    """Current roster seats (team-less ones included) plus observed participations, including retired history."""
    observed = (
        sa.select(models.EncounterTeam.id)
        .select_from(models.StatsMatchPlayer)
        .join(matches, matches.c.id == models.StatsMatchPlayer.match_id)
        .join(
            models.EncounterTeam,
            sa.and_(
                models.EncounterTeam.id == models.StatsMatchPlayer.encounter_team_id,
                models.EncounterTeam.encounter_id == matches.c.encounter_id,
            ),
        )
        .join(
            models.WorkspaceMember,
            sa.and_(
                models.WorkspaceMember.id == models.StatsMatchPlayer.workspace_member_id,
                models.WorkspaceMember.workspace_id == matches.c.workspace_id,
            ),
        )
        # Mix stats live only inside the mix (mix participations have no tournament).
        .where(models.WorkspaceMember.player_id == user_id, models.EncounterTeam.tournament_id.is_not(None))
    )
    return user_live_seat_ids(user_id, observed)


class UserEncounterQueries(DisciplineQueries):
    """Encounter, opponent and roster aggregate reads for one user."""

    async def get_user_encounter_matches_unpaginated(
        self, session: AsyncSession, user_id: int, *, tournament_id: int | None = None
    ) -> typing.Sequence[
        tuple[
            models.Team | None,
            models.Encounter,
            MatchReadContext | None,
            _mappers.UserMatchStats | None,
        ]
    ]:
        """All (team, encounter, match) rows the user participated in, in play order (oldest first).

        Used to assemble the Tournaments-tab dossier's per-tournament encounter
        list (`services.user.service.get_tournament_encounters`). `tournament_id`,
        when given, scopes the rows to one tournament — the flow calls this
        lazily per selected dossier entry rather than pulling the user's entire
        encounter history up front. Loads:
          - Match.map — for `MatchReadWithUserStats.map`
          - Encounter.tournament; the live seats, their roster snapshots and the
            bracket position come from :meth:`get_encounter_contexts`

        Row shape: (team, encounter, match, stats). ``stats`` is the viewer's seat and totals plus every observed
        member's totals (:meth:`get_user_match_stats`), ``None`` for a row without a match.
        """
        seat = Seat()
        query = (
            sa.select(models.Team, models.Encounter, self._matches.c.id)
            .select_from(seat.team)
            .options(
                joinedload(models.Encounter.tournament),
            )
            .join(models.Encounter, models.Encounter.id == seat.team.encounter_id)
            .outerjoin(models.Team, models.Team.id == seat.team.team_id)
            .where(seat.team.id.in_(_user_history_seats(user_id, self._matches)))
            .where(models.Encounter.discipline == self.discipline)
        )
        query = (
            query.join(self._matches, models.Encounter.id == self._matches.c.encounter_id, isouter=True)
            .outerjoin(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .outerjoin(_LAST_MAPS, _LAST_MAPS.c.encounter_id == models.Encounter.id)
            .where(*([models.Encounter.tournament_id == tournament_id] if tournament_id is not None else []))
            .order_by(
                _PLAYED_AT.asc(),
                models.Encounter.id.asc(),
                self._matches.c.position.asc().nulls_last(),
                self._matches.c.id.asc(),
            )
        )

        result = await session.execute(query)
        rows = result.unique(_team_encounter_match_identity).all()
        match_ids = [row[2] for row in rows if row[2] is not None]
        reads = await get_match_reads(session, match_ids=match_ids)
        stats = await self.get_user_match_stats(session, user_id, list(reads.values()))
        return [
            (team, encounter, reads[match_id] if match_id is not None else None, stats.get(match_id))
            for team, encounter, match_id in rows
        ]

    async def get_user_encounters_paginated(
        self,
        session: AsyncSession,
        user_id: int,
        params: pagination.PaginationSortParams,
        workspace_id: int | None = None,
        *,
        entities: frozenset[str] = _mappers.ENCOUNTER_ENTITIES,
        result: str | None = None,
        stage: str | None = None,
        mvp1: bool = False,
        has_logs: bool | None = None,
        opponent: str | None = None,
    ) -> tuple[typing.Sequence[tuple[models.Encounter, MatchReadContext | None, _mappers.UserMatchStats | None]], int]:
        """Paginated user encounters with the viewer's per-match totals and the members' ranked ones.

        Loads `Encounter.tournament` and the matches only when ``entities`` (``_mappers.encounter_entities``) names
        them; the seats, rosters and bracket position come from :meth:`get_encounter_contexts`, so the mapper can
        populate the narrow EncounterReadWithUserStats shape without any further round-trips.

        Row shape: (encounter, match, stats); ``stats`` is :meth:`get_user_match_stats`'s entry, ``None`` for an
        encounter without a match (or read without them).
        """
        seat = Seat()
        history_seats = _user_history_seats(user_id, self._matches)
        total_query = (
            sa.select(sa.func.count(sa.distinct(models.Encounter.id)))
            .select_from(seat.team)
            .join(models.Encounter, models.Encounter.id == seat.team.encounter_id)
            .where(seat.team.id.in_(history_seats), *self.discipline_filter(models.Encounter.discipline))
        )
        # An unplayed series is dated by its schedule: either way it follows the played ones, never pushes them out.
        unplayed = (models.Encounter.status != enums.EncounterStatus.COMPLETED).label("unplayed")
        encounters_query = (
            sa.select(models.Encounter, _PLAYED_AT.label("played_at"), unplayed)
            .select_from(seat.team)
            .join(models.Encounter, models.Encounter.id == seat.team.encounter_id)
            .outerjoin(models.Tournament, models.Tournament.id == models.Encounter.tournament_id)
            .outerjoin(_LAST_MAPS, _LAST_MAPS.c.encounter_id == models.Encounter.id)
            .where(seat.team.id.in_(history_seats), *self.discipline_filter(models.Encounter.discipline))
            .distinct()
        )

        if workspace_id is not None:
            total_query = total_query.join(
                models.Tournament, models.Encounter.tournament_id == models.Tournament.id
            ).where(*workspace_filter(workspace_id))
            encounters_query = encounters_query.where(*workspace_filter(workspace_id))
        if params.sort == "round" or stage in ("group", "playoffs", "finals"):
            # The bracket position lives on ``tournament.bracket_encounter``; an
            # encounter outside any bracket has no round or stage and sorts last.
            total_query = total_query.outerjoin(
                models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id
            )
            encounters_query = encounters_query.outerjoin(
                models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id
            )

        def apply_filters(q: sa.Select) -> sa.Select:
            """History may be retired; result filters still use the viewer's live roster seat."""
            if has_logs is not None:
                q = q.where(models.Encounter.has_logs.is_(has_logs))
            if result in ("win", "loss", "draw"):
                q = q.where(seat.team.id.in_(user_live_seat_ids(user_id)))

            if result == "win":
                q = q.where(seat.won)
            elif result == "loss":
                q = q.where(seat.lost)
            elif result == "draw":
                q = q.where(seat.drew)

            if stage in ("group", "playoffs", "finals"):
                stage_item = sa.orm.aliased(models.StageItem)
                stage_obj = sa.orm.aliased(models.Stage)
                q = q.outerjoin(stage_item, models.BracketEncounter.stage_item_id == stage_item.id).outerjoin(
                    stage_obj, models.BracketEncounter.stage_id == stage_obj.id
                )
                stage_name = sa.func.coalesce(stage_item.name, stage_obj.name)
                if stage == "finals":
                    q = q.where(stage_name.ilike("%final%"))
                elif stage == "playoffs":
                    q = q.where(sa.or_(stage_name.ilike("%playoff%"), stage_name.ilike("%bracket%")))
                else:
                    q = q.where(sa.or_(stage_name.ilike("%group%"), stage_name.op("~*")("^[a-h]$")))

            if mvp1:
                # MVP placement is the ImpactRank fact == 1 (best), the same placement the
                # dossier/leaderboard use (see get_roster_avg_mvp_bulk).
                lines = self._lines
                mvp_subq = (
                    sa.select(self._matches.c.encounter_id)
                    .join(lines, lines.c.match_id == self._matches.c.id)
                    .where(
                        lines.c.player_id == user_id,
                        lines.c.entity_id.is_(None),
                        stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=self.discipline) == 1,
                    )
                )
                q = q.where(models.Encounter.id.in_(mvp_subq))

            if opponent:
                others = sa.orm.aliased(models.EncounterTeam, name="opponent_seat")
                q = q.where(
                    sa.exists(
                        sa.select(1).where(
                            others.encounter_id == seat.team.encounter_id,
                            others.active.is_(True),
                            others.id != seat.team.id,
                            others.name.ilike(f"%{opponent}%"),
                        )
                    )
                )

            return q

        total_query = apply_filters(total_query)
        encounters_query = apply_filters(encounters_query)

        if params.sort in ("played_at", "round"):
            descending = params.order == pagination.SortOrder.DESC or params.order == "desc"
            # ``round`` lives on the bracket row; the page query reads it back off this
            # subquery, and an encounter outside any bracket sorts last.
            sort_column = _PLAYED_AT if params.sort == "played_at" else models.BracketEncounter.round
            encounters_query = encounters_query.order_by(
                *((unplayed.asc(),) if params.sort == "played_at" else ()),
                (sort_column.desc() if descending else sort_column.asc()).nulls_last(),
                models.Encounter.id.desc() if descending else models.Encounter.id.asc(),
            )
            if params.sort == "round":
                encounters_query = encounters_query.add_columns(models.BracketEncounter.round.label("round"))
            encounters_query = params.apply_pagination(encounters_query)
        else:
            encounters_query = params.apply_pagination_sort(encounters_query)
        encounters_query = encounters_query.subquery()

        with_matches = "matches" in entities
        query = (
            sa.select(models.Encounter, self._matches.c.id if with_matches else sa.null().label("match_id"))
            .select_from(encounters_query)
            .join(models.Encounter, encounters_query.c.id == models.Encounter.id)
        )
        if "tournament" in entities:
            query = query.options(joinedload(models.Encounter.tournament))
        if with_matches:
            query = query.join(self._matches, models.Encounter.id == self._matches.c.encounter_id, isouter=True)
        if params.sort in ("played_at", "round"):
            descending = params.order == pagination.SortOrder.DESC or params.order == "desc"
            sort_column = encounters_query.c[params.sort]
            query = query.order_by(
                *((encounters_query.c.unplayed.asc(),) if params.sort == "played_at" else ()),
                (sort_column.desc() if descending else sort_column.asc()).nulls_last(),
                encounters_query.c.id.desc() if descending else encounters_query.c.id.asc(),
                *((self._matches.c.position.asc().nulls_last(), self._matches.c.id.asc()) if with_matches else ()),
            )
        else:
            query = params.apply_sort(query)
        result = await session.execute(query)
        total_result = await session.execute(total_query)
        rows = result.unique(_encounter_match_identity).all()
        reads = await get_match_reads(session, match_ids=[row[1] for row in rows if row[1] is not None])
        # Each match's facts are its own game's: a cross-game page reads them per game, through that game's reader.
        reads_by_game: dict[str, list[MatchReadContext]] = {}
        for encounter, match_id in rows:
            if match_id is not None:
                reads_by_game.setdefault(encounter.discipline, []).append(reads[match_id])
        stats: dict[int, _mappers.UserMatchStats] = {}
        for game, game_reads in reads_by_game.items():
            stats |= await UserEncounterQueries.of(game).get_user_match_stats(session, user_id, game_reads)
        return (
            [
                (encounter, reads[match_id] if match_id is not None else None, stats.get(match_id))
                for encounter, match_id in rows
            ],
            total_result.scalar_one(),
        )

    async def get_user_match_stats(
        self, session: AsyncSession, user_id: int, reads: typing.Sequence[MatchReadContext]
    ) -> dict[int, _mappers.UserMatchStats]:
        """The viewer's seat and totals, and every observed member's ranked whole-match totals, for a batch of matches.

        Three reads for any number of matches: the observed members, the game's stat slots, and the lines (one query:
        the viewer's totals and the characters they played, and every member's totals when the game has
        ``member_total_stats``, empty for Overwatch whose badge is a stored viewer fact). A match the viewer was not
        observed in has totals but no ``viewer``.
        """
        ids = [read.match.id for read in reads]
        if not ids:
            return {}
        viewer_members = {
            row.match_id: row
            for row in await get_match_members(session, match_ids=ids)
            if row.player_id is not None and row.player_id == user_id
        }
        # Direct tables: player_lines' match_team / encounter-team joins are FK-implied, and ``reads`` already passed
        # the encounter owner check.
        line, d, m, wm = models.StatsMatchLine, models.StatDef, models.StatsMatch, models.WorkspaceMember
        entity = models.CatalogEntity
        slots = (
            await session.execute(sa.select(d.code, d.slot).where(d.discipline == self.discipline).order_by(d.code))
        ).all()
        ranked = discipline(self.discipline).member_total_stats
        totals: dict[int, list[NativeFact]] = {}
        facts: dict[tuple[int, int], dict[str, float]] = {}
        characters: dict[int, list[CatalogEntityRead]] = {}
        viewers = wm.player_id == user_id
        # The ``> 60`` playtime eligibility is the OW module's rule for "played this character".
        playtime = stat_value(line.values, enums.LogStatsName.HeroTimePlayed, discipline=self.discipline)
        for match_id, team_id, member_id, values, character in await session.execute(
            sa.select(line.match_id, line.encounter_team_id, line.workspace_member_id, line.values, entity)
            .select_from(line)
            .join(m, m.id == line.match_id)
            .join(wm, sa.and_(wm.id == line.workspace_member_id, wm.workspace_id == m.workspace_id))
            .outerjoin(
                entity,
                sa.and_(entity.id == line.entity_id, entity.kind == "character", entity.discipline == self.discipline),
            )
            .where(
                m.discipline == self.discipline,
                line.match_id.in_(ids),
                sa.or_(
                    sa.and_(line.entity_id.is_(None), *([] if ranked else [viewers])),
                    sa.and_(entity.id.is_not(None), viewers, playtime > 60),
                ),
            )
            .order_by(line.match_id, line.encounter_team_id, line.workspace_member_id, line.entity_id)
        ):
            if character is not None:
                characters.setdefault(match_id, []).append(CatalogEntityRead.from_entity(character, with_parent=False))
                continue
            observed = facts[match_id, member_id] = {
                code: values[slot - 1] for code, slot in slots if slot <= len(values) and values[slot - 1] is not None
            }
            totals.setdefault(match_id, []).extend(
                NativeFact(
                    encounter_team_id=team_id,
                    workspace_member_id=member_id,
                    entity_id=None,
                    segment=0,
                    stat_code=code,
                    value=value,
                )
                for code, value in observed.items()
                if code in ranked
            )
        output = {}
        for match_id in ids:
            member = viewer_members.get(match_id)
            viewer = (
                None
                if member is None
                else UserMatchViewer(
                    encounter_team_id=member.encounter_team_id,
                    workspace_member_id=member.workspace_member_id,
                    facts=facts.get((match_id, member.workspace_member_id), {}),
                    characters=characters.get(match_id, []),
                )
            )
            output[match_id] = _mappers.UserMatchStats(viewer=viewer, member_totals=totals.get(match_id, []))
        return output

    async def get_encounter_contexts(
        self,
        session: AsyncSession,
        encounter_ids: typing.Collection[int],
        entities: frozenset[str] = _mappers.ENCOUNTER_ENTITIES,
    ) -> dict[int, _mappers.EncounterContext]:
        """Live seats (with their roster snapshots) and the bracket position, per encounter.

        Up to four bulk reads for any number of encounters: the active participations (``teams``), their roster rows
        with the account and rated role of each (``teams.players``), and the bracket coordinate with the stage and
        stage item ``entities`` names. An encounter outside a bracket has no position; one without seats (or read
        without them) gets an empty list.
        """
        if not encounter_ids:
            return {}
        ids = tuple(encounter_ids)
        seats: typing.Sequence[models.EncounterTeam] = []
        if "teams" in entities:
            seats = (
                await session.scalars(
                    sa.select(models.EncounterTeam)
                    .where(models.EncounterTeam.encounter_id.in_(ids), models.EncounterTeam.active.is_(True))
                    .order_by(models.EncounterTeam.encounter_id, models.EncounterTeam.slot)
                )
            ).all()

        rosters: dict[int, list[_mappers.RosterEntry]] = {}
        if "teams.players" in entities:
            roles: dict[int, RoleRef | None] = {}
            for member_id, dimension, role, sub_role in (
                await session.execute(
                    sa.select(
                        models.EncounterTeamMemberRole.team_member_id,
                        models.RoleDimension.code,
                        leaf_code(models.EncounterTeamMemberRole.role_id, top=True).label("role"),
                        leaf_code(models.EncounterTeamMemberRole.role_id, top=False).label("sub_role"),
                    )
                    .join(models.RoleDimension, models.RoleDimension.id == models.EncounterTeamMemberRole.dimension_id)
                    .join(
                        models.EncounterTeamMember,
                        models.EncounterTeamMember.id == models.EncounterTeamMemberRole.team_member_id,
                    )
                    .join(models.Encounter, models.Encounter.id == models.EncounterTeamMember.encounter_id)
                    .where(
                        models.EncounterTeamMember.encounter_id.in_(ids),
                        # Bare ``active``: the (encounter, member) index is partial ``WHERE active``, which ``IS TRUE``
                        # does not match (a seq scan of team_member per role dimension).
                        models.EncounterTeamMember.active,
                        models.RoleDimension.rated.is_(True),
                        models.RoleDimension.discipline == models.Encounter.discipline,
                    )
                    .order_by(models.EncounterTeamMemberRole.team_member_id, models.EncounterTeamMemberRole.role_id)
                )
            ).all():
                roles[member_id] = RoleRef.of(dimension, role, sub_role)
            for member, user_id, canonical, workspace_name, discipline_code, handle, verified in (
                await session.execute(
                    sa.select(
                        models.EncounterTeamMember,
                        models.WorkspaceMember.player_id,
                        models.User.name,
                        models.WorkspaceMember.display_name,
                        models.Encounter.discipline,
                        *game_handle_of(
                            models.WorkspaceMember.player_id, models.Encounter.discipline, models.Encounter.workspace_id
                        ),
                    )
                    .join(
                        models.WorkspaceMember,
                        models.WorkspaceMember.id == models.EncounterTeamMember.workspace_member_id,
                    )
                    .join(models.User, models.User.id == models.WorkspaceMember.player_id)
                    .join(models.Encounter, models.Encounter.id == models.EncounterTeamMember.encounter_id)
                    .where(models.EncounterTeamMember.encounter_id.in_(ids), models.EncounterTeamMember.active)
                    .order_by(models.EncounterTeamMember.id)
                )
            ).all():
                rosters.setdefault(member.encounter_team_id, []).append(
                    _mappers.RosterEntry(
                        member=member,
                        user_id=user_id,
                        role=roles.get(member.id),
                        display=PersonDisplayRead.build(
                            canonical=canonical,
                            provider=identity_provider(discipline_code),
                            handle=handle,
                            handle_verified=bool(verified),
                            workspace_name=workspace_name,
                            snapshot=member.display_name_snapshot,
                        ),
                    )
                )

        # The bracket row always (an encounter's ``round``); its stage and stage item only when asked for.
        stage_item = sa.orm.aliased(models.StageItem)
        bracket = sa.select(
            models.BracketEncounter,
            models.Stage if "stage" in entities else sa.null().label("stage"),
            stage_item if "stage_item" in entities else sa.null().label("stage_item"),
        ).where(models.BracketEncounter.encounter_id.in_(ids))
        if "stage" in entities:
            bracket = bracket.outerjoin(models.Stage, models.Stage.id == models.BracketEncounter.stage_id)
        if "stage_item" in entities:
            bracket = bracket.outerjoin(stage_item, stage_item.id == models.BracketEncounter.stage_item_id)
        positions = {
            position.encounter_id: (position, stage, item)
            for position, stage, item in (await session.execute(bracket)).all()
        }

        grouped: dict[int, list[tuple[models.EncounterTeam, list[_mappers.RosterEntry]]]] = {}
        for seat in seats:
            grouped.setdefault(seat.encounter_id, []).append((seat, rosters.get(seat.id, [])))
        contexts: dict[int, _mappers.EncounterContext] = {}
        for encounter_id in ids:
            bracket, stage, item = positions.get(encounter_id, (None, None, None))
            contexts[encounter_id] = _mappers.EncounterContext(
                seats=grouped.get(encounter_id, []), position=bracket, stage=stage, stage_item=item
            )
        return contexts

    async def get_user_team_ids(
        self, session: AsyncSession, user_id: int, encounter_ids: typing.Collection[int]
    ) -> dict[int, int]:
        """The team ``user_id`` is registered in as a non-substitute (``tournament.player``) among each encounter's live
        seats, for encounters whose rosters do not name them. One with no such team, or with two, is absent."""
        if not encounter_ids:
            return {}
        seat, player, member = models.EncounterTeam, models.Player, models.WorkspaceMember
        rows = await session.execute(
            sa.select(seat.encounter_id, sa.func.min(seat.team_id))
            .join(player, player.team_id == seat.team_id)
            .join(member, member.id == player.workspace_member_id)
            .where(
                seat.encounter_id.in_(encounter_ids),
                seat.active.is_(True),
                member.player_id == user_id,
                player.is_substitution.is_(False),
            )
            .group_by(seat.encounter_id)
            .having(sa.func.count(sa.distinct(seat.team_id)) == 1)
        )
        return dict(rows.all())

    async def get_user_opponents(
        self,
        session: AsyncSession,
        user_id: int,
        workspace_id: int | None = None,
        *,
        limit: int = 8,
    ):
        """Most-fought opponents across ALL of the user's encounters, team-less seats (an individual Swiss lobby)
        included: opponent team name + win/loss/draw record, ordered by number of meetings (desc)."""
        seat = Seat()
        # The snapshot name the opponent seat played under; each other live seat
        # of the encounter is one opponent, so a lobby credits every rival.
        opponent = sa.orm.aliased(models.EncounterTeam, name="opponent_seat")

        query = (
            sa.select(
                opponent.name.label("name"),
                sa.func.sum(seat.count(seat.won)).label("wins"),
                sa.func.sum(seat.count(seat.lost)).label("losses"),
                sa.func.sum(seat.count(seat.drew)).label("draws"),
            )
            .select_from(seat.team)
            .join(models.Encounter, models.Encounter.id == seat.team.encounter_id)
            .join(
                opponent,
                sa.and_(
                    opponent.encounter_id == seat.team.encounter_id,
                    opponent.active.is_(True),
                    opponent.id != seat.team.id,
                ),
            )
            .where(seat.team.id.in_(user_live_seat_ids(user_id)), models.Encounter.discipline == self.discipline)
        )

        if workspace_id is not None:
            query = query.join(models.Tournament, models.Encounter.tournament_id == models.Tournament.id).where(
                *workspace_filter(workspace_id)
            )

        query = query.group_by(opponent.name).order_by(sa.func.count(models.Encounter.id).desc()).limit(limit)

        return (await session.execute(query)).all()

    async def get_user_stage_breakdown(
        self,
        session: AsyncSession,
        user_id: int,
        workspace_id: int | None = None,
    ):
        """Per-stage (group / playoffs / finals) win-loss record across ALL of the
        user's encounters, team-less seats included. Rows whose stage doesn't classify get a NULL `kind` and
        are ignored by the caller."""
        stage_item = sa.orm.aliased(models.StageItem)
        stage_obj = sa.orm.aliased(models.Stage)
        stage_name = sa.func.coalesce(stage_item.name, stage_obj.name)
        stage_kind = sa.case(
            (stage_name.ilike("%final%"), "finals"),
            (sa.or_(stage_name.ilike("%playoff%"), stage_name.ilike("%bracket%")), "playoffs"),
            (sa.or_(stage_name.ilike("%group%"), stage_name.op("~*")("^[a-h]$")), "group"),
            else_=None,
        )

        seat = Seat()
        bracket = sa.orm.aliased(models.BracketEncounter)
        query = (
            sa.select(
                stage_kind.label("kind"),
                sa.func.sum(seat.count(seat.won)).label("w"),
                sa.func.sum(seat.count(seat.lost)).label("l"),
            )
            .select_from(seat.team)
            .join(models.Encounter, models.Encounter.id == seat.team.encounter_id)
            .outerjoin(bracket, bracket.encounter_id == models.Encounter.id)
            .outerjoin(stage_item, bracket.stage_item_id == stage_item.id)
            .outerjoin(stage_obj, bracket.stage_id == stage_obj.id)
            .where(seat.team.id.in_(user_live_seat_ids(user_id)), models.Encounter.discipline == self.discipline)
        )

        if workspace_id is not None:
            query = query.join(models.Tournament, models.Encounter.tournament_id == models.Tournament.id).where(
                *workspace_filter(workspace_id)
            )

        query = query.group_by(stage_kind)

        return (await session.execute(query)).all()

    async def count_teams_by_tournament_bulk(self, session: AsyncSession, tournaments_ids: list[int]) -> dict[int, int]:
        """Number of teams per tournament — used to compute `count_teams`."""
        if not tournaments_ids:
            return {}
        query = (
            sa.select(models.Team.tournament_id, sa.func.count(models.Team.id))
            .where(models.Team.tournament_id.in_(tournaments_ids))
            .group_by(models.Team.tournament_id)
        )
        result = await session.execute(query)
        return dict(result.all())

    def _roster_facts(self, tournament_ids: list[int], user_ids: list[int], stat: enums.LogStatsName) -> sa.Subquery:
        # Resolve match ownership once, not once per hero. A player can have members in other workspaces.
        mc = self._matches
        matches = (
            sa.select(mc.c.id, mc.c.workspace_id, mc.c.tournament_id)
            .where(mc.c.tournament_id.in_(tournament_ids))
            .cte("roster_matches")
            .prefix_with("MATERIALIZED")
        )
        line, wm = models.StatsMatchLine, models.WorkspaceMember
        value = stat_value(line.values, stat, discipline=self.discipline)
        return (
            sa.select(
                matches.c.tournament_id,
                wm.player_id.label("user_id"),
                line.workspace_member_id,
                line.match_id,
                line.entity_id,
                value.label("value"),
            )
            .select_from(wm)
            .join(line, line.workspace_member_id == wm.id)
            .join(matches, sa.and_(matches.c.id == line.match_id, matches.c.workspace_id == wm.workspace_id))
            .where(
                wm.player_id.in_(user_ids),
                wm.workspace_id.in_(sa.select(matches.c.workspace_id)),
                value.is_not(None),
            )
            .subquery()
        )

    async def get_roster_avg_mvp_bulk(
        self,
        session: AsyncSession,
        tournament_ids: list[int],
        user_ids: list[int],
    ) -> dict[tuple[int, int], float]:
        """Average MVP placement per (tournament_id, user_id) for a set of roster players.

        Mirrors the dossier "Avg MVP" summary metric: for each match the player
        played, take the ``ImpactRank`` fact (1 = best; a match without one does not count), then
        average across the player's matches in that tournament.

        ONE bulk query keyed by (tournament_id, user_id) — no per-roster-player
        round-trips. Scoped to ``tournament_ids`` (which are already
        workspace-scoped by the caller) via ``Encounter.tournament_id``.
        """
        if not tournament_ids or not user_ids:
            return {}

        facts = self._roster_facts(tournament_ids, user_ids, enums.LogStatsName.ImpactRank)
        query = (
            sa.select(
                facts.c.tournament_id,
                facts.c.user_id,
                sa.func.avg(aggregate_order_by(facts.c.value, facts.c.match_id)).label("avg_mvp"),
            )
            .where(facts.c.entity_id.is_(None))
            .group_by(facts.c.tournament_id, facts.c.user_id)
        )

        result = await session.execute(query)
        return {(row.tournament_id, row.user_id): float(row.avg_mvp) for row in result}

    async def get_roster_top_characters_bulk(
        self,
        session: AsyncSession,
        tournament_ids: list[int],
        user_ids: list[int],
        *,
        top_n: int = 3,
    ) -> dict[tuple[int, int], list[models.CatalogEntity]]:
        """Top-N characters by playtime per (tournament_id, user_id) for roster players.

        Reuses the HeroTimePlayed playtime convention used elsewhere in this module
        (value > 60s of the whole match).

        ONE bulk query, ranked with a window function partitioned by
        (tournament_id, user_id) — no per-roster-player round-trips. Scoped to
        ``tournament_ids`` (already workspace-scoped by the caller) via
        ``Encounter.tournament_id``.
        """
        if not tournament_ids or not user_ids:
            return {}

        facts = self._roster_facts(tournament_ids, user_ids, enums.LogStatsName.HeroTimePlayed)
        playtime = (
            sa.select(
                facts.c.tournament_id,
                facts.c.user_id,
                facts.c.entity_id.label("hero_id"),
                sa.func.sum(aggregate_order_by(facts.c.value, facts.c.match_id, facts.c.workspace_member_id)).label(
                    "playtime"
                ),
            )
            .where(facts.c.entity_id.is_not(None), facts.c.value > 60)
            .group_by(facts.c.tournament_id, facts.c.user_id, facts.c.entity_id)
            .cte("roster_hero_playtime")
        )

        ranked = sa.select(
            playtime.c.tournament_id,
            playtime.c.user_id,
            playtime.c.hero_id,
            playtime.c.playtime,
            sa.func.row_number()
            .over(
                partition_by=(playtime.c.tournament_id, playtime.c.user_id),
                # hero_id tiebreak keeps the ordering deterministic on equal playtime.
                order_by=(playtime.c.playtime.desc(), playtime.c.hero_id.asc()),
            )
            .label("rn"),
        ).cte("roster_hero_ranked")

        query = (
            sa.select(
                ranked.c.tournament_id,
                ranked.c.user_id,
                ranked.c.hero_id,
            )
            .where(ranked.c.rn <= top_n)
            .order_by(ranked.c.tournament_id, ranked.c.user_id, ranked.c.playtime.desc(), ranked.c.hero_id.asc())
        )

        # Hero ids, then each distinct hero once: an entity per row decodes its JSONB columns thousands of times.
        rows = (await session.execute(query)).all()
        if not rows:
            return {}
        entities = {
            entity.id: entity
            for entity in await session.scalars(
                sa.select(models.CatalogEntity).where(
                    models.CatalogEntity.id.in_({row.hero_id for row in rows}),
                    models.CatalogEntity.kind == "character",
                    models.CatalogEntity.discipline == self.discipline,
                )
            )
        }
        characters_map: dict[tuple[int, int], list[models.CatalogEntity]] = {}
        for tournament_id, user_id, hero_id in rows:
            if hero_id in entities:
                characters_map.setdefault((tournament_id, user_id), []).append(entities[hero_id])
        return characters_map

    async def get_user_hero_records(
        self,
        session: AsyncSession,
        user_id: int | None,
        workspace_id: int | None = None,
        tournament_id: int | None = None,
        *,
        min_seconds: float = 60,
    ) -> typing.Sequence[tuple[models.CatalogEntity, int, int, int, int]]:
        """Every hero played as ``(hero, games, won, lost, drawn)``, most played first.

        ``user_id=None`` counts every player's games (the discipline-wide baseline).
        "Played" follows the same convention as every other hero read here
        (``HeroTimePlayed`` above ``min_seconds`` of the whole match): a hero swapped in for
        thirty seconds is not a game played. Win/loss/draw comes from the map score
        against the side the player played on — the rule
        ``HeroQueries.get_user_hero_stats_by_maps`` applies for the per-map hero
        popover; draws count as games, never as wins, and a game without a score is
        a game but none of the three. ONE query, ranked in the database. Uncapped
        because the draft card's role tiles look up the heroes a player DECLARED,
        which need not be among their most played.
        """
        lines = self._lines
        hero_match_q = sa.select(
            lines.c.entity_id.label("hero_id"),
            lines.c.encounter_team_id,
            lines.c.match_id,
        ).where(
            lines.c.entity_id.is_not(None),
            stat_value(lines.c["values"], enums.LogStatsName.HeroTimePlayed, discipline=self.discipline) > min_seconds,
            # Mix stats live only inside the mix (mix encounters have no tournament).
            lines.c.tournament_id.is_not(None),
        )
        if user_id is not None:
            hero_match_q = hero_match_q.where(lines.c.player_id == user_id)
        if tournament_id is not None:
            hero_match_q = hero_match_q.where(lines.c.tournament_id == tournament_id)
        if workspace_id is not None:
            # fk_encounter_owner pins this workspace to the tournament's; constrain the member scan too.
            hero_match_q = hero_match_q.where(lines.c.workspace_id == workspace_id)

        # The baseline also counts a hero just once per side and match, even across multiple members.
        hero_match = hero_match_q.distinct().cte("hero_record_match").prefix_with("MATERIALIZED")

        # As in duel_matches, use historical slots and observed scores. Read both sides together.
        mt, et = models.StatsMatchTeam, models.EncounterTeam
        score = stat_value(mt.values, "score", discipline=self.discipline)
        duels = (
            sa.select(
                mt.match_id.label("id"),
                sa.func.max(et.id).filter(et.slot == 1).label("home_encounter_team_id"),
                sa.func.max(score).filter(et.slot == 1).label("home_score"),
                sa.func.max(score).filter(et.slot == 2).label("away_score"),
            )
            .select_from(mt)
            .join(self._matches, self._matches.c.id == mt.match_id)
            .join(et, et.id == mt.encounter_team_id)
            .where(mt.match_id.in_(sa.select(hero_match.c.match_id)))
            .group_by(mt.match_id)
            .having(sa.func.count() == 2, sa.func.min(et.slot) == 1, sa.func.max(et.slot) == 2)
            .cte("hero_record_duels")
            .prefix_with("MATERIALIZED")
        )
        team_score = sa.case(
            (duels.c.home_encounter_team_id == hero_match.c.encounter_team_id, duels.c.home_score),
            else_=duels.c.away_score,
        )
        opponent_score = sa.case(
            (duels.c.home_encounter_team_id == hero_match.c.encounter_team_id, duels.c.away_score),
            else_=duels.c.home_score,
        )
        games = sa.func.count(hero_match.c.match_id)

        # Group narrow rows before hydrating the hero: sorting the catalog payload spills to disk.
        totals = (
            sa.select(
                hero_match.c.hero_id,
                games.label("games"),
                sa.func.count().filter(team_score > opponent_score).label("won"),
                sa.func.count().filter(team_score < opponent_score).label("lost"),
                sa.func.count().filter(team_score == opponent_score).label("drawn"),
            )
            .join(duels, duels.c.id == hero_match.c.match_id)
            .group_by(hero_match.c.hero_id)
            .subquery()
        )
        query = (
            sa.select(models.CatalogEntity, totals.c.games, totals.c.won, totals.c.lost, totals.c.drawn)
            .join(totals, totals.c.hero_id == models.CatalogEntity.id)
            .where(models.CatalogEntity.kind == "character", models.CatalogEntity.discipline == self.discipline)
            .order_by(totals.c.games.desc(), models.CatalogEntity.id.asc())
        )
        result = await session.execute(query)
        return [(row[0], int(row.games), int(row.won or 0), int(row.lost or 0), int(row.drawn or 0)) for row in result]

    async def count_user_mvp_maps(
        self,
        session: AsyncSession,
        user_id: int,
        workspace_id: int | None = None,
    ) -> int:
        """Maps the user topped the lobby's MVP placement on.

        Same placement the dossier's "Avg MVP" averages (see
        ``get_roster_avg_mvp_bulk``): the ``ImpactRank`` fact per match, 1 = best. This counts the maps where
        that placement is 1.
        """
        lines = self._lines
        # A user has one total per match, so its lines count its maps.
        query = (
            sa.select(sa.func.count())
            .select_from(lines)
            .join(self._matches, self._matches.c.id == lines.c.match_id)
            .join(models.Encounter, models.Encounter.id == self._matches.c.encounter_id)
            .where(
                lines.c.player_id == user_id,
                lines.c.entity_id.is_(None),
                stat_value(lines.c["values"], enums.LogStatsName.ImpactRank, discipline=self.discipline) == 1,
                # Mix stats live only inside the mix (mix encounters have no tournament).
                models.Encounter.tournament_id.is_not(None),
            )
        )
        if workspace_id is not None:
            query = query.join(models.Tournament, models.Tournament.id == models.Encounter.tournament_id).where(
                models.Tournament.workspace_id == workspace_id
            )
        result = await session.execute(query)
        return int(result.scalar_one() or 0)

    async def get_player_by_user_and_tournament(
        self, session: AsyncSession, user_id: int, tournament_id: int
    ) -> models.Player | None:
        """Look up a user's tournament Player row: the final team's (spec §11.4).

        Loads `team` + `team.tournament` (+ its `division_grid_version`) +
        `team.standings` for the stats page. The grid version is eager-loaded so the
        last-tournament card can render the division on the tournament's own grid
        without triggering a lazy load outside the async greenlet.
        """
        query = (
            sa.select(models.Player)
            .options(
                joinedload(models.Player.team)
                .joinedload(models.Team.tournament)
                .joinedload(models.Tournament.division_grid_version),
                joinedload(models.Player.team).selectinload(models.Team.standings),
            )
            .where(
                sa.and_(
                    models.Player.workspace_member.has(models.WorkspaceMember.player_id == user_id),
                    models.Player.tournament_id == tournament_id,
                    is_member_tournament_row(),
                )
            )
        )
        result = await session.execute(query)
        return result.unique().scalars().first()
