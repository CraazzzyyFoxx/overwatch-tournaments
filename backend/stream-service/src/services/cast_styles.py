"""Broadcast styles: the documents a community draws, the files they use, and which tournament renders which.

A write that changes what the tournament on air renders announces it (``cast_service.touch``) in its own transaction.
Locks are always taken in one order: the broadcast's row, the style, the style's files.
"""

from __future__ import annotations

import hashlib
import secrets
from collections.abc import AsyncIterator, Collection
from contextlib import asynccontextmanager
from typing import Any

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.clients.s3 import S3Client, StorageUnavailableError, detect_extension, detect_media_type
from shared.core.errors import ApiExc, ApiHTTPException
from shared.repository import CastAssetRepository, CastStyleRepository, TournamentRepository, WorkspaceRepository
from shared.repository.cast import CastRepository
from shared.schemas.base import LookupItem
from src.core.clients import s3_client
from src.domain.cast_style import used_assets
from src.schemas.cast_style import (
    CastAssetRead,
    CastStyleCreate,
    CastStyleDocument,
    CastStyleRead,
    CastStyleSummaryRead,
    CastStyleUpdate,
    CastTournamentStyleRead,
    CastTournamentStyleWrite,
)
from src.services.cast import cast_service

__all__ = ("MAX_ASSET_BYTES", "CastStylesService", "cast_styles_service")

MAX_DOCUMENT_BYTES = 256 * 1024
MAX_ASSET_BYTES = 10 * 1024 * 1024
MAX_WORKSPACE_BYTES = 500 * 1024 * 1024
#: The key names the content, so a cached copy never goes stale.
_CACHE_CONTROL = "public, max-age=31536000, immutable"


def _error(status_code: int, code: str, msg: str) -> ApiHTTPException:
    return ApiHTTPException(status_code=status_code, detail=[ApiExc(code=code, msg=msg)])


def _not_found(what: str) -> ApiHTTPException:
    return _error(404, "not_found", f"{what} not found")


