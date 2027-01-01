"""Workspace CRUD via the shared CRUD engine.

Only update + delete go through the engine — both are workspace-scoped
(``workspace.update`` / ``workspace.delete``, resolved from the path id itself).
``create`` is superuser-global with heavy side-effects (slug check, system roles,
owner member, RBAC cache bust) so it stays a bespoke handler in ``src/rpc/workspaces.py``.
Member management is bespoke too.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.errors import BaseAPIException as HTTPException
from shared.rpc.crud import CrudDispatcher, EntityConfig
from shared.services.realtime import DomainEvent, Resource, Scope, emit, resource_generation
from shared.services.user_cache import invalidate_after_commit
from src import schemas
from src.core import db
from src.services.workspace.service import workspaces as workspace_service


async def _ser_workspace(session: AsyncSession, obj: Any) -> Any:
    return schemas.WorkspaceRead.model_validate(obj, from_attributes=True).model_dump(mode="json")


async def _ws_self(session: AsyncSession, obj_id: int) -> int:
    # The workspace IS the entity, so the owning workspace id is the path id.
    return obj_id


async def _svc_update(
    session: AsyncSession, obj_id: int, payload: schemas.WorkspaceUpdate, data: dict[str, Any]
) -> Any:
    workspace = await workspace_service.get_by_id(session, obj_id)
    if not workspace:
        raise HTTPException(status_code=404, detail="Workspace not found")
    update_data = payload.model_dump(exclude_unset=True)
    was_hidden = workspace.is_hidden
    workspace = await workspace_service.update(session, workspace, update_data)
    visibility_changed = workspace.is_hidden != was_hidden
    if visibility_changed:
        # The gateway's cue (ws.TopicRevoker) to re-check who may still watch its tournaments and mixes live.
        await emit(
            session,
            scope=Scope.workspace(obj_id),
            data=DomainEvent(domain="visibility", event_type="workspace.visibility_changed", durable=False),
        )
    await session.commit()
    if visibility_changed:
        # Public statistics leave out a hidden workspace's tournaments, and no tournament write announces the change.
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))
    return workspace


async def _svc_delete(session: AsyncSession, obj_id: int, data: dict[str, Any]) -> None:
    workspace = await workspace_service.get_by_id(session, obj_id)
    if not workspace:
        raise HTTPException(status_code=404, detail="Workspace not found")
    await workspace_service.delete(session, workspace)
    await session.commit()
    # Its tournaments went by cascade: what ``delete_tournament`` emits, for all of them.
    await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_STRUCTURE))


REGISTRY: dict[str, EntityConfig] = {
    "workspace": EntityConfig(
        entity="workspace",
        model=models.Workspace,
        permission_resource="workspace",
        serializer=_ser_workspace,
        update_schema=schemas.WorkspaceUpdate,
        resolve_ws_from_id=_ws_self,
        service_update=_svc_update,
        service_delete=_svc_delete,
        not_found_detail="Workspace not found",
        actions=frozenset({"update", "delete"}),
    ),
}

dispatcher = CrudDispatcher(REGISTRY, db.async_session_maker)
