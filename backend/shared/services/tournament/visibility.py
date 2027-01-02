"""Single source of truth for hidden-tournament authorization.

A hidden tournament — and all its nested data — is visible only to workspace
admins (``AuthUser.is_workspace_admin``, superuser included) and to logged-in
users on the tournament's preview allowlist. Everyone else must never see it:
it is filtered out of listings and every direct read returns **404** (not 403,
to avoid disclosing existence).

A tournament is ALSO gated when its owning ``Workspace.is_hidden`` is set, even
if the tournament's own ``is_hidden`` is False -- an org that hides itself hides
its ordinary tournaments too. This is a deliberately DIFFERENT, wider rule
(``can_view_workspace_tournaments``): any workspace member (or superuser), not
just admins+allowlist -- consistent with how a hidden workspace is still listed
to its own members (``WorkspaceService.get_all``). The two gates are
independent and both must pass; neither is a special case of the other.

Every tournament-scoped read across tournament-service AND app-service routes
through this module.

Cache note: public read serializers are cashews-cached WITHOUT the viewer.
``assert_tournament_viewable`` / ``ensure_tournament_viewable`` read the
tournament fresh (uncached) and must be called BEFORE any cached read, so an
ineligible viewer is rejected before the shared cache is consulted.

Reads about PLAYERS (one, or a list of them) span tournaments and are cached
without the viewer too, so they never filter by viewer: ``community_scope`` leaves
hidden workspaces out of the all-communities scope for everyone, and a read scoped
to one workspace is gated first: a player's by ``ensure_workspace_viewable`` (404),
a list by ``workspace_viewable`` (an empty list). In either scope
``community_history_scope`` leaves hidden tournaments (previews and scrim containers)
out for everyone, organizers and the player included: they read one by its id, behind
``ensure_tournament_viewable``. Showing or hiding a tournament emits
``tournament.structure``, which misses all of these caches
(``shared.services.user_cache.TOURNAMENT_DATA``).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.encounter.encounter import Encounter
from shared.models.identity.auth_user import AuthUser
from shared.models.tenancy.workspace import Workspace
from shared.models.tournament.preview_access import TournamentPreviewAccess
from shared.models.tournament.tournament import Tournament
from shared.services.scrim_scope import is_scrim_container

__all__ = (
    "load_preview_user_ids",
    "can_view_tournament",
    "can_view_workspace_tournaments",
    "assert_tournament_viewable",
    "ensure_tournament_viewable",
    "ensure_workspace_viewable",
    "workspace_viewable",
    "visible_facts_scope",
    "admin_visible_workspace_ids",
    "community_history_scope",
    "community_scope",
    "community_tournament_ids_subquery",
    "outside_hidden_tournaments",
    "visible_tournaments_predicate",
    "visible_tournament_ids_subquery",
    "completed_encounters_clauses",
)


async def load_preview_user_ids(session: AsyncSession, tournament_id: int) -> set[int]:
    """Auth-user ids on a tournament's preview allowlist."""
    rows = await session.execute(
        sa.select(TournamentPreviewAccess.auth_user_id).where(TournamentPreviewAccess.tournament_id == tournament_id)
    )
    return {int(r) for r in rows.scalars().all()}


def can_view_tournament(user: AuthUser | None, tournament: Tournament, preview_user_ids: set[int]) -> bool:
    """Pure predicate: may ``user`` (possibly anonymous) see ``tournament``?

    Only the tournament's OWN ``is_hidden`` flag -- the workspace-cascade
    dimension is a separate, independent gate: ``can_view_workspace_tournaments``.
    """
    if not tournament.is_hidden:
        return True
    if user is None:
        return False
    if user.is_workspace_admin(tournament.workspace_id):
        return True
    return int(user.id) in preview_user_ids


