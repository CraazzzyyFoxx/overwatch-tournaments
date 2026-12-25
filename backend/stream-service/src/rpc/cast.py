"""The community's broadcast: ``rpc.stream.cast_state``, ``cast_obs``, ``cast_control``, ``cast_update``,
``cast_invite``, ``cast_live``.

Serve ``GET /api/v1/streams/cast/{workspace_id}``, ``POST …/obs``, ``GET …/control``, ``PATCH …/control``,
``GET …/matches/{encounter_id}/invite`` and ``POST …/matches/{encounter_id}/live``. The first two are anonymous: scene pages run inside OBS, where nobody is signed in.
"""

from __future__ import annotations

from typing import Any

from faststream.rabbit.annotations import RabbitMessage
from redis.asyncio import Redis

from shared.models.identity.auth_user import AuthUser
from shared.rpc.identity import ensure_workspace_permission
from src.core import db
from src.core.clients import realtime_redis
from src.schemas.cast import (
    CastControlRead,
    CastInviteRead,
    CastLiveReport,
    CastObsReport,
    CastStateRead,
    CastUpdate,
)
from src.services.cast import cast_service
from src.services.cast_live import cast_live_service

from . import _common as c

__all__ = ("cast_control", "cast_invite", "cast_live", "cast_obs", "cast_state", "cast_update", "register")


def _caster(data: dict[str, Any]) -> tuple[AuthUser, int]:
    workspace_id = c.require_path_int(data, "workspace_id")
    user = c.actor(data)
    c.require_active(user)
    ensure_workspace_permission(user, workspace_id, "cast", "control")
    return user, workspace_id


async def cast_state(session: Any, data: dict[str, Any]) -> CastStateRead:
    return await cast_service.state(session, c.require_path_int(data, "workspace_id"))


async def cast_obs(session: Any, redis: Redis, data: dict[str, Any]) -> None:
    workspace_id = c.require_path_int(data, "workspace_id")
    await cast_service.report_obs(session, redis, workspace_id, CastObsReport.model_validate(c.payload(data)))


async def cast_control(session: Any, redis: Redis, data: dict[str, Any]) -> CastControlRead:
    _, workspace_id = _caster(data)
    return await cast_service.control(session, redis, workspace_id)


async def cast_update(session: Any, redis: Redis, data: dict[str, Any]) -> CastStateRead:
    user, workspace_id = _caster(data)
    return await cast_service.update(session, redis, user, workspace_id, CastUpdate.model_validate(c.payload(data)))


async def cast_invite(session: Any, data: dict[str, Any]) -> CastInviteRead:
    workspace_id = c.require_path_int(data, "workspace_id")
    user = c.actor(data)
    c.require_active(user)
    return await cast_service.invite(session, user, workspace_id, c.require_path_int(data, "encounter_id"))


async def cast_live(session: Any, redis: Redis, data: dict[str, Any]) -> None:
    workspace_id = c.require_path_int(data, "workspace_id")
    encounter_id = c.require_path_int(data, "encounter_id")
    user = c.actor(data)
    c.require_active(user)
    report = CastLiveReport.model_validate(c.payload(data))
    await cast_live_service.report(session, redis, user, workspace_id, encounter_id, report)


def register(broker: Any, logger: Any) -> None:
    sf = db.async_session_maker

    @broker.subscriber("rpc.stream.cast_state")
    async def _cast_state(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await cast_state(session, data)

        return await c.envelope(logger, "cast_state", op, session_factory=sf)

    @broker.subscriber("rpc.stream.cast_obs")
    async def _cast_obs(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            await cast_obs(session, realtime_redis, data)

        return await c.envelope(logger, "cast_obs", op, session_factory=sf)

    @broker.subscriber("rpc.stream.cast_control")
    async def _cast_control(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await cast_control(session, realtime_redis, data)

        return await c.envelope(logger, "cast_control", op, session_factory=sf)

    @broker.subscriber("rpc.stream.cast_update")
    async def _cast_update(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await cast_update(session, realtime_redis, data)

        return await c.envelope(logger, "cast_update", op, session_factory=sf)

    @broker.subscriber("rpc.stream.cast_invite")
    async def _cast_invite(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await cast_invite(session, data)

        return await c.envelope(logger, "cast_invite", op, session_factory=sf)

    @broker.subscriber("rpc.stream.cast_live")
    async def _cast_live(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            await cast_live(session, realtime_redis, data)

        return await c.envelope(logger, "cast_live", op, session_factory=sf)
