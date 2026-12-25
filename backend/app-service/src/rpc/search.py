"""The site search: one read for everything the search box finds."""

from __future__ import annotations

from typing import Any

from faststream.rabbit import RabbitMessage

from src.core import db
from src.rpc import _common as c
from src.services.search import search_service

_SF = db.async_session_maker


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.app.search")
    async def _search(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await search_service.search(
                session,
                c.q1(data, "query", str, ""),
                viewer=c.optional_actor(data),
                workspace_id=c.q_workspace_id(data),
            )

        return await c.envelope(logger, "search", op, session_factory=_SF)
