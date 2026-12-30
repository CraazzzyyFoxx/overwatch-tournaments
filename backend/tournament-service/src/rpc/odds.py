"""A tournament's title odds over typed RPC."""

from __future__ import annotations

from typing import Any

from faststream.rabbit.annotations import RabbitMessage

from shared.rpc.identity import rehydrate_user_optional
from shared.services.tournament.visibility import ensure_tournament_viewable
from src.rpc._helpers import _read, _require_id
from src.services.odds import odds_service


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.tournament.odds_get")
    async def _get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            tournament_id = _require_id(data)
            # One snapshot: read in turn, the two predictions could both look closed while one was open all along.
            await session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
            await ensure_tournament_viewable(session, rehydrate_user_optional(data.get("identity")), tournament_id)
            return await odds_service.read(session, tournament_id)

        return await _read(logger, op)