class CastStylesService:
    def __init__(
        self,
        *,
        s3: S3Client | None = s3_client,
        casts: CastRepository = CastRepository(),
        styles: CastStyleRepository = CastStyleRepository(),
        assets: CastAssetRepository = CastAssetRepository(),
        tournaments: TournamentRepository = TournamentRepository(),
        workspaces: WorkspaceRepository = WorkspaceRepository(),
    ) -> None:
        self._s3 = s3
        self._casts = casts
        self._styles = styles
        self._assets = assets
        self._tournaments = tournaments
        self._workspaces = workspaces

    # ── styles ───────────────────────────────────────────────────────────

    async def current(
        self, session: AsyncSession, workspace_id: int, tournament_id: int | None = None
    ) -> CastStyleRead | None:
        """The style or theme on air, or the one ``tournament_id`` renders, for anyone; ``None`` is the platform's
        template."""
        if not await self._workspaces.exists(session, id=workspace_id, is_active=True):
            raise _not_found("Workspace")
        if tournament_id is None:
            tournament_id = await self._styles.on_air_tournament_id(session, workspace_id, public=True)
        else:
            tournament = await self._casts.tournament(session, tournament_id)
            if tournament is None or tournament.workspace_id != workspace_id or not tournament.public:
                raise _not_found("Tournament")
        effective = await self._styles.effective(session, tournament_id)
        if effective is None:
            return None
        if effective.theme is not None:
            return CastStyleRead(
                id=0,
                workspace_id=workspace_id,
                name=effective.theme,
                revision=0,
                document=CastStyleDocument.model_validate({"theme": effective.theme, "scenes": {}}),
                assets=[],
            )
        style = await self._styles.get(session, effective.id)
        # Deleted since the line above: the scenes draw the template until they ask again.
        return None if style is None else await self._style_read(session, style)

    async def list_styles(self, session: AsyncSession, workspace_id: int) -> list[CastStyleSummaryRead]:
        styles = await self._styles.list_for_workspace(session, workspace_id)
        tournaments = await self._styles.tournaments_by_style(session, workspace_id)
        on_air = await self._styles.effective(session, await self._styles.on_air_tournament_id(session, workspace_id))
        return [
            CastStyleSummaryRead(
                id=style.id,
                name=style.name,
                revision=style.revision,
                updated_at=style.updated_at or style.created_at,
                tournaments=[LookupItem(id=id_, name=name) for id_, name in tournaments.get(style.id, ())],
                on_air=on_air is not None and on_air.id == style.id,
            )
            for style in styles
        ]

    async def get_style(self, session: AsyncSession, workspace_id: int, style_id: int) -> CastStyleRead:
        return await self._style_read(session, await self._get_style(session, workspace_id, style_id))

    async def create_style(self, session: AsyncSession, workspace_id: int, body: CastStyleCreate) -> CastStyleRead:
        document = await self._checked_document(session, workspace_id, body.document)
        style = await self._styles.create(
            session, models.CastStyle(workspace_id=workspace_id, name=body.name, document=document, revision=1)
        )
        await session.commit()
        return await self._style_read(session, style)

    async def update_style(
        self, session: AsyncSession, workspace_id: int, style_id: int, body: CastStyleUpdate
    ) -> CastStyleRead:
        async with self._announcing(session, workspace_id):
            style = await self._get_style(session, workspace_id, style_id, for_update=True)
            if style.revision != body.revision:
                raise _error(409, "cast_style_changed", "Someone else has saved this style since you opened it")
            if body.name is not None:
                style.name = body.name
            if body.document is not None:
                style.document = await self._checked_document(session, workspace_id, body.document)
            style.revision += 1
        return await self._style_read(session, style)

    async def delete_style(self, session: AsyncSession, workspace_id: int, style_id: int) -> None:
        """Tournaments that chose it go back to inheriting (the choice rows cascade)."""
        async with self._announcing(session, workspace_id):
            style = await self._get_style(session, workspace_id, style_id, for_update=True)
            await self._styles.delete(session, style)

    # ── a tournament's style ─────────────────────────────────────────────

    async def tournament_style(
        self, session: AsyncSession, workspace_id: int, tournament_id: int
    ) -> CastTournamentStyleRead:
        await self._require_tournament(session, workspace_id, tournament_id)
        choice = await self._styles.choice(session, tournament_id)
        effective = await self._styles.effective(session, tournament_id)
        style_id, theme = choice or (None, None)
        return CastTournamentStyleRead(
            choice="inherit" if choice is None else "style" if style_id else "theme" if theme else "template",
            style_id=style_id,
            theme=theme,
            effective_style_id=None if effective is None else effective.id,
            effective_theme=None if effective is None else effective.theme,
        )

    async def set_tournament_style(
        self, session: AsyncSession, workspace_id: int, tournament_id: int, body: CastTournamentStyleWrite
    ) -> CastTournamentStyleRead:
        await self._require_tournament(session, workspace_id, tournament_id)
        async with self._announcing(session, workspace_id):
            if body.choice == "inherit":
                await self._styles.clear_choice(session, tournament_id)
            else:
                if body.style_id is not None:
                    await self._get_style(session, workspace_id, body.style_id)
                await self._styles.choose(session, tournament_id, style_id=body.style_id, theme=body.theme)
        return await self.tournament_style(session, workspace_id, tournament_id)

    # ── files ────────────────────────────────────────────────────────────

    async def list_assets(self, session: AsyncSession, workspace_id: int) -> list[CastAssetRead]:
        return [self._asset_read(asset) for asset in await self._assets.list_for_workspace(session, workspace_id)]

    async def upload_asset(
        self, session: AsyncSession, workspace_id: int, *, data: bytes, filename: str
    ) -> CastAssetRead:
        """Store a file under the type its bytes say it is; the same bytes again answer the file already there."""
        s3 = self._storage()
        content_type = detect_media_type(data)
        if content_type is None:
            raise _error(
                422, "cast_file_type", "Only PNG, JPEG, GIF, WebP, WebM, WOFF2, TTF and OTF files are accepted"
            )
        digest = f"cast/{workspace_id}/{hashlib.sha256(data).hexdigest()[:16]}-"
        existing = await self._stored_or_room(session, workspace_id, digest, len(data))
        if existing is not None:
            return self._asset_read(existing)
        # Storage may take longer than the database lets a transaction idle, so it is called between two of them.
        await session.commit()

        # A key of its own: dropping this object can never take away the one another upload of the same bytes stored.
        key = f"{digest}{secrets.token_hex(4)}.{detect_extension(content_type)}"
        kept = False
        try:
            if not await s3.put_object(key, data, content_type, public=True, cache_control=_CACHE_CONTROL):
                raise StorageUnavailableError()
            await self._assets.lock_storage(session, workspace_id)
            asset = await self._stored_or_room(session, workspace_id, digest, len(data))
            if asset is None:
                asset = await self._assets.create(
                    session,
                    models.CastAsset(
                        workspace_id=workspace_id,
                        kind=content_type.partition("/")[0],
                        name=filename[:200] or key.rpartition("/")[2],
                        key=key,
                        content_type=content_type,
                        size_bytes=len(data),
                    ),
                )
                await session.commit()
                kept = True
            return self._asset_read(asset)
        finally:
            if not kept:
                try:
                    await session.rollback()
                finally:
                    await self._discard(s3, key)

    async def delete_asset(self, session: AsyncSession, workspace_id: int, asset_id: int) -> None:
        s3 = self._storage()
        # The lock waits out a style being saved with this file, so its use is seen below.
        asset = await self._assets.get(session, asset_id, for_update=True)
        if asset is None or asset.workspace_id != workspace_id:
            raise _not_found("File")
        users = [
            name
            for name, document in await self._styles.list_documents(session, workspace_id)
            if asset_id in used_assets(document).ids
        ]
        if users:
            raise ApiHTTPException(
                status_code=409,
                detail=[
                    ApiExc(code="cast_asset_in_use", msg=f'The style "{name}" uses the file', field=name)
                    for name in users
                ],
            )
        key = asset.key
        await self._assets.delete(session, asset)
        await session.commit()
        await self._discard(s3, key)

    # ── internals ────────────────────────────────────────────────────────

    @asynccontextmanager
    async def _announcing(self, session: AsyncSession, workspace_id: int) -> AsyncIterator[None]:
        """Run a write, tell the scenes when it changed the style they render, commit.

        The broadcast's row is created when missing: with nothing to lock, the caster's first choice of a tournament
        could commit during the write, and neither side would see the other's change.
        """
        tournament_id = (await self._casts.lock_or_create(session, workspace_id)).tournament_id
        before = await self._styles.effective(session, tournament_id)
        yield
        await session.flush()
        if await self._styles.effective(session, tournament_id) != before:
            await cast_service.touch(session, workspace_id)
        await session.commit()

    async def _stored_or_room(
        self, session: AsyncSession, workspace_id: int, digest: str, size: int
    ) -> models.CastAsset | None:
        """The file already stored under the content hash; ``None`` when there is none and ``size`` bytes still fit."""
        existing = await self._assets.get_by_digest(session, workspace_id, digest)
        if existing is None and await self._assets.used_bytes(session, workspace_id) + size > MAX_WORKSPACE_BYTES:
            limit = MAX_WORKSPACE_BYTES // 1024**2
            raise _error(409, "cast_storage_full", f"The community's files take up all {limit} MB; delete some first")
        return existing

    async def _discard(self, s3: S3Client, key: str) -> None:
        """Best effort, and never inside a transaction: whoever calls it already has the outcome the user sees."""
        try:
            await s3.delete_object(key)
        except StorageUnavailableError:
            logger.warning(f"Left the object of a broadcast file behind: {key}")

    async def _get_style(
        self, session: AsyncSession, workspace_id: int, style_id: int, *, for_update: bool = False
    ) -> models.CastStyle:
        style = await self._styles.get(session, style_id, for_update=for_update)
        if style is None or style.workspace_id != workspace_id:
            raise _not_found("Style")
        return style

    async def _require_tournament(self, session: AsyncSession, workspace_id: int, tournament_id: int) -> None:
        if await self._tournaments.get_workspace_id(session, tournament_id) != workspace_id:
            raise _not_found("Tournament")

    async def _checked_document(
        self, session: AsyncSession, workspace_id: int, document: CastStyleDocument
    ) -> dict[str, Any]:
        if len(document.model_dump_json().encode()) > MAX_DOCUMENT_BYTES:
            raise _error(422, "cast_style_too_large", f"A style may take up to {MAX_DOCUMENT_BYTES // 1024} KB")
        stored = document.model_dump(mode="json")
        used = used_assets(stored)
        kinds = {asset.id: asset.kind for asset in await self._files(session, workspace_id, used.ids, keep=True)}
        wrong = {id_ for id_ in used.media if kinds.get(id_) not in ("image", "video")}
        wrong |= {id_ for id_ in used.pictures if kinds.get(id_) != "image"}
        wrong |= {id_ for id_ in used.fonts if kinds.get(id_) != "font"}
        if wrong:
            listed = ", ".join(map(str, sorted(wrong)))
            raise _error(422, "cast_style_file", f"Not files of this community that can be used here: {listed}")
        return stored

    async def _files(
        self, session: AsyncSession, workspace_id: int, ids: Collection[int], *, keep: bool = False
    ) -> Collection[models.CastAsset]:
        if not ids:
            return ()
        return await self._assets.list_for_workspace(session, workspace_id, ids, keep=keep)

    async def _style_read(self, session: AsyncSession, style: models.CastStyle) -> CastStyleRead:
        files = await self._files(session, style.workspace_id, used_assets(style.document).ids)
        return CastStyleRead(
            id=style.id,
            workspace_id=style.workspace_id,
            name=style.name,
            revision=style.revision,
            document=CastStyleDocument.model_validate(style.document),
            assets=[self._asset_read(asset) for asset in files],
        )

    def _asset_read(self, asset: models.CastAsset) -> CastAssetRead:
        return CastAssetRead(
            id=asset.id,
            kind=asset.kind,
            name=asset.name,
            url=self._storage().get_public_url(asset.key),
            content_type=asset.content_type,
            size_bytes=asset.size_bytes,
            created_at=asset.created_at,
        )

    def _storage(self) -> S3Client:
        if self._s3 is None:
            raise _error(503, "storage_not_configured", "This site has no file storage set up")
        return self._s3


cast_styles_service = CastStylesService()
