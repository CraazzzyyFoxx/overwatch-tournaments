"""Reads of the mix rounds recorded on the encounter layer.

A round is one ``encounter.encounter`` owned by a ``mix.custom_game`` plus its ``mix.round`` row.
Who sat where is ``encounter.team_member`` (rated-dimension leaf in ``team_member_role``); what only
the balancer reads per member -- busy next door, the frozen rank delta -- is ``mix.round_member``.

Rounds read in RECORDING order: ``encounter.confirmed_at``, then the encounter id for a tie. Not the id alone -- a
round's encounter is created when its match starts, and two lobbies' matches are recorded in any order.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from shared import models
from shared.core.enums import MapPoolEntryStatus, PickBanKind
from shared.models.stats.fetch import MatchFetchStatus, MatchSearchStatus
from shared.models.stats.ingest import IngestJobStatus
from shared.repository.base import BaseRepository
from shared.repository.stats_queries import stat_value

__all__ = ("CustomGameRoundRepository",)

_LOG_STATE = {
    IngestJobStatus.PENDING: "processing",
    IngestJobStatus.PROCESSING: "processing",
    IngestJobStatus.FAILED: "failed",
    IngestJobStatus.AWAITING_LINK: "failed",
}
#: A match imported by id is pending until the game's source serves it, then speaks through its ingest job.
_FETCH_STATE = {MatchFetchStatus.PENDING: "processing", MatchFetchStatus.FAILED: "failed"}
_SEARCH_STATE = {MatchSearchStatus.PENDING: "searching", MatchSearchStatus.NOT_FOUND: "not_found"}


def _pending_reason(last_error: str | None) -> str | None:
    """Why a search still looking has not found the match: nothing fit yet (the worker's own ``no_match_yet``), or
    the source could not be asked (unreachable, rate limited, 5xx, or any other refusal it reported). ``None`` until
    its first attempt."""
    if last_error is None:
        return None
    return "no_match_yet" if last_error == "no_match_yet" else "source_unavailable"


def _log_state(
    job_status: IngestJobStatus | None, fetch_status: MatchFetchStatus | None, search: str | None
) -> str | None:
    """Something still coming wins over something that failed; a search still looking is something still coming."""
    states = {_LOG_STATE.get(job_status), _FETCH_STATE.get(fetch_status)}
    if "processing" in states or search == "searching":
        return "processing"
    return "failed" if "failed" in states else None


class CustomGameRoundRepository(BaseRepository[models.CustomGameRound]):
    def __init__(self) -> None:
        super().__init__(models.CustomGameRound)

    def _of_game(self, custom_game_id: int) -> sa.Select[tuple[models.CustomGameRound]]:
        return (
            self.select()
            .join(models.Encounter, models.Encounter.id == models.CustomGameRound.encounter_id)
            .where(models.Encounter.custom_game_id == custom_game_id)
        )

    async def list_for_custom_game(
        self, session: AsyncSession, custom_game_id: int
    ) -> Sequence[models.CustomGameRound]:
        """Newest first, with what history and rotation read: the two seats, the game (map), the journal
        (recorder) and the per-member rows (played / busy). Eager: async sessions cannot lazy-load."""
        encounter = selectinload(models.CustomGameRound.encounter)
        result = await session.scalars(
            self._of_game(custom_game_id)
            .options(
                encounter.selectinload(models.Encounter.teams),
                encounter.selectinload(models.Encounter.games),
                encounter.selectinload(models.Encounter.result_audit),
                selectinload(models.CustomGameRound.members),
            )
            .order_by(models.Encounter.confirmed_at.desc(), models.Encounter.id.desc())
        )
        return result.all()

    async def get_for_game(
        self, session: AsyncSession, custom_game_id: int, encounter_id: int
    ) -> models.CustomGameRound | None:
        """One round of this mix; ``None`` when the id belongs to another mix (ownership is part of the lookup)."""
        return await session.scalar(
            self._of_game(custom_game_id).where(models.CustomGameRound.encounter_id == encounter_id)
        )

    async def newest_id_for_lobby(self, session: AsyncSession, custom_game_id: int, lobby_index: int) -> int | None:
        """The lobby's most recently recorded round -- the only one undo may take."""
        return await session.scalar(
            sa.select(models.CustomGameRound.encounter_id)
            .join(models.Encounter, models.Encounter.id == models.CustomGameRound.encounter_id)
            .where(models.Encounter.custom_game_id == custom_game_id, models.CustomGameRound.lobby_index == lobby_index)
            .order_by(models.Encounter.confirmed_at.desc(), models.Encounter.id.desc())
            .limit(1)
        )

    async def activity_for_games(
        self, session: AsyncSession, custom_game_ids: Sequence[int]
    ) -> dict[int, tuple[int, datetime]]:
        """``custom_game_id -> (rounds recorded, newest round time)``; a mix with none is absent."""
        if not custom_game_ids:
            return {}
        rows = await session.execute(
            sa.select(
                models.Encounter.custom_game_id,
                sa.func.count().label("rounds"),
                sa.func.max(models.Encounter.created_at).label("last_at"),
            )
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == models.Encounter.id)
            .where(models.Encounter.custom_game_id.in_(custom_game_ids))
            .group_by(models.Encounter.custom_game_id)
        )
        return {row.custom_game_id: (row.rounds, row.last_at) for row in rows}

    async def activity_for_lobbies(self, session: AsyncSession, custom_game_id: int) -> dict[int, tuple[int, datetime]]:
        """``lobby_index -> (rounds recorded, newest round time)``; Discord's "game N" counts these."""
        rows = await session.execute(
            sa.select(
                models.CustomGameRound.lobby_index,
                sa.func.count().label("rounds"),
                sa.func.max(models.Encounter.created_at).label("last_at"),
            )
            .join(models.Encounter, models.Encounter.id == models.CustomGameRound.encounter_id)
            .where(models.Encounter.custom_game_id == custom_game_id)
            .group_by(models.CustomGameRound.lobby_index)
        )
        return {row.lobby_index: (row.rounds, row.last_at) for row in rows}

    async def lobby_activity_for_games(
        self, session: AsyncSession, custom_game_ids: Sequence[int]
    ) -> dict[int, dict[int, tuple[int, datetime]]]:
        """``custom_game_id -> {lobby_index: (rounds recorded, newest round time)}`` for a whole mix list in one
        query: :meth:`activity_for_lobbies` across many mixes. A mix or lobby with no rounds is absent."""
        if not custom_game_ids:
            return {}
        rows = await session.execute(
            sa.select(
                models.Encounter.custom_game_id,
                models.CustomGameRound.lobby_index,
                sa.func.count().label("rounds"),
                sa.func.max(models.Encounter.created_at).label("last_at"),
            )
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == models.Encounter.id)
            .where(models.Encounter.custom_game_id.in_(custom_game_ids))
            .group_by(models.Encounter.custom_game_id, models.CustomGameRound.lobby_index)
        )
        grouped: dict[int, dict[int, tuple[int, datetime]]] = {}
        for row in rows:
            grouped.setdefault(row.custom_game_id, {})[row.lobby_index] = (row.rounds, row.last_at)
        return grouped

    async def player_counts_for_games(self, session: AsyncSession, custom_game_ids: Sequence[int]) -> dict[int, int]:
        """``custom_game_id -> distinct members seated across its rounds``; a mix with none is absent.

        Seats only: a member who was busy next door the whole night sat in no round of this mix."""
        if not custom_game_ids:
            return {}
        seat = models.EncounterTeamMember
        rows = await session.execute(
            sa.select(
                models.Encounter.custom_game_id,
                sa.func.count(sa.distinct(seat.workspace_member_id)).label("players"),
            )
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == models.Encounter.id)
            .join(seat, seat.encounter_id == models.Encounter.id)
            .where(models.Encounter.custom_game_id.in_(custom_game_ids))
            .group_by(models.Encounter.custom_game_id)
        )
        return {row.custom_game_id: row.players for row in rows}

    async def maps_for_games(
        self, session: AsyncSession, custom_game_ids: Sequence[int]
    ) -> dict[int, list[tuple[str, str | None]]]:
        """``custom_game_id -> [(map name, image path), ...]``: every distinct map its rounds were played on,
        most recently recorded first. A mix with no mapped round is absent."""
        if not custom_game_ids:
            return {}
        game_map = models.CatalogEntity
        last_recorded = sa.func.max(models.Encounter.confirmed_at).label("last_recorded")
        rows = await session.execute(
            sa.select(models.Encounter.custom_game_id, game_map.name, game_map.image_path, last_recorded)
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == models.Encounter.id)
            .join(models.EncounterGame, models.EncounterGame.encounter_id == models.Encounter.id)
            .join(game_map, game_map.id == models.EncounterGame.map_id)
            .where(models.Encounter.custom_game_id.in_(custom_game_ids))
            .group_by(models.Encounter.custom_game_id, game_map.id, game_map.name, game_map.image_path)
            .order_by(models.Encounter.custom_game_id, last_recorded.desc(), sa.func.max(models.Encounter.id).desc())
        )
        grouped: dict[int, list[tuple[str, str | None]]] = {}
        for row in rows:
            grouped.setdefault(row.custom_game_id, []).append((row.name, row.image_path))
        return grouped

    @staticmethod
    def seat_rows_select(workspace_id: int) -> sa.Select:
        """The one seat join (unexecuted): a row per seat of this workspace's rounds, with its rated leaf's code and id, its frozen
        rank delta and both sides' scores -- a round stores two scores and no winner flag. ``created_at`` is when the
        match started (it was played then), ``recorded_at`` when its result landed (the order rounds read in). A mix
        seat has at most one rated-dimension leaf, so the outer join never fans out. ``seats()`` executes it; the rank
        overview composes it as a subquery."""
        seat = models.EncounterTeamMember
        side = models.EncounterTeam
        other = aliased(models.EncounterTeam)
        role = models.EncounterTeamMemberRole
        member = models.CustomGameRoundMember
        return (
            sa.select(
                seat.id.label("seat_id"),
                models.Encounter.id.label("encounter_id"),
                models.Encounter.created_at,
                models.Encounter.confirmed_at.label("recorded_at"),
                models.Encounter.custom_game_id,
                models.CustomGameRound.lobby_index,
                models.CustomGameRound.points_per_win_applied,
                side.slot,
                seat.workspace_member_id,
                role.role,
                role.role_id,
                seat.rank,
                member.rank_delta_applied,
                member.rank_before,
                side.score.label("own_score"),
                other.score.label("other_score"),
            )
            .select_from(seat)
            # The side's own ``encounter_id`` is implied by the seat, but the planner must be told: without it ``side``
            # and ``other`` meet on ``id !=`` alone, and it may pair every side of the platform with the round's.
            .join(side, sa.and_(side.id == seat.encounter_team_id, side.encounter_id == seat.encounter_id))
            .join(models.Encounter, models.Encounter.id == seat.encounter_id)
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == models.Encounter.id)
            .join(other, sa.and_(other.encounter_id == models.Encounter.id, other.id != side.id))
            .outerjoin(
                role,
                sa.and_(
                    role.team_member_id == seat.id,
                    role.dimension_id.in_(
                        sa.select(models.RoleDimension.id).where(
                            models.RoleDimension.discipline == models.Encounter.discipline,
                            models.RoleDimension.rated.is_(True),
                        )
                    ),
                ),
            )
            .outerjoin(
                member,
                sa.and_(
                    member.encounter_id == models.Encounter.id, member.workspace_member_id == seat.workspace_member_id
                ),
            )
            .where(models.Encounter.workspace_id == workspace_id)
        )

    async def seats(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        custom_game_id: int | None = None,
        encounter_id: int | None = None,
        discipline: str | None = None,
        since: datetime | None = None,
    ) -> Sequence[sa.Row]:
        """``seat_rows_select`` of this workspace, oldest recorded round first: the leaderboard, a mix's evening, the
        ranker replay and undo all read this. ``since`` windows by when the match was played (``created_at``)."""
        stmt = self.seat_rows_select(workspace_id).order_by(
            models.Encounter.confirmed_at, models.Encounter.id, models.EncounterTeamMember.id
        )
        if custom_game_id is not None:
            stmt = stmt.where(models.Encounter.custom_game_id == custom_game_id)
        if encounter_id is not None:
            stmt = stmt.where(models.Encounter.id == encounter_id)
        if discipline is not None:
            stmt = stmt.where(models.Encounter.discipline == discipline)
        if since is not None:
            stmt = stmt.where(models.Encounter.created_at >= since)
        return (await session.execute(stmt)).all()

    async def stat_totals(
        self, session: AsyncSession, *, custom_game_id: int, discipline: str, codes: Sequence[str]
    ) -> tuple[dict[int, dict[str, float]], int]:
        """``member -> {stat: total}`` over a mix's recorded rounds, and how many of them have statistics.

        A round's newest stats match speaks for it, as in :meth:`match_logs`. A match and a player count once at least
        one of ``codes`` was observed, a zero included; a stat nobody observed is left out. A player's whole-match
        total is taken where the game's source gives one, else the sum over the characters they played (Deadlock
        files everything under the hero).
        """
        line, match, encounter = models.StatsMatchLine, models.StatsMatch, models.Encounter
        newest = (
            sa.select(sa.func.max(match.id))
            .join(encounter, encounter.id == match.encounter_id)
            .join(models.CustomGameRound, models.CustomGameRound.encounter_id == encounter.id)
            .where(encounter.custom_game_id == custom_game_id)
            .group_by(match.encounter_id)
        )

        def whole(code: str) -> sa.ColumnElement[float]:
            value = sa.func.sum(stat_value(line.values, code, discipline=discipline))
            return sa.func.coalesce(value.filter(line.entity_id.is_(None)), value.filter(line.entity_id.is_not(None)))

        rows = await session.execute(
            sa.select(line.match_id, line.workspace_member_id, *(whole(code) for code in codes))
            .where(line.match_id.in_(newest), line.workspace_member_id.is_not(None))
            .group_by(line.match_id, line.workspace_member_id)
        )
        totals: dict[int, dict[str, float]] = {}
        matches: set[int] = set()
        for match_id, member_id, *values in rows:
            for code, value in zip(codes, values, strict=True):
                if value is not None:
                    matches.add(match_id)
                    mine = totals.setdefault(member_id, {})
                    mine[code] = mine.get(code, 0.0) + value
        return totals, len(matches)

    async def newest_seat(
        self, session: AsyncSession, *, workspace_id: int, custom_game_id: int, workspace_member_id: int
    ) -> sa.Row | None:
        """The ``seat_rows_select`` row of the newest recorded round of the mix this member played, if any."""
        return (
            await session.execute(
                self.seat_rows_select(workspace_id)
                .where(
                    models.Encounter.custom_game_id == custom_game_id,
                    models.EncounterTeamMember.workspace_member_id == workspace_member_id,
                )
                .order_by(models.Encounter.confirmed_at.desc(), models.Encounter.id.desc())
                .limit(1)
            )
        ).first()

    async def ranker_moved(self, session: AsyncSession, encounter_ids: Sequence[int]) -> set[int]:
        """Which of these rounds the mix ranker moved ranks for."""
        if not encounter_ids:
            return set()
        member = models.CustomGameRoundMember
        return set(
            await session.scalars(
                sa.select(member.encounter_id)
                .where(member.encounter_id.in_(encounter_ids), member.rank_delta_applied != 0)
                .distinct()
            )
        )

    async def hero_bans(self, session: AsyncSession, encounter_ids: Sequence[int]) -> dict[int, list[dict[str, int]]]:
        """``encounter_id -> [{slot, item_id}, ...]``: each round's hero bans in the order they were made (spec §8.4)
        -- the room's applied-action order, not the candidates' insertion order. No ids, no query."""
        if not encounter_ids:
            return {}
        entry = models.PickBanEntry
        rows = await session.execute(
            sa.select(entry.encounter_id, models.EncounterTeam.slot, entry.item_id)
            .join(models.PickBanSession, models.PickBanSession.id == entry.session_id)
            .join(models.EncounterTeam, models.EncounterTeam.id == entry.picked_by_team_id)
            .where(
                entry.encounter_id.in_(encounter_ids),
                models.PickBanSession.kind == PickBanKind.HERO,
                entry.status == MapPoolEntryStatus.BANNED,
            )
            .order_by(entry.encounter_id, entry.action_index, entry.id)
        )
        bans: dict[int, list[dict[str, int]]] = {}
        for row in rows:
            bans.setdefault(row.encounter_id, []).append({"slot": row.slot, "item_id": row.item_id})
        return bans

    async def hero_picks(
        self, session: AsyncSession, encounter_ids: Sequence[int]
    ) -> dict[int, list[dict[str, int | str]]]:
        """``encounter_id -> [{slot, member_id, name, item_id}, ...]``: whose hero each pick of a round was (spec §11.6
        R4-11), in pick order. ``member_id`` is the workspace member; the name is the round's snapshot. A team pick
        nobody was assigned is not listed."""
        if not encounter_ids:
            return {}
        entry = models.PickBanEntry
        seat = models.EncounterTeamMember
        rows = await session.execute(
            sa.select(
                entry.encounter_id,
                models.EncounterTeam.slot,
                seat.workspace_member_id,
                seat.display_name_snapshot,
                entry.item_id,
            )
            .join(models.PickBanSession, models.PickBanSession.id == entry.session_id)
            .join(seat, seat.id == entry.picked_for_member_id)
            .join(models.EncounterTeam, models.EncounterTeam.id == seat.encounter_team_id)
            .where(
                entry.encounter_id.in_(encounter_ids),
                models.PickBanSession.kind == PickBanKind.HERO,
                entry.status == MapPoolEntryStatus.PICKED,
            )
            .order_by(entry.encounter_id, entry.action_index, entry.id)
        )
        picks: dict[int, list[dict[str, int | str]]] = {}
        for row in rows:
            picks.setdefault(row.encounter_id, []).append(
                {
                    "slot": row.slot,
                    "member_id": row.workspace_member_id,
                    "name": row.display_name_snapshot,
                    "item_id": row.item_id,
                }
            )
        return picks

    async def match_logs(
        self, session: AsyncSession, encounter_ids: Sequence[int]
    ) -> dict[int, tuple[int | None, str | None, str | None, str | None, datetime | None]]:
        """``encounter_id -> (stats_match_id, log_state, match_search, match_search_error, match_search_next_attempt_at)``
        for every id, in ONE read. The match is the newest ``stats.match`` bound to the encounter. Only while there is
        none do the newest ``stats.ingest_job`` and the newest ``stats.match_fetch`` hinted at it and its
        ``stats.match_search`` speak: a pending/processing job, a pending import or a search still looking ->
        ``"processing"``, else a failed/awaiting_link job or a failed import -> ``"failed"``, else ``None``;
        ``match_search`` is ``"searching"`` or ``"not_found"`` (else ``None``). A ``not_found`` search says why (its
        ``last_error``); a ``searching`` one says why it is still waiting (``no_match_yet`` | ``source_unavailable``,
        else ``None``) and when it tries next. No ids, no query."""
        if not encounter_ids:
            return {}
        match_id = (
            sa.select(sa.func.max(models.StatsMatch.id))
            .where(models.StatsMatch.encounter_id == models.Encounter.id)
            .scalar_subquery()
        )
        job_status = (
            sa.select(models.IngestJob.status)
            .where(models.IngestJob.hint_encounter_id == models.Encounter.id)
            .order_by(models.IngestJob.id.desc())
            .limit(1)
            .scalar_subquery()
        )
        fetch_status = (
            sa.select(models.MatchFetch.status)
            .where(models.MatchFetch.hint_encounter_id == models.Encounter.id)
            .order_by(models.MatchFetch.created_at.desc(), models.MatchFetch.id.desc())
            .limit(1)
            .scalar_subquery()
        )
        rows = await session.execute(
            sa.select(
                models.Encounter.id,
                match_id,
                job_status,
                fetch_status,
                models.MatchSearch.status,
                models.MatchSearch.last_error,
                models.MatchSearch.next_attempt_at,
            )
            .outerjoin(models.MatchSearch, models.MatchSearch.encounter_id == models.Encounter.id)
            .where(models.Encounter.id.in_(encounter_ids))
        )
        logs: dict[int, tuple[int | None, str | None, str | None, str | None, datetime | None]] = {}
        for encounter_id, matched, job, fetch, search_row, search_error, next_attempt_at in rows:
            search = None if matched is not None else _SEARCH_STATE.get(search_row)
            error = search_error if search == "not_found" else _pending_reason(search_error) if search else None
            logs[encounter_id] = (
                matched,
                None if matched is not None else _log_state(job, fetch, search),
                search,
                error,
                next_attempt_at if search == "searching" else None,
            )
        return logs

    async def delete_round(self, session: AsyncSession, encounter_id: int) -> None:
        """Undo, or Cancel match: the encounter goes, and seats, game, journal and ``mix.round*`` cascade with it."""
        await session.execute(sa.delete(models.Encounter).where(models.Encounter.id == encounter_id))
