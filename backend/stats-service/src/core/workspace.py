"""Workspace filtering utilities for SQLAlchemy queries.

Re-exports ``shared.services.workspace_scope``.

Usage (need grid/normalizer), from typed-RPC read handlers:
    from src.core.workspace import resolve_workspace_context

    ws = await resolve_workspace_context(session, workspace_id, discipline=discipline)  # no game: grid is None
    return await flow(..., workspace_id=ws.id, grid=ws.grid, normalizer=ws.normalizer)

Reads about one player filter with ``shared.services.tournament.visibility.community_history_scope``, which leaves
hidden workspaces out of the all-workspaces read and hidden tournaments out of every one. Other usage in services:
    # For queries that don't already join Tournament
    query = apply_workspace_filter(query, workspace_id, root=models.Encounter)
"""

from shared.services.workspace_scope import (
    ALL_WORKSPACES,
    WorkspaceContext,
    WorkspaceScope,
    apply_workspace_filter,
    get_division_grid,
    get_division_grid_version,
    require_workspace_scope,
    resolve_workspace_context,
)

__all__ = (
    "ALL_WORKSPACES",
    "WorkspaceScope",
    "require_workspace_scope",
    "WorkspaceContext",
    "resolve_workspace_context",
    "apply_workspace_filter",
    "get_division_grid",
    "get_division_grid_version",
)
