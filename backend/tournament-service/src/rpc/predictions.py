"""Podium predictions over typed RPC: a tournament's own, its table, the community's table and the caller's save.

Nulls carry meaning in every body (no points yet, no prediction of one's own), so nothing drops them.
"""

from __future__ import annotations

from typing import Any

from faststream.rabbit.annotations import RabbitMessage

from shared.rpc.identity import rehydrate_user_optional
from shared.rpc.query import build_query_model
from shared.services.tournament.visibility import ensure_tournament_viewable
from src.rpc._helpers import _identity, _payload, _read, _require_id
from src.schemas.prediction import PredictionLeaderboardQueryParams, PredictionWrite
from src.services.prediction import prediction_service


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.tournament.predictions_get")
    async def _get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            viewer, tournament_id = rehydrate_user_optional(data.get("identity")), _require_id(data)
            await ensure_tournament_viewable(session, viewer, tournament_id)
            return await prediction_service.read(session, tournament_id, viewer.id if viewer is not None else None)

        return await _read(logger, op)

    @broker.subscriber("rpc.tournament.predictions_put_mine")
    async def _put_mine(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user, tournament_id = _identity(data), _require_id(data)
            body = PredictionWrite.model_validate(_payload(data))
            await ensure_tournament_viewable(session, user, tournament_id)
            await prediction_service.save(session, tournament_id, user.id, body.team_ids, body.round)
            return await prediction_service.read(session, tournament_id, user.id)

        return await _read(logger, op)

    @broker.subscriber("rpc.tournament.predictions_leaderboard")
    async def _leaderboard(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            tournament_id = _require_id(data)
            params = build_query_model(PredictionLeaderboardQueryParams, data.get("query"))
            await ensure_tournament_viewable(session, rehydrate_user_optional(data.get("identity")), tournament_id)
            return await prediction_service.leaderboard(session, tournament_id, params)

        return await _read(logger, op)

    @broker.subscriber("rpc.tournament.predictions_workspace_leaderboard")
    async def _workspace_leaderboard(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            return await prediction_service.workspace_leaderboard(
                session,
                rehydrate_user_optional(data.get("identity")),
                _require_id(data),
                build_query_model(PredictionLeaderboardQueryParams, data.get("query")),
            )

        return await _read(logger, op)
