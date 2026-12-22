"""The gateway supplies identity; no caller-provided identity or player overrides for writes."""

import re
from typing import Any

from faststream.rabbit import RabbitMessage

from shared.core.errors import BaseAPIException as HTTPException

from ..core import db
from ..services import recap
from . import _common as c

_SF = db.async_session_maker


def _year(data: dict[str, Any]) -> int:
    if not re.fullmatch(r"2[0-9]{3}", str(data.get("year", ""))):
        raise HTTPException(status_code=422, detail="Invalid year")
    return int(data["year"])


def _scope(data: dict[str, Any]) -> str:
    scope = c.q1(data, "scope", default="all")
    if scope != "all" and not re.fullmatch(r"[1-9][0-9]{0,18}", scope):
        raise HTTPException(status_code=422, detail="Invalid scope")
    return scope


def _kind(data: dict[str, Any]) -> str:
    kind = c.q1(data, "kind")
    if kind not in ("personal", "awards", "duo"):
        raise HTTPException(status_code=422, detail="Invalid card kind")
    return kind


def _user(data: dict[str, Any]):
    user = c.actor(data)
    c.require_active(user)
    return user


def register(broker: Any, logger: Any, *, channel: Any = None) -> None:
    @broker.subscriber("rpc.stats.recap.catalog", channel=channel)
    async def _catalog(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            return await recap.catalog(session, _user(data) if data.get("identity") else None)

        return await c.envelope(logger, "recap.catalog", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.recap.story", channel=channel)
    async def _story(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            pid = c.q1(data, "player_id", int)
            if pid is not None and not 0 < pid < 2**63:
                raise HTTPException(status_code=422, detail="Invalid player_id")
            return await recap.read_story(session, _user(data), _year(data), _scope(data), player_id=pid)

        return await c.envelope(logger, "recap.story", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.recap.community", channel=channel)
    async def _community(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            return await recap.read_story(
                session, _user(data) if data.get("identity") else None, _year(data), _scope(data), community=True
            )

        return await c.envelope(logger, "recap.community", op, session_factory=_SF)

    @broker.subscriber("rpc.stats.recap.publish", channel=channel)
    async def _publish(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            return await recap.publish(session, _user(data), _year(data), _scope(data), _kind(data))

        return await c.envelope(logger, "recap.publish", op, session_factory=_SF.begin)

    @broker.subscriber("rpc.stats.recap.revoke", channel=channel)
    async def _revoke(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            return await recap.revoke(session, _user(data), _year(data), _scope(data), _kind(data))

        return await c.envelope(logger, "recap.revoke", op, session_factory=_SF.begin)

    @broker.subscriber("rpc.stats.recap.card", channel=channel)
    async def _card(data: dict[str, Any], msg: RabbitMessage) -> dict[str, Any]:
        async def op(session):
            token = data.get("token", "")
            if not re.fullmatch(r"[a-zA-Z0-9_-]{32}", token):
                raise HTTPException(status_code=404, detail="Recap not available")
            return await recap.public_card(session, token)

        return await c.envelope(logger, "recap.card", op, session_factory=_SF)
