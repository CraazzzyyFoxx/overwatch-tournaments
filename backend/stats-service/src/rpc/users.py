"""Public read subscribers for what a player did on the /users/* surface (``rpc.stats.users.*``).

Each handler rebuilds its query-params model via ``build_query_model`` (or
pulls ad-hoc scalars with ``_common.q*``), resolves the WorkspaceContext and
calls one flow. Responses use the default ``exclude_none=False`` serialization.
Every read about one player calls ``_common.gate_workspace`` first: a hidden workspace is its members' alone. The three
overview lists are empty there instead (``_common.workspace_visible``).
The identity reads (directory, search, profile slug) are app-service's ``rpc.app.users.*``.
"""

from __future__ import annotations

import typing
from typing import Any

from faststream.rabbit import RabbitMessage

from shared.core import enums, pagination
from shared.core.errors import BaseAPIException as HTTPException
from shared.rpc.query import build_query_model
from src import schemas
from src.core import db
from src.core.workspace import (
    ALL_WORKSPACES,
    WorkspaceScope,
    get_division_grid,
    require_workspace_scope,
    resolve_workspace_context,
)
from src.rpc import _common as c
from src.services.map.service import maps as map_service
from src.services.user.service import UserService

_SF = db.async_session_maker

_ENCOUNTER_SORT = typing.Literal["id", "name", "closeness", "round", "played_at"]
_MAPS_SORT = typing.Literal["id", "count", "win", "loss", "draw", "winrate", "mode_id", "slug", "name"]
_TEAMMATES_SORT = typing.Literal["id", "name", "winrate", "tournaments"]

MAX_SUB_ROLE_USERS = 200


def _ws_id(data: dict[str, Any]) -> int | None:
    """Fail-closed workspace scope for the ``/users/*`` domain reads.

    Every ``/users/*`` read is workspace-scoped and the frontend always sends
    ``workspace_id``. A missing scope is treated as a bug: returning unfiltered
    rows would span every workspace (cross-tenant leak), so raise 400
    instead of defaulting to ``None``. ``workspace_id=all`` is the public
    opt-in for a deliberate cross-workspace read and resolves to ``None`` —
    the only way this helper returns one.
    """
    return require_workspace_scope(c.q_workspace_scope(data))


def _compare_scope(data: dict[str, Any]) -> WorkspaceScope:
    """Workspace scope for the two compare reads.

    Unlike the rest of ``/users/*``, a missing ``workspace_id`` is the
    cross-workspace read (canonical native-ladder divisions, every workspace's
    tournaments), not a 400. A concrete id scopes the grid AND the population
    to that workspace's tournaments.
    """
    scope = c.q_workspace_scope(data)
    return ALL_WORKSPACES if scope is None else scope


def _stats(data: dict[str, Any]) -> UserService:
    """The user statistics of the request's explicit game (``?discipline=``, required)."""
    return UserService.of(c.require_discipline(data))


def _user_ids(data: dict[str, Any]) -> list[int]:
    """The distinct ``?user_id=`` values of a bulk read, 1 to ``MAX_SUB_ROLE_USERS`` of them."""
    try:
        user_ids = list(dict.fromkeys(int(raw) for raw in c.q(data, "user_id") or ()))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="user_id must be an integer") from exc
    if any(not 0 < user_id < 2**63 for user_id in user_ids):
        raise HTTPException(status_code=422, detail="Invalid user_id")
    if not user_ids or len(user_ids) > MAX_SUB_ROLE_USERS:
        raise HTTPException(status_code=422, detail=f"between 1 and {MAX_SUB_ROLE_USERS} user_id values")
    return user_ids


def _list_game(data: dict[str, Any], *game_bound: str) -> str | None:
    """A list read's optional game; a game-bound filter sent without one is a 422 naming it (spec §8.2)."""
    discipline = c.optional_discipline(data)
    if discipline is None:
        for name in game_bound:
            if c.q(data, name) is not None:
                raise HTTPException(status_code=422, detail=f"{name} requires discipline")
    return discipline


_NO_PLAYERS = schemas.UserOverviewStats(
    total_players=0,
    with_logs_count=0,
    with_logs_pct=0,
    avg_tournaments_per_player=0,
    median_tournaments_per_player=0,
    active_last_30d=0,
    active_last_30d_pct=0,
    flex_count=0,
    flex_declared_count=0,
)


