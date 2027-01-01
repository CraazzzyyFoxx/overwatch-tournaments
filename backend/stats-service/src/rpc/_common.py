"""Shared helpers for the stats-service typed-RPC handlers.

Re-exports ``shared.rpc.common`` — the gateway envelope/param-decoding
plumbing is identical across every typed-RPC service and lives there as the
single source of truth. ``require_discipline``/``optional_discipline``, ``gate_tournament``/``gate_workspace``/
``workspace_visible`` (which wrap ``shared.services.tournament.visibility``) and ``analytics_context`` serve the public statistics reads.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from functools import partial
from typing import Any

from shared.core import http_status as status
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import DISCIPLINES
from shared.division_grid import ladder_grid
from shared.rpc.common import (
    actor,
    dump,
    identity_user_id,
    optional_actor,
    payload,
    q,
    q1,
    q_workspace_id,
    q_workspace_scope,
    qbool,
    require_active,
    require_id,
    require_path_int,
    require_query_int,
    require_superuser,
)
from shared.rpc.common import (
    envelope as _envelope,
)
from shared.services.tournament.visibility import (
    ensure_tournament_viewable,
    ensure_workspace_viewable,
    workspace_viewable,
)
from shared.services.workspace_scope import (
    WorkspaceContext,
    WorkspaceScope,
    require_workspace_scope,
    resolve_workspace_context,
)
from src.core import db

__all__ = (
    "identity_user_id",
    "q",
    "q1",
    "q_workspace_scope",
    "q_workspace_id",
    "qbool",
    "payload",
    "actor",
    "optional_actor",
    "gate_tournament",
    "gate_workspace",
    "workspace_visible",
    "require_active",
    "require_superuser",
    "require_id",
    "require_path_int",
    "require_query_int",
    "dump",
    "require_discipline",
    "optional_discipline",
    "analytics_context",
    "envelope",
    "olap",
)

envelope = partial(_envelope, service="stats")


@asynccontextmanager
async def olap(session: Any) -> AsyncGenerator[Any]:
    """A session of the olap engine (``src.core.db``) for a read's large aggregate, after its checks on ``session``.

    Commits ``session`` first, so the checks' transaction does not hold its pgBouncer server connection idle while the
    aggregate runs. The olap session connects on its first statement: a cache hit never waits for an olap connection.
    """
    await session.commit()
    async with db.olap_session_maker() as olap_session:
        yield olap_session


#: ``?discipline=all`` (old links, an explicit "every game") reads as no parameter (spec §4.1).
_ALL = "all"


def _installed(raw: str) -> str:
    if raw not in DISCIPLINES:
        raise ApiHTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=[ApiExc(code="discipline_not_installed", msg=f"Discipline {raw!r} is not installed")],
        )
    return raw


def require_discipline(data: dict[str, Any], *, in_path: bool = False) -> str:
    """The request's explicit game, from ``?discipline=`` or the route's ``{discipline}`` segment.

    Absent is a 422 and a code no module declares is a 404 ``discipline_not_installed``: a stats read never falls back
    to a default game and never reads another game's facts under a bogus label.
    """
    raw = data.get("discipline") if in_path else q1(data, "discipline", str, None)
    if not isinstance(raw, str) or not raw.strip():
        raise HTTPException(status_code=422, detail="discipline is required")
    return _installed(raw)


def optional_discipline(data: dict[str, Any], *, in_path: bool = False) -> str | None:
    """A list read's optional game (spec §8.1): absent, empty or ``all`` is every game (``None``).

    Any other value must be an installed game: an unknown code is the same 404 ``discipline_not_installed`` as
    :func:`require_discipline`, never every game's rows under a bogus label.
    """
    raw = data.get("discipline") if in_path else q1(data, "discipline", str, None)
    if not isinstance(raw, str) or not raw.strip() or raw == _ALL:
        return None
    return _installed(raw)


async def gate_tournament(session: Any, data: dict[str, Any], tournament_id: int | None) -> None:
    """404 a hidden tournament for an ineligible viewer.

    No-op when ``tournament_id`` is None (a cross-tournament read with no single
    tournament to gate). The route must be AuthOptional so identity reaches here.
    """
    if tournament_id is None:
        return
    await ensure_tournament_viewable(session, optional_actor(data), int(tournament_id))


async def gate_workspace(session: Any, data: dict[str, Any]) -> None:
    """404 ``?workspace_id=`` of a hidden workspace for an ineligible viewer, before any cached read.

    No-op for ``all`` or no workspace: reads about one player leave hidden workspaces out there for everyone. The route
    must be AuthOptional so identity reaches here; without one the viewer is anonymous.
    """
    workspace_id = q_workspace_id(data)
    if workspace_id is not None:
        await ensure_workspace_viewable(session, optional_actor(data), workspace_id)


async def workspace_visible(session: Any, data: dict[str, Any]) -> bool:
    """:func:`gate_workspace` for a list: ``False`` where the list answers empty, like the site's other sections."""
    workspace_id = q_workspace_id(data)
    return workspace_id is None or await workspace_viewable(session, optional_actor(data), workspace_id)


async def analytics_context(session: Any, scope: WorkspaceScope | None, discipline: str | None) -> WorkspaceContext:
    """Workspace context of an analytics read (users overview/stats/catalog/compare, character leaderboard).

    A scoped read resolves its workspace grid as usual. The all-workspaces read never consults a stored grid: its
    divisions are canonical numbers on the game's native ladder (``grid`` is ``None`` without one, or without a game).
    A missing scope still fails closed with 400.
    """
    if require_workspace_scope(scope) is None:
        return WorkspaceContext(id=None, grid=ladder_grid(discipline) if discipline is not None else None)
    return await resolve_workspace_context(session, scope, discipline=discipline)