def can_view_workspace_tournaments(user: AuthUser | None, workspace_id: int, workspace_is_hidden: bool) -> bool:
    """Pure predicate for the workspace-cascade dimension (see module docstring).

    Independent from ``can_view_tournament``: a tournament hidden only because
    its OWN workspace is hidden was never itself marked hidden by an admin, so
    the narrower admin+allowlist rule doesn't apply here -- any member (or
    superuser) of the workspace sees it, matching ``WorkspaceService.get_all``.
    """
    if not workspace_is_hidden:
        return True
    if user is None:
        return False
    return user.is_superuser or workspace_id in user.get_workspace_ids()


async def assert_tournament_viewable(session: AsyncSession, user: AuthUser | None, tournament_id: int) -> Tournament:
    """Load a tournament and gate it, returning it when viewable.

    Raises ``HTTPException(404)`` when the viewer may not see it — including when
    it does not exist — so a hidden tournament and a missing one are
    indistinguishable to outsiders.

    One hidden tournament is READ by a wider audience than it is LISTED to: a
    workspace's scrim container. A scrim room is shared by link between two
    captains and watched by their teammates, none of whom are workspace admins,
    and the allowlist cannot solve it: a room's opponent must be able to READ the
    room before claiming a side, and it is the claim that would have added them.
    So for a scrim container, membership of the owning workspace is enough.

    This is deliberately narrower than "any hidden tournament". A hidden PREVIEW
    tournament is an unpublished real one, and leaking it to every member is
    exactly what preview mode exists to prevent — that keeps the admin/allowlist
    rule. Workspace membership is also what the realtime gate treats as the
    insider signal for spectating a hidden tournament
    (``gateway/internal/acl/acl.go:allowSpectate``).

    The token is an address, not a security boundary: any member of the workspace
    can reach a scrim room, and ``visible_tournaments_predicate`` still keeps the
    container out of every listing.
    """
    tournament = await session.scalar(
        sa.select(Tournament).options(joinedload(Tournament.workspace)).where(Tournament.id == tournament_id)
    )
    if tournament is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tournament not found")
    await _gate(session, user, tournament, workspace_is_hidden=tournament.workspace.is_hidden)
    return tournament