def register(broker: Any, logger: Any, *, channel: Any) -> None:
    @broker.subscriber("rpc.stats.users.overview", channel=channel)
    async def _overview(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = _list_game(data, "role", "divisions")
            qp = build_query_model(schemas.UserOverviewQueryParams, data.get("query"))
            if not await c.workspace_visible(session, data):
                return schemas.UserOverviewResponse(page=qp.page, per_page=qp.per_page, total=0, results=[])
            ws = await c.analytics_context(session, c.q_workspace_scope(data), discipline)
            return await UserService.of(discipline).get_overview(
                session,
                schemas.UserOverviewParams.from_query_params(qp),
                workspace_id=ws.id,
                grid=ws.grid,
                normalizer=ws.normalizer,
            )

        return await c.envelope(logger, "users.overview", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.overview_stats", channel=channel)
    async def _overview_stats(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = _list_game(data, "role", "divisions")
            # The QueryParams model goes straight to the flow (no from_query_params).
            params = build_query_model(schemas.UserOverviewStatsQueryParams, data.get("query"))
            if not await c.workspace_visible(session, data):
                return _NO_PLAYERS
            ws = await c.analytics_context(session, c.q_workspace_scope(data), discipline)
            return await UserService.of(discipline).get_overview_stats(
                session, params, grid=ws.grid, workspace_id=ws.id
            )

        return await c.envelope(logger, "users.overview_stats", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.overview_catalog", channel=channel)
    async def _overview_catalog(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = _list_game(data, "role", "divisions")
            qp = build_query_model(schemas.UserCatalogQueryParams, data.get("query"))
            if not await c.workspace_visible(session, data):
                return schemas.UserCatalogResponse(letters=[], total=0, available_letters=[])
            ws = await c.analytics_context(session, c.q_workspace_scope(data), discipline)
            return await UserService.of(discipline).get_catalog(
                session,
                schemas.UserCatalogParams.from_query_params(qp),
                grid=ws.grid,
                normalizer=ws.normalizer,
                workspace_id=ws.id,
            )

        return await c.envelope(logger, "users.overview_catalog", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.sub_roles", channel=channel)
    async def _sub_roles(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            user_ids = _user_ids(data)
            async with c.olap(session) as olap:
                return await stats.get_sub_roles(olap, user_ids)

        return await c.envelope(logger, "users.sub_roles", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.compare", channel=channel)
    async def _compare(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            await c.gate_workspace(session, data)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            ws = await c.analytics_context(session, _compare_scope(data), stats.discipline)
            qp = build_query_model(schemas.UserCompareQueryParams, data.get("query"))
            async with c.olap(session) as olap:
                return await stats.get_compare_cached(
                    olap,
                    c.require_id(data),
                    schemas.UserCompareParams.from_query_params(qp),
                    grid=ws.grid,
                    workspace_id=ws.id,
                )

        return await c.envelope(logger, "users.compare", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.compare_characters", channel=channel)
    async def _compare_characters(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            await c.gate_workspace(session, data)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            ws = await c.analytics_context(session, _compare_scope(data), stats.discipline)
            qp = build_query_model(schemas.UserCharacterCompareQueryParams, data.get("query"))
            async with c.olap(session) as olap:
                return await stats.get_hero_compare_cached(
                    olap,
                    c.require_id(data),
                    schemas.UserCharacterCompareParams.from_query_params(qp),
                    grid=ws.grid,
                    workspace_id=ws.id,
                )

        return await c.envelope(logger, "users.compare_characters", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.get_profile", channel=channel)
    async def _get_profile(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = c.optional_discipline(data)
            await c.gate_workspace(session, data)
            ws = await resolve_workspace_context(session, c.q_workspace_scope(data), discipline=discipline)
            # ``ws.normalizer`` is the one ``_roles_on_game_grid`` would otherwise rebuild (same workspace and game).
            return await UserService.of(discipline).get_profile(
                session, c.require_id(data), workspace_id=ws.id, grid=ws.grid, normalizer=ws.normalizer
            )

        return await c.envelope(logger, "users.get_profile", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.draft_card", channel=channel)
    async def _draft_card(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            # Draft card is a workspace tool (roster drafting), not a public
            # cross-workspace read: ``workspace_id=all`` has no meaning here.
            workspace_id = _ws_id(data)
            if workspace_id is None:
                raise HTTPException(status_code=400, detail="workspace_id=all is not supported for the draft card")
            await c.gate_workspace(session, data)
            return await stats.get_draft_card(session, c.require_id(data), workspace_id=workspace_id)

        return await c.envelope(logger, "users.draft_card", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.tournaments", channel=channel)
    async def _tournaments(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            # Optional game (spec §6.6, §8.1): absent or "all" lists every game's tournaments, each naming its own.
            discipline = c.optional_discipline(data)
            stats = UserService.of(discipline)
            await c.gate_workspace(session, data)
            ws = await resolve_workspace_context(session, c.q_workspace_scope(data), discipline=discipline)
            return await stats.get_tournaments(session, c.require_id(data), workspace_id=ws.id, grid=ws.grid)

        return await c.envelope(logger, "users.tournaments", op, session_factory=_SF)

    # The three per-tournament reads are owner-scoped: the tournament's own game, never a browsing choice.
    @broker.subscriber("rpc.stats.users.tournament", channel=channel)
    async def _tournament(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            tournament_id = c.require_path_int(data, "tournament_id")
            await c.gate_tournament(session, data, tournament_id)
            stats = await UserService.for_tournament(session, tournament_id)
            grid = await get_division_grid(session, None, tournament_id)
            return await stats.get_tournament_with_stats(session, c.require_id(data), tournament_id, grid=grid)

        return await c.envelope(logger, "users.tournament", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.tournament_encounters", channel=channel)
    async def _tournament_encounters(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            tournament_id = c.require_path_int(data, "tournament_id")
            await c.gate_tournament(session, data, tournament_id)
            stats = await UserService.for_tournament(session, tournament_id)
            return await stats.get_tournament_encounters(session, c.require_id(data), tournament_id)

        return await c.envelope(logger, "users.tournament_encounters", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.tournament_leaderboard", channel=channel)
    async def _tournament_leaderboard(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            # Scoped by tournament_id (a tournament belongs to exactly one
            # workspace and game), mirroring rpc.stats.users.tournament — no separate
            # workspace_id is needed. The route's user id (data["id"]) is only
            # the viewing context and is intentionally unused here.
            tournament_id = c.require_path_int(data, "tournament_id")
            await c.gate_tournament(session, data, tournament_id)
            raw_stat = c.q1(data, "stat", str, None)
            if not raw_stat:
                raise HTTPException(status_code=422, detail="stat query parameter is required")
            try:
                stat = enums.LogStatsName(raw_stat)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"invalid stat value: {raw_stat}") from exc
            stats = await UserService.for_tournament(session, tournament_id)
            return await stats.get_tournament_leaderboard(session, tournament_id, stat)

        return await c.envelope(logger, "users.tournament_leaderboard", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.maps", channel=channel)
    async def _maps(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = c.require_discipline(data)
            await c.gate_workspace(session, data)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            qp = build_query_model(schemas.UserMapsSearchQueryParams[_MAPS_SORT], data.get("query"))
            return await map_service.get_top_user(
                session,
                c.require_id(data),
                schemas.UserMapsSearchParams.from_query_params(qp),
                discipline=discipline,
                workspace_id=_ws_id(data),
            )

        return await c.envelope(logger, "users.maps", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.maps_summary", channel=channel)
    async def _maps_summary(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = c.require_discipline(data)
            await c.gate_workspace(session, data)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            qp = build_query_model(schemas.UserMapsSearchQueryParams[_MAPS_SORT], data.get("query"))
            return await map_service.get_top_user_summary(
                session,
                c.require_id(data),
                schemas.UserMapsSearchParams.from_query_params(qp),
                discipline=discipline,
                workspace_id=_ws_id(data),
            )

        return await c.envelope(logger, "users.maps_summary", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.encounters", channel=channel)
    async def _encounters(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            # Optional game (spec §6.6, §8.1): absent or "all" lists every game's encounters, each naming its own.
            discipline = c.optional_discipline(data)
            mvp1 = c.q1(data, "mvp1", c.qbool, False)
            if mvp1 and discipline is None:
                # MVP placement is ranked on one game's facts.
                raise HTTPException(status_code=422, detail="mvp1 requires discipline")
            await c.gate_workspace(session, data)
            stats = UserService.of(discipline)
            qp = build_query_model(pagination.PaginationSortQueryParams[_ENCOUNTER_SORT], data.get("query"))
            return await stats.get_encounters_by_user(
                session,
                c.require_id(data),
                pagination.PaginationSortParams.from_query_params(qp),
                workspace_id=_ws_id(data),
                result_filter=c.q1(data, "result", str, None),
                stage=c.q1(data, "stage", str, None),
                mvp1=mvp1,
                has_logs=c.q1(data, "has_logs", c.qbool, None),
                opponent=c.q1(data, "opponent", str, None),
            )

        return await c.envelope(logger, "users.encounters", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.matches_summary", channel=channel)
    async def _matches_summary(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            await c.gate_workspace(session, data)
            return await stats.get_matches_summary(session, c.require_id(data), workspace_id=_ws_id(data))

        return await c.envelope(logger, "users.matches_summary", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.characters", channel=channel)
    async def _characters(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            stats = _stats(data)
            await c.gate_workspace(session, data)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            qp = build_query_model(pagination.PaginationQueryParams, data.get("query"))
            raw_stats = c.q(data, "stats") or []
            try:
                codes = [enums.LogStatsName(s) for s in raw_stats]
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=f"invalid stats value: {exc}") from exc
            async with c.olap(session) as olap:
                return await stats.get_heroes(
                    olap,
                    c.require_id(data),
                    pagination.PaginationParams.from_query_params(qp),
                    codes,
                    tournament_id=c.q1(data, "tournament_id", int),
                    workspace_id=_ws_id(data),
                )

        return await c.envelope(logger, "users.characters", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.teammates", channel=channel)
    async def _teammates(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            await c.gate_workspace(session, data)
            qp = build_query_model(pagination.PaginationSortQueryParams[_TEAMMATES_SORT], data.get("query"))
            return await _stats(data).get_best_teammates(
                session,
                c.require_id(data),
                pagination.PaginationSortParams.from_query_params(qp),
                workspace_id=_ws_id(data),
            )

        return await c.envelope(logger, "users.teammates", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.users.rivals", channel=channel)
    async def _rivals(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            await c.gate_workspace(session, data)
            qp = build_query_model(schemas.UserRivalsQueryParams, data.get("query"))
            return await _stats(data).get_rivals(session, c.require_id(data), limit=qp.limit, workspace_id=_ws_id(data))

        return await c.envelope(logger, "users.rivals", op, session_factory=_SF)
