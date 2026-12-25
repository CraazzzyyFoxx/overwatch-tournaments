"""The site search: players, tournaments, named teams and communities in one read."""

import typing

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.domain.search_text import nick_parts, query_variants, word_parts
from shared.models.identity.auth_user import AuthUser
from shared.services.search import SIMILAR, WordMatch, match_tournaments, match_words, team_has_own_name
from shared.services.tournament.visibility import can_view_workspace_tournaments, visible_tournaments_predicate
from src import schemas

from .user.queries import MIN_SEARCH_LENGTH, UserIdentityQueries
from .user.queries import queries as user_queries
from .workspace.service import workspaces_visible_to

__all__ = ("SearchService", "search_service")

#: Rows of a kind in one answer: with a heading each, all four kinds still fit a short list.
_PLAYERS, _TOURNAMENTS, _TEAMS, _WORKSPACES = 6, 5, 4, 3

RowType = typing.TypeVar("RowType", bound=schemas.SearchRow)


def _word_parts(row: sa.Row[typing.Any], query: str) -> list[str]:
    return word_parts(row.name, query_variants(query)[row.rank % 10])


def _group(
    group: type[schemas.SearchGroup[RowType]],
    rows: typing.Sequence[sa.Row[typing.Any]],
    read: typing.Callable[[sa.Row[typing.Any]], RowType],
) -> schemas.SearchGroup[RowType]:
    if not rows:
        return group()
    return group(rank=rows[0].rank, total=rows[0].total, results=[read(row) for row in rows])