async def ensure_tournament_viewable(
    session: AsyncSession, user: AuthUser | None, tournament_id: int, *, detail: str = "Tournament not found"
) -> None:
    """``assert_tournament_viewable`` for callers that only need the verdict.

    Same gate, same 404s, but ONE column-only SELECT instead of the full ORM
    load: ``Tournament`` and ``Workspace`` carry ``selectin`` relationships
    (phase schedule, division grids and their tiers), so loading the entity costs
    five extra round-trips that a gate-only read throws away.

    ``detail``: as in ``ensure_workspace_viewable``.
    """
    row = (
        await session.execute(
            sa.select(
                Tournament.id,
                Tournament.workspace_id,
                Tournament.is_hidden,
                Workspace.is_hidden.label("workspace_is_hidden"),
            )
            .join(Workspace, Workspace.id == Tournament.workspace_id)
            .where(Tournament.id == tournament_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
    await _gate(session, user, row, workspace_is_hidden=row.workspace_is_hidden, detail=detail)


async def workspace_viewable(session: AsyncSession, user: AuthUser | None, workspace_id: int) -> bool:
    """May ``user`` read what ``workspace_id`` holds? A missing workspace answers like a hidden one: no."""
    hidden = await session.scalar(sa.select(Workspace.is_hidden).where(Workspace.id == workspace_id))
    return hidden is not None and can_view_workspace_tournaments(user, workspace_id, hidden)


async def ensure_workspace_viewable(
    session: AsyncSession, user: AuthUser | None, workspace_id: int, *, detail: str = "Workspace not found"
) -> None:
    """404 unless ``user`` may read what ``workspace_id`` holds; a missing workspace gets the same 404.

    A read by the id of something the workspace owns (a mix, its match) passes the ``detail`` of a missing one: ids run
    in sequence, and another wording would tell which of them a hidden workspace holds.
    """
    if not await workspace_viewable(session, user, workspace_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


async def _gate(
    session: AsyncSession,
    user: AuthUser | None,
    tournament: Tournament | sa.Row,
    *,
    workspace_is_hidden: bool,
    detail: str = "Tournament not found",
) -> None:
    """Raise 404 unless ``user`` may see ``tournament``. Reads only ``id``,
    ``workspace_id`` and ``is_hidden``, so a column row serves as well as the
    entity."""
    if not can_view_workspace_tournaments(user, tournament.workspace_id, workspace_is_hidden):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
    if not tournament.is_hidden:
        return

    if user is not None and await is_scrim_container(session, tournament.id):
        if user.is_superuser or tournament.workspace_id in user.get_workspace_ids():
            return

    preview_user_ids: set[int] = set()
    # Only the allowlist lookup is conditional; admins/superusers short-circuit
    # without the extra query.
    if user is not None and not user.is_workspace_admin(tournament.workspace_id):
        preview_user_ids = await load_preview_user_ids(session, tournament.id)
    if not can_view_tournament(user, tournament, preview_user_ids):  # type: ignore[arg-type]
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def admin_visible_workspace_ids(user: AuthUser) -> list[int]:
    """Workspaces (from the JWT RBAC cache) where the user is a workspace admin."""
    return [ws for ws in user.get_workspace_ids() if user.is_workspace_admin(ws)]


def _outside_hidden_workspaces(
    workspace_id_column: sa.ColumnElement[int], member_workspace_ids: Sequence[int] = ()
) -> sa.ColumnElement[bool]:
    """The row's workspace is not hidden, or is one of ``member_workspace_ids``."""
    hidden_workspaces = sa.select(Workspace.id).where(Workspace.is_hidden.is_(True))
    if member_workspace_ids:
        hidden_workspaces = hidden_workspaces.where(Workspace.id.notin_(member_workspace_ids))
    # An array, not NOT IN (subquery): PostgreSQL 19 plans that as an anti join it expects to return one row, and the
    # nested loops it then picks turn a 0.3 s statistics read into 44 s.
    return workspace_id_column != sa.all_(sa.func.array(hidden_workspaces.scalar_subquery()))


def outside_hidden_tournaments(tournament_id_column: sa.ColumnElement[int | None]) -> sa.ColumnElement[bool]:
    """The row is not of a hidden tournament. One of no tournament at all (NULL, no id is 0) stays: a mix's."""
    hidden_tournaments = sa.select(Tournament.id).where(Tournament.is_hidden.is_(True))
    # An array for the reason above: a filter on the scan, which leaves the plan around it alone.
    return sa.func.coalesce(tournament_id_column, 0) != sa.all_(sa.func.array(hidden_tournaments.scalar_subquery()))


def community_scope(
    workspace_id_column: sa.ColumnElement[int], workspace_id: int | None, tournament_id: int | None = None
) -> sa.ColumnElement[bool]:
    """The rows a read about players covers, by the workspace that owns them (see the cache note above).

    One workspace's when ``workspace_id`` is given, else every workspace's that is not hidden. A read of one
    ``tournament_id`` is not the all-communities scope: ``ensure_tournament_viewable`` decides it. The caller gates
    both ids and filters by the tournament itself. Rows that belong to a tournament need
    :func:`community_history_scope`: this one alone lets hidden tournaments through.
    """
    if workspace_id is not None:
        return workspace_id_column == workspace_id
    if tournament_id is not None:
        return sa.true()
    return _outside_hidden_workspaces(workspace_id_column)


def community_history_scope(
    workspace_id_column: sa.ColumnElement[int],
    tournament_id_column: sa.ColumnElement[int | None],
    workspace_id: int | None,
    tournament_id: int | None = None,
) -> sa.ColumnElement[bool]:
    """``community_scope`` of rows that belong to tournaments, without the hidden tournaments' (see the cache note
    above). A read of one ``tournament_id`` keeps them: its gate decided."""
    scope = community_scope(workspace_id_column, workspace_id, tournament_id)
    return scope if tournament_id is not None else sa.and_(scope, outside_hidden_tournaments(tournament_id_column))


def visible_facts_scope(
    workspace_id_column: sa.ColumnElement[int],
    tournament_id_column: sa.ColumnElement[int | None],
    workspace_id: int | None,
) -> sa.ColumnElement[bool]:
    """The rows that may qualify a player for a list: every workspace's that is not hidden, and those of the list's own
    ``workspace_id``, which the caller gates; never a hidden tournament's. A filter may match a member of one visible
    workspace by another's rows."""
    return sa.and_(
        _outside_hidden_workspaces(workspace_id_column, () if workspace_id is None else (workspace_id,)),
        outside_hidden_tournaments(tournament_id_column),
    )


def community_tournament_ids_subquery(workspace_id: int | None) -> sa.Select[tuple[int]]:
    """Ids of the tournaments of ``community_scope`` that are not hidden themselves."""
    return sa.select(Tournament.id).where(
        Tournament.is_hidden.is_(False), community_scope(Tournament.workspace_id, workspace_id)
    )


def visible_tournaments_predicate(user: AuthUser | None) -> sa.ColumnElement[bool]:
    """SQL predicate for list filtering. Apply to BOTH the page and count query.

    - anonymous: only non-hidden tournaments, excluding every hidden workspace.
    - superuser: everything (``sa.true()``).
    - logged-in: (non-hidden OR in an admin workspace OR on the preview
      allowlist) AND NOT in a hidden workspace the viewer isn't a member of.

    The two dimensions are independent (see module docstring): a tournament in
    an admin's own hidden workspace still needs the tournament-hidden OR-clause
    to pass on its own merits, but the workspace-hidden AND-clause only needs
    membership, not admin rights.
    """
    if user is not None and user.is_superuser:
        return sa.true()
    clauses: list[sa.ColumnElement[bool]] = [Tournament.is_hidden.is_(False)]
    if user is not None:
        admin_ws = admin_visible_workspace_ids(user)
        if admin_ws:
            clauses.append(Tournament.workspace_id.in_(admin_ws))
        clauses.append(
            Tournament.id.in_(
                sa.select(TournamentPreviewAccess.tournament_id).where(
                    TournamentPreviewAccess.auth_user_id == int(user.id)
                )
            )
        )
    # Avoid the SQLAlchemy single-element or_() deprecation warning (anonymous
    # viewers produce exactly one clause).
    tournament_visible = clauses[0] if len(clauses) == 1 else sa.or_(*clauses)

    member_workspace_ids = user.get_workspace_ids() if user is not None else []
    return sa.and_(tournament_visible, _outside_hidden_workspaces(Tournament.workspace_id, member_workspace_ids))


def visible_tournament_ids_subquery(user: AuthUser | None):
    """A scalar SELECT of tournament ids the viewer may see.

    For filtering any table that carries a ``tournament_id`` (encounters,
    matches, teams, stats) WITHOUT joining ``Tournament`` into the outer query:
    ``.where(Model.tournament_id.in_(visible_tournament_ids_subquery(user)))``.

    Pass ``user=None`` for viewer-agnostic public aggregates — it reduces to
    "every non-hidden tournament", excluding all hidden ones.
    """
    return sa.select(Tournament.id).where(visible_tournaments_predicate(user))


def completed_encounters_clauses() -> tuple[sa.ColumnElement[bool], ...]:
    """WHERE clauses of the public "completed encounters" count: every decided duel of a tournament an anonymous
    viewer may see, leagues included.

    One definition for every page that states the number (``/encounters``' hero, the ``/statistics`` figure), so
    they never disagree. Duels only, like every encounter list (a lobby has its own read). Callers add their own
    scope (workspace, game) on top.
    """
    return (
        Encounter.status == enums.EncounterStatus.COMPLETED,
        Encounter.slot_count == 2,
        Encounter.tournament_id.in_(visible_tournament_ids_subquery(None)),
    )
