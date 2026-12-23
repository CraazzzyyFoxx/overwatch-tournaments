"""Tournament sponsor logo upload/delete and sponsor delete over typed RPC.

Same shape as ``src/rpc/team_binary.py``: base64 body on the wire, no open
transaction while S3 is called, and files removed only after the row that stops
pointing at them has committed. Deleting a sponsor lives here rather than in the
generic CRUD engine because it takes the logo's files with it.

A sponsor is part of its tournament's settings, so every subject needs
``tournament.update`` on the tournament's workspace, as the cover and the logo do.
"""

from __future__ import annotations

from typing import Any

from faststream.rabbit.annotations import RabbitMessage

from shared.clients.s3 import delete_old_avatar, upload_avatar
from shared.core.errors import BaseAPIException as HTTPException
from shared.rpc.identity import ensure_workspace_permission
from shared.services.audit import record_admin_audit
from src import schemas
from src.core import auth
from src.rpc._helpers import _dump, _identity, _require_id, _run
from src.rpc._s3 import decode_image_b64, get_s3
from src.services.admin.tournament_sponsor import tournament_sponsor_service


async def _gate(session: Any, data: dict[str, Any]) -> tuple[Any, int, int]:
    """The actor, the sponsor and the workspace ``tournament.update`` was checked in; ends the lookup's transaction."""
    user = _identity(data)
    sponsor_id = _require_id(data)
    ws_id = await auth.get_tournament_sponsor_workspace_id(session, sponsor_id)
    ensure_workspace_permission(user, ws_id, "tournament", "update")
    await session.commit()
    return user, sponsor_id, ws_id


def _read(sponsor: Any) -> Any:
    return _dump(schemas.TournamentSponsorRead.model_validate(sponsor, from_attributes=True))


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.tournament.sponsors.logo_upload")
    async def _logo_upload(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user, sponsor_id, ws_id = await _gate(session, data)
            s3 = await get_s3()
            result = await upload_avatar(
                s3,
                entity_type="tournament_sponsors",
                entity_id=sponsor_id,
                file_data=decode_image_b64(data),
                content_type=data.get("content_type", ""),
            )
            if not result.success:
                raise HTTPException(status_code=400, detail=result.error)
            # ``set_logo`` commits, so the row goes on the session first.
            await record_admin_audit(
                session,
                action="tournament_sponsor.logo_set",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament_sponsor",
                entity_id=sponsor_id,
                after={"logo_url": result.public_url, "content_type": data.get("content_type")},
            )
            reply = _read(await tournament_sponsor_service.set_logo(session, sponsor_id, result.public_url))
            await session.commit()
            await delete_old_avatar(s3, entity_type="tournament_sponsors", entity_id=sponsor_id, keep=result.key)
            return reply

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.sponsors.logo_delete")
    async def _logo_delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user, sponsor_id, ws_id = await _gate(session, data)
            await record_admin_audit(
                session,
                action="tournament_sponsor.logo_clear",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament_sponsor",
                entity_id=sponsor_id,
                after={"logo_url": None},
            )
            reply = _read(await tournament_sponsor_service.set_logo(session, sponsor_id, None))
            await session.commit()
            await delete_old_avatar(await get_s3(), entity_type="tournament_sponsors", entity_id=sponsor_id, keep=None)
            return reply

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.sponsors.delete")
    async def _delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user, sponsor_id, ws_id = await _gate(session, data)
            await record_admin_audit(
                session,
                action="tournament_sponsor.delete",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament_sponsor",
                entity_id=sponsor_id,
                before={"id": sponsor_id},
            )
            if await tournament_sponsor_service.delete_sponsor(session, sponsor_id):
                await delete_old_avatar(
                    await get_s3(), entity_type="tournament_sponsors", entity_id=sponsor_id, keep=None
                )
            return None

        return await _run(logger, op)
