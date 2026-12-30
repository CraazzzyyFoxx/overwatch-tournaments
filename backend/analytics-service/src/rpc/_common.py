"""Shared helpers for the analytics typed-RPC handlers.

Re-exports ``shared.rpc.common`` — the gateway envelope/param-decoding
plumbing is identical across every typed-RPC service and lives there as the
single source of truth.
"""

from __future__ import annotations

from functools import partial

from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.models.identity.auth_user import AuthUser
from shared.rpc.common import (
    actor,
    dump,
    identity_user_id,
    optional_actor,
    payload,
    q,
    q1,
    qbool,
    require_active,
    require_id,
    require_permission,
    require_query_int,
)
from shared.rpc.common import (
    envelope as _envelope,
)

__all__ = (
    "identity_user_id",
    "q",
    "q1",
    "qbool",
    "payload",
    "actor",
    "optional_actor",
    "require_active",
    "require_permission",
    "require_analytics_update",
    "require_id",
    "require_query_int",
    "dump",
    "envelope",
)

envelope = partial(_envelope, service="analytics")


def require_analytics_update(user: AuthUser, workspace_id: int | None) -> None:
    """``analytics.update`` in the workspace; the global grant when there is none."""
    if workspace_id is not None:
        if not user.has_workspace_permission(workspace_id, "analytics", "update"):
            raise HTTPException(
                status_code=403,
                detail=Refusal(
                    "permission_required",
                    "analytics.update permission required for this workspace.",
                    permission="analytics.update",
                ),
            )
    elif not user.has_permission("analytics", "update"):
        raise HTTPException(
            status_code=403,
            detail=Refusal(
                "permission_required", "analytics.update permission required.", permission="analytics.update"
            ),
        )
