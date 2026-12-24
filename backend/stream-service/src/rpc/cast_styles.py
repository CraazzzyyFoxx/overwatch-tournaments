"""Broadcast style subscribers (``rpc.stream.cast_style*``, ``cast_asset*``, ``cast_tournament_style*``).

``cast_current_style`` is what an OBS scene page reads and is open to anyone; everything else is the scene editor and
needs ``cast.style`` in the workspace of the path.
"""

from __future__ import annotations

import base64
import math
from collections.abc import Awaitable, Callable
from typing import Any

from faststream.rabbit import Channel
from faststream.rabbit.annotations import RabbitMessage

from shared.core.errors import ApiExc, ApiHTTPException
from shared.rpc.identity import ensure_workspace_permission
from src.core import db
from src.schemas.cast_style import (
    CastAssetRead,
    CastStyleCreate,
    CastStyleRead,
    CastStyleSummaryRead,
    CastStyleUpdate,
    CastTournamentStyleRead,
    CastTournamentStyleWrite,
)
from src.services.cast_styles import MAX_ASSET_BYTES, cast_styles_service

from . import _common as c

__all__ = ("register",)

#: The longest base64 text that can decode to at most ``MAX_ASSET_BYTES`` bytes.
_MAX_ASSET_B64 = 4 * math.ceil(MAX_ASSET_BYTES / 3)
#: A message carries a whole file, and the container has 256 MB.
_UPLOAD_CHANNEL = Channel(prefetch_count=2)


def _id(value: str) -> int:
    """A query id: anyone may send one, so what the column cannot hold is refused here, not by the database."""
    number = int(value)
    if not 1 <= number < 2**63:
        raise ValueError(value)
    return number


def _editor_workspace(data: dict[str, Any]) -> int:
    """The path's workspace, once the caller proved they may edit its styles."""
    workspace_id = c.require_path_int(data, "workspace_id")
    user = c.actor(data)
    c.require_active(user)
    ensure_workspace_permission(user, workspace_id, "cast", "style")
    return workspace_id


def _file_body(data: dict[str, Any]) -> bytes:
    """``content_b64`` decoded; its length is checked first, so an oversized file never costs its decoded copy."""
    content_b64 = data.get("content_b64") or ""
    if len(content_b64) <= _MAX_ASSET_B64:
        try:
            body = base64.b64decode(content_b64, validate=True)
        except ValueError as exc:  # binascii.Error, or non-ASCII text
            raise ApiHTTPException(
                422, [ApiExc(code="cast_file_invalid", msg="The file did not arrive whole")]
            ) from exc
        if len(body) <= MAX_ASSET_BYTES:
            return body
    limit = MAX_ASSET_BYTES // 1024**2
    raise ApiHTTPException(422, [ApiExc(code="cast_file_too_large", msg=f"A file may take up to {limit} MB")])


async def cast_current_style(session: Any, data: dict[str, Any]) -> CastStyleRead | None:
    workspace_id = c.require_path_int(data, "workspace_id")
    return await cast_styles_service.current(session, workspace_id, c.q1(data, "tournament_id", _id))


async def cast_styles(session: Any, data: dict[str, Any]) -> list[CastStyleSummaryRead]:
    return await cast_styles_service.list_styles(session, _editor_workspace(data))


async def cast_style_create(session: Any, data: dict[str, Any]) -> CastStyleRead:
    workspace_id = _editor_workspace(data)
    body = CastStyleCreate.model_validate(c.payload(data))
    return await cast_styles_service.create_style(session, workspace_id, body)


async def cast_style(session: Any, data: dict[str, Any]) -> CastStyleRead:
    workspace_id = _editor_workspace(data)
    return await cast_styles_service.get_style(session, workspace_id, c.require_path_int(data, "style_id"))


async def cast_style_update(session: Any, data: dict[str, Any]) -> CastStyleRead:
    workspace_id = _editor_workspace(data)
    style_id = c.require_path_int(data, "style_id")
    body = CastStyleUpdate.model_validate(c.payload(data))
    return await cast_styles_service.update_style(session, workspace_id, style_id, body)


async def cast_style_delete(session: Any, data: dict[str, Any]) -> None:
    workspace_id = _editor_workspace(data)
    await cast_styles_service.delete_style(session, workspace_id, c.require_path_int(data, "style_id"))


async def cast_assets(session: Any, data: dict[str, Any]) -> list[CastAssetRead]:
    return await cast_styles_service.list_assets(session, _editor_workspace(data))


async def cast_asset_upload(session: Any, data: dict[str, Any]) -> CastAssetRead:
    workspace_id = _editor_workspace(data)
    return await cast_styles_service.upload_asset(
        session, workspace_id, data=_file_body(data), filename=(data.get("filename") or "").replace("\x00", "").strip()
    )


async def cast_asset_delete(session: Any, data: dict[str, Any]) -> None:
    workspace_id = _editor_workspace(data)
    await cast_styles_service.delete_asset(session, workspace_id, c.require_path_int(data, "asset_id"))


async def cast_tournament_style(session: Any, data: dict[str, Any]) -> CastTournamentStyleRead:
    workspace_id = _editor_workspace(data)
    tournament_id = c.require_path_int(data, "tournament_id")
    return await cast_styles_service.tournament_style(session, workspace_id, tournament_id)


async def cast_tournament_style_set(session: Any, data: dict[str, Any]) -> CastTournamentStyleRead:
    workspace_id = _editor_workspace(data)
    tournament_id = c.require_path_int(data, "tournament_id")
    body = CastTournamentStyleWrite.model_validate(c.payload(data))
    return await cast_styles_service.set_tournament_style(session, workspace_id, tournament_id, body)


def register(broker: Any, logger: Any) -> None:
    def handler(op: Callable[[Any, dict[str, Any]], Awaitable[Any]]) -> Callable[..., Awaitable[dict]]:
        async def _handle(data: dict, msg: RabbitMessage) -> dict:
            return await c.envelope(
                logger, op.__name__, lambda session: op(session, data), session_factory=db.async_session_maker
            )

        # FastStream names a handler after its function: one distinct name per subject.
        _handle.__name__ = f"_{op.__name__}"
        return _handle

    broker.subscriber("rpc.stream.cast_current_style")(handler(cast_current_style))
    broker.subscriber("rpc.stream.cast_styles")(handler(cast_styles))
    broker.subscriber("rpc.stream.cast_style_create")(handler(cast_style_create))
    broker.subscriber("rpc.stream.cast_style")(handler(cast_style))
    broker.subscriber("rpc.stream.cast_style_update")(handler(cast_style_update))
    broker.subscriber("rpc.stream.cast_style_delete")(handler(cast_style_delete))
    broker.subscriber("rpc.stream.cast_assets")(handler(cast_assets))
    broker.subscriber("rpc.stream.cast_asset_upload", channel=_UPLOAD_CHANNEL)(handler(cast_asset_upload))
    broker.subscriber("rpc.stream.cast_asset_delete")(handler(cast_asset_delete))
    broker.subscriber("rpc.stream.cast_tournament_style")(handler(cast_tournament_style))
    broker.subscriber("rpc.stream.cast_tournament_style_set")(handler(cast_tournament_style_set))