class SearchService:
    def __init__(self, *, users: UserIdentityQueries = user_queries) -> None:
        self.users = users

    async def search(
        self, session: AsyncSession, query: str, *, viewer: AuthUser | None, workspace_id: int | None
    ) -> schemas.SearchRead:
        """Everything ``query`` finds that ``viewer`` may see: on the whole site, or in one community."""
        if len(query.strip()) < MIN_SEARCH_LENGTH:
            return schemas.SearchRead()
        scope = [visible_tournaments_predicate(viewer)]
        if workspace_id is not None:
            hidden = await session.scalar(
                sa.select(models.Workspace.is_hidden).where(models.Workspace.id == workspace_id)
            )
            if not can_view_workspace_tournaments(viewer, workspace_id, bool(hidden)):
                return schemas.SearchRead()
            scope.append(models.Tournament.workspace_id == workspace_id)
        players = await self._players(session, query, workspace_id)
        tournaments = await self._tournaments(session, query, scope)
        teams = await self._teams(session, query, scope)
        workspaces = schemas.SearchGroup[schemas.SearchWorkspace]()
        if workspace_id is None:
            workspaces = await self._workspaces(session, query, viewer)
        similar = players.rank >= SIMILAR
        if similar and (tournaments.total or teams.total or workspaces.total):
            # A nickname that only looks like the query is a guess: it has no place beside a real answer.
            players, similar = schemas.SearchGroup[schemas.SearchPlayer](), False
        return schemas.SearchRead(
            similar=similar, players=players, tournaments=tournaments, teams=teams, workspaces=workspaces
        )

    async def _players(
        self, session: AsyncSession, query: str, workspace_id: int | None
    ) -> schemas.SearchGroup[schemas.SearchPlayer]:
        def read(row: sa.Row[typing.Any]) -> schemas.SearchPlayer:
            return schemas.SearchPlayer(
                id=row.id,
                name=row.name,
                avatar_url=row.avatar_url,
                tournaments_count=row.tournaments_count,
                account=row.provider and schemas.SearchAccount(provider=row.provider, handle=row.handle),
                parts=[row.handle] if row.rank >= SIMILAR else nick_parts(row.handle, row.key),
            )

        rows = await self.users.search(session, query, workspace_id=workspace_id, limit=_PLAYERS)
        return _group(schemas.SearchGroup[schemas.SearchPlayer], rows, read)

    async def _tournaments(
        self, session: AsyncSession, query: str, scope: list[sa.ColumnElement[bool]]
    ) -> schemas.SearchGroup[schemas.SearchTournament]:
        tournament, workspace = models.Tournament, models.Workspace
        match = match_tournaments(query)
        stmt = (
            sa.select(
                tournament.id,
                tournament.name,
                tournament.slug,
                tournament.logo_url,
                tournament.cover_image_url,
                tournament.start_date,
                tournament.end_date,
                workspace.name.label("workspace_name"),
                workspace.icon_url,
            )
            .join(workspace, workspace.id == tournament.workspace_id)
            .where(*scope)
            .order_by(match.rank, tournament.start_date.desc().nulls_last(), tournament.id.desc())
        )

        def read(row: sa.Row[typing.Any]) -> schemas.SearchTournament:
            return schemas.SearchTournament(
                id=row.id,
                name=row.name,
                parts=_word_parts(row, query),
                slug=row.slug,
                logo_url=row.logo_url,
                cover_image_url=row.cover_image_url,
                start_date=row.start_date,
                end_date=row.end_date,
                workspace=schemas.SearchTournamentWorkspace(name=row.workspace_name, icon_url=row.icon_url),
            )

        rows = await self._closest(session, stmt, match, _TOURNAMENTS)
        return _group(schemas.SearchGroup[schemas.SearchTournament], rows, read)

    async def _teams(
        self, session: AsyncSession, query: str, scope: list[sa.ColumnElement[bool]]
    ) -> schemas.SearchGroup[schemas.SearchTeam]:
        team, tournament = models.Team, models.Tournament
        match = match_words(query, team.name)
        stmt = (
            sa.select(
                team.id,
                team.name,
                team.image_url,
                tournament.slug,
                tournament.name.label("tournament_name"),
                tournament.start_date,
                tournament.end_date,
            )
            .join(tournament, tournament.id == team.tournament_id)
            .where(team_has_own_name(), *scope)
            .order_by(match.rank, tournament.start_date.desc().nulls_last(), team.id)
        )

        def read(row: sa.Row[typing.Any]) -> schemas.SearchTeam:
            return schemas.SearchTeam(
                id=row.id,
                name=row.name,
                parts=_word_parts(row, query),
                image_url=row.image_url,
                tournament=schemas.SearchTeamTournament(
                    slug=row.slug, name=row.tournament_name, start_date=row.start_date, end_date=row.end_date
                ),
            )

        rows = await self._closest(session, stmt, match, _TEAMS)
        return _group(schemas.SearchGroup[schemas.SearchTeam], rows, read)

    async def _workspaces(
        self, session: AsyncSession, query: str, viewer: AuthUser | None
    ) -> schemas.SearchGroup[schemas.SearchWorkspace]:
        workspace, tournament = models.Workspace, models.Tournament
        match = match_words(query, workspace.name, workspace.slug)
        tournaments_count = (
            sa.select(sa.func.count(tournament.id))
            .where(tournament.workspace_id == workspace.id, visible_tournaments_predicate(viewer))
            .correlate(workspace)
            .scalar_subquery()
            .label("tournaments_count")
        )
        stmt = (
            sa.select(workspace.id, workspace.name, workspace.slug, workspace.icon_url, tournaments_count)
            .where(*workspaces_visible_to(viewer, "all"))
            .order_by(match.rank, tournaments_count.desc(), workspace.id)
        )

        def read(row: sa.Row[typing.Any]) -> schemas.SearchWorkspace:
            return schemas.SearchWorkspace(
                id=row.id,
                name=row.name,
                parts=_word_parts(row, query),
                slug=row.slug,
                icon_url=row.icon_url,
                tournaments_count=row.tournaments_count,
            )

        rows = await self._closest(session, stmt, match, _WORKSPACES)
        return _group(schemas.SearchGroup[schemas.SearchWorkspace], rows, read)

    @staticmethod
    async def _closest(
        session: AsyncSession, stmt: sa.Select[typing.Any], match: WordMatch, limit: int
    ) -> typing.Sequence[sa.Row[typing.Any]]:
        stmt = stmt.add_columns(match.rank.label("rank"), sa.func.count().over().label("total"))
        return (await session.execute(stmt.where(match.found).limit(limit))).all()


search_service = SearchService()
