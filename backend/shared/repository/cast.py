"""A community's broadcast: ``stream.cast_state``, the on-air log ``stream.cast_match``, and what a caster may pick.

Written only by stream-service. The tournament and encounter lookups are read-only column selects.
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.social import SocialProvider
from shared.repository.base import BaseRepository
from shared.services.tournament.visibility import visible_tournaments_predicate

__all__ = (
    "CastAccountRow",
    "CastCrewRow",
    "CastEncounterRow",
    "CastGameRow",
    "CastPicksRow",
    "CastPlayerRow",
    "CastRepository",
    "CastSeatRow",
    "CastTournamentRow",
)


class CastTournamentRow(NamedTuple):
    workspace_id: int
    name: str
    #: An anonymous viewer may see it: neither the tournament nor its workspace is hidden.
    public: bool


class CastSeatRow(NamedTuple):
    #: ``tournament.team`` id; ``None`` while the seat has no known team.
    team_id: int | None
    name: str


class CastEncounterRow(NamedTuple):
    #: ``None`` for a mix's encounter, which no tournament owns.
    tournament_id: int | None
    discipline: str
    slot_count: int
    best_of: int
    status: enums.EncounterStatus
    #: Active seats in slot order.
    seats: list[CastSeatRow]


class CastGameRow(NamedTuple):
    position: int
    map_id: int | None
    #: The official result of this map exists.
    confirmed: bool


class CastAccountRow(NamedTuple):
    username: str
    is_primary: bool
    is_verified: bool


class CastPlayerRow(NamedTuple):
    team_id: int
    user_id: int
    #: The name in the tournament.
    name: str
    #: A substitute plays instead of him.
    replaced: bool
    #: Linked Battle.net accounts, the primary one first, then the verified ones.
    accounts: list[CastAccountRow]


class CastCrewRow(NamedTuple):
    auth_user_id: int
    username: str
    #: The account's player, whom the site shows in its place; ``None`` without one.
    player_id: int | None
    avatar_url: str | None


class CastPicksRow(NamedTuple):
    encounter_id: int | None
    next_encounter_id: int | None


class CastRepository(BaseRepository[models.CastState]):
    def __init__(self) -> None:
        super().__init__(models.CastState)

    async def workspace_is_active(self, session: AsyncSession, workspace_id: int) -> bool:
        """``False`` for a switched-off workspace and for one that does not exist."""
        return bool(
            await session.scalar(sa.select(models.Workspace.is_active).where(models.Workspace.id == workspace_id))
        )

    async def get_for_workspace(self, session: AsyncSession, workspace_id: int) -> models.CastState | None:
        return await session.scalar(self.select().where(models.CastState.workspace_id == workspace_id))

    async def is_running(self, session: AsyncSession, workspace_id: int) -> bool:
        """The workspace has a broadcast and is not switched off."""
        return bool(
            await session.scalar(
                sa.select(models.Workspace.is_active)
                .join(models.CastState, models.CastState.workspace_id == models.Workspace.id)
                .where(models.Workspace.id == workspace_id)
            )
        )

    async def lock(self, session: AsyncSession, workspace_id: int) -> models.CastState | None:
        """The row ``FOR UPDATE``, held to the end of the caller's transaction."""
        return await session.scalar(
            self.select()
            .where(models.CastState.workspace_id == workspace_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    async def lock_or_create(self, session: AsyncSession, workspace_id: int) -> models.CastState:
        """:meth:`lock`, creating the row first: two first writers meet on the insert and then queue on the lock."""
        await session.execute(
            insert(models.CastState)
            .values(workspace_id=workspace_id)
            .on_conflict_do_nothing(index_elements=[models.CastState.workspace_id])
        )
        state = await self.lock(session, workspace_id)
        assert state is not None  # inserted above, and rows are never deleted while the workspace exists
        return state

    async def tournament(self, session: AsyncSession, tournament_id: int) -> CastTournamentRow | None:
        row = (
            await session.execute(
                sa.select(
                    models.Tournament.workspace_id,
                    models.Tournament.name,
                    visible_tournaments_predicate(None),
                ).where(models.Tournament.id == tournament_id)
            )
        ).one_or_none()
        return None if row is None else CastTournamentRow(*row)

    async def encounter(self, session: AsyncSession, encounter_id: int) -> CastEncounterRow | None:
        seat = models.EncounterTeam
        rows = (
            await session.execute(
                sa.select(
                    models.Encounter.tournament_id,
                    models.Encounter.discipline,
                    models.Encounter.slot_count,
                    models.Encounter.best_of,
                    models.Encounter.status,
                    seat.id.label("seat_id"),
                    seat.team_id,
                    # The seat's name is a snapshot; a renamed team is announced under its current one.
                    sa.func.coalesce(models.Team.name, seat.name).label("name"),
                )
                .select_from(models.Encounter)
                .outerjoin(seat, sa.and_(seat.encounter_id == models.Encounter.id, seat.active.is_(True)))
                .outerjoin(models.Team, models.Team.id == seat.team_id)
                .where(models.Encounter.id == encounter_id)
                .order_by(seat.slot)
            )
        ).all()
        if not rows:
            return None
        return CastEncounterRow(
            tournament_id=rows[0].tournament_id,
            discipline=rows[0].discipline,
            slot_count=rows[0].slot_count,
            best_of=rows[0].best_of,
            status=rows[0].status,
            seats=[CastSeatRow(row.team_id, row.name) for row in rows if row.seat_id is not None],
        )

    async def games(self, session: AsyncSession, encounter_id: int) -> list[CastGameRow]:
        """The maps of a match in series order, without the cancelled ones."""
        game, state = models.EncounterGame, enums.EncounterGameState
        rows = await session.execute(
            sa.select(game.position, game.map_id, game.state == state.CONFIRMED)
            .where(game.encounter_id == encounter_id, game.state != state.CANCELLED)
            .order_by(game.position)
        )
        return [CastGameRow(*row) for row in rows]

    async def players(self, session: AsyncSession, team_ids: Collection[int]) -> list[CastPlayerRow]:
        """Everybody on these teams' rosters, whoever was replaced included."""
        player, account = models.Player, models.SocialAccount
        substitute = sa.orm.aliased(player)
        rows = (
            await session.execute(
                sa.select(
                    player.team_id,
                    models.WorkspaceMember.player_id.label("user_id"),
                    player.name,
                    sa.exists()
                    .where(substitute.related_player_id == player.id, substitute.is_substitution.is_(True))
                    .label("replaced"),
                )
                .join(models.WorkspaceMember, models.WorkspaceMember.id == player.workspace_member_id)
                .where(player.team_id.in_(team_ids))
                .order_by(player.id)
            )
        ).all()
        linked = await session.execute(
            sa.select(account.user_id, account.username, account.is_primary, account.is_verified)
            .where(account.user_id.in_({row.user_id for row in rows}), account.provider == SocialProvider.BATTLENET)
            .order_by(account.is_primary.desc(), account.is_verified.desc(), account.id)
        )
        accounts: dict[int, list[CastAccountRow]] = {}
        for user_id, *columns in linked:
            accounts.setdefault(user_id, []).append(CastAccountRow(*columns))
        return [CastPlayerRow(*row, accounts=accounts.get(row.user_id, [])) for row in rows]

    async def catalog_ids(self, session: AsyncSession, *, discipline: str, kind: str, name: str) -> list[int]:
        """The heroes or maps a match log calls ``name``: the one of that name, else those with that alias."""
        entity = models.CatalogEntity
        named = entity.name == name
        rows = (
            await session.execute(
                sa.select(entity.id, named.label("named"))
                .where(
                    entity.discipline == discipline,
                    entity.kind == kind,
                    entity.active.is_(True),
                    sa.or_(named, entity.aliases.contains([name])),
                )
                .order_by(entity.id)
            )
        ).all()
        return [row.id for row in rows if row.named] or [row.id for row in rows]

    async def catalog_name(self, session: AsyncSession, *, discipline: str, kind: str, name: str) -> str | None:
        """What the site calls the hero or map a match log calls ``name``."""
        ids = await self.catalog_ids(session, discipline=discipline, kind=kind, name=name)
        entity = models.CatalogEntity
        return await session.scalar(sa.select(entity.name).where(entity.id == ids[0])) if ids else None

    async def public_picks(self, session: AsyncSession, tournament_id: int) -> CastPicksRow | None:
        """The matches picked in the broadcast that shows this tournament.

        ``None`` when none is, when the tournament is hidden and when the workspace is switched off.
        """
        state = models.CastState
        # Aliased: the visibility predicate has its own ``workspace`` subquery, which must not correlate to this one.
        workspace = sa.orm.aliased(models.Workspace)
        row = (
            await session.execute(
                sa.select(state.encounter_id, state.next_encounter_id)
                .join(models.Tournament, models.Tournament.id == state.tournament_id)
                .join(workspace, workspace.id == state.workspace_id)
                .where(
                    workspace.is_active.is_(True),
                    state.tournament_id == tournament_id,
                    sa.or_(state.encounter_id.is_not(None), state.next_encounter_id.is_not(None)),
                    visible_tournaments_predicate(None),
                )
                .limit(1)
            )
        ).one_or_none()
        return None if row is None else CastPicksRow(*row)

    async def battletag(self, session: AsyncSession, auth_user_id: int) -> str | None:
        """The BattleTag linked to an account: the primary one, else a proven one."""
        account = models.SocialAccount
        return await session.scalar(
            sa.select(account.username)
            .join(models.User, models.User.id == account.user_id)
            .where(
                models.User.auth_user_id == auth_user_id,
                account.provider == SocialProvider.BATTLENET,
                # A handle typed by hand may be longer than a BattleTag can be; it must not fail the pick.
                sa.func.length(account.username) <= models.CastState.invite_tag.type.length,
            )
            .order_by(account.is_primary.desc(), account.is_verified.desc(), account.id)
            .limit(1)
        )

    async def crew(self, session: AsyncSession, auth_user_ids: Collection[int]) -> list[CastCrewRow]:
        """These accounts, without the switched-off ones."""
        account = models.AuthUser
        rows = await session.execute(
            sa.select(account.id, account.username, models.User.id, models.User.avatar_url)
            .outerjoin(models.User, models.User.auth_user_id == account.id)
            .where(account.id.in_(auth_user_ids), account.is_active.is_(True))
        )
        return [CastCrewRow(*row) for row in rows]

    async def close_match(self, session: AsyncSession, workspace_id: int, *, at: datetime) -> None:
        await session.execute(
            sa.update(models.CastMatch)
            .where(models.CastMatch.workspace_id == workspace_id, models.CastMatch.ended_at.is_(None))
            .values(ended_at=at)
        )

    async def open_match(
        self,
        session: AsyncSession,
        workspace_id: int,
        *,
        tournament_id: int,
        encounter_id: int,
        at: datetime,
        broadcast_started_at: datetime | None,
    ) -> None:
        """Close the open one first: a workspace has one match on air (partial unique index)."""
        await session.execute(
            insert(models.CastMatch).values(
                workspace_id=workspace_id,
                tournament_id=tournament_id,
                encounter_id=encounter_id,
                started_at=at,
                broadcast_started_at=broadcast_started_at,
            )
        )

    async def start_broadcast(self, session: AsyncSession, workspace_id: int, *, at: datetime) -> None:
        """OBS went live at ``at``: the match on air learns it unless it already knows of a broadcast."""
        match = models.CastMatch
        await session.execute(
            sa.update(match)
            .where(match.workspace_id == workspace_id, match.ended_at.is_(None), match.broadcast_started_at.is_(None))
            .values(broadcast_started_at=at)
        )

    async def aired(self, session: AsyncSession, workspace_id: int, tournament_id: int) -> list[int]:
        """The matches of a tournament this community has shown, by when each first went on air."""
        match = models.CastMatch
        rows = await session.scalars(
            sa.select(match.encounter_id)
            .where(match.workspace_id == workspace_id, match.tournament_id == tournament_id)
            .group_by(match.encounter_id)
            .order_by(sa.func.min(match.started_at), sa.func.min(match.id))
        )
        return list(rows)

    async def add_moment(self, session: AsyncSession, workspace_id: int, *, encounter_id: int, at: datetime) -> None:
        """The caster pressed the button."""
        await session.execute(
            insert(models.CastMoment).values(workspace_id=workspace_id, encounter_id=encounter_id, at=at, kind="caster")
        )

    async def keep_streak(
        self,
        session: AsyncSession,
        workspace_id: int,
        *,
        encounter_id: int,
        streak: str,
        at: datetime,
        player: str,
        kills: int,
    ) -> bool:
        """Store a kill streak, or the kills it has grown by; ``False`` when it is told again and nothing is new."""
        moment = models.CastMoment
        told = insert(moment).values(
            workspace_id=workspace_id,
            encounter_id=encounter_id,
            at=at,
            kind="kills",
            player=player,
            kills=kills,
            streak=streak,
        )
        return (
            await session.scalar(
                told.on_conflict_do_update(
                    index_elements=[moment.encounter_id, moment.streak],
                    set_={"kills": told.excluded.kills, "updated_at": sa.func.now()},
                    where=told.excluded.kills > moment.kills,
                ).returning(moment.id)
            )
        ) is not None
