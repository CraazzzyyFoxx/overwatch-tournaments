"""Who runs a mix: its host, a co-host or a superuser -- ``CustomGameService._writable``'s audience (spec §2)."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.rpc.identity import credential_type

__all__ = ("is_mix_host",)


async def is_mix_host(session: AsyncSession, auth_user: Any, custom_game_id: int) -> bool:
    """Host, co-host or superuser of the mix.

    An API key runs its owner's mixes only with the ``custom_game.update`` scope: who hosts a mix is the account's
    standing, which a key's scopes do not bound by themselves.
    """
    if auth_user.is_superuser:
        return True
    co_host = sa.exists().where(
        models.CustomGameCoHost.custom_game_id == custom_game_id, models.CustomGameCoHost.user_id == auth_user.id
    )
    hosts = await session.scalar(
        sa.select(sa.or_(models.CustomGame.host_user_id == auth_user.id, co_host)).where(
            models.CustomGame.id == custom_game_id
        )
    )
    if not hosts or credential_type(auth_user) != "api_key":
        return bool(hosts)
    workspace_id = await session.scalar(
        sa.select(models.CustomGame.workspace_id).where(models.CustomGame.id == custom_game_id)
    )
    return auth_user.has_workspace_permission(workspace_id, "custom_game", "update")
