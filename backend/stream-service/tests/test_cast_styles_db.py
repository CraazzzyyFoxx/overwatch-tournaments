"""Broadcast styles over their RPC handlers on real PostgreSQL: inheritance, access, the optimistic lock, files and
what wakes the scenes. One rolled-back transaction per test; skipped when the test database is unreachable.
"""

from __future__ import annotations

import asyncio
import base64
import sys
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.clients.s3 import StorageUnavailableError
from shared.core import enums
from shared.core.errors import BaseAPIException
from shared.repository.cast import CastRepository
from shared.repository.cast_style import EffectiveStyle
from shared.testing import create_test_async_engine, ensure_test_postgres
from src.rpc import cast_styles as rpc
from src.schemas.cast_style import CastStyleDocument, CastStyleUpdate
from src.services import cast_styles as service_module
from src.services.cast_styles import cast_styles_service as service

T0 = datetime(2026, 10, 25, 17, 0, tzinfo=UTC)
PNG = b"\x89PNG\r\n\x1a\n"
FONT = b"wOF2"
_BOX = {"x": 0, "y": 0, "w": 100, "h": 100}


class FakeS3:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.puts = 0
        self.up = True
        #: Awaited once in the middle of the next upload: what someone else does meanwhile.
        self.meanwhile: Callable[[], Awaitable[Any]] | None = None

    async def put_object(self, key, data, content_type, *, public=False, cache_control=None) -> bool:
        assert not self.session.in_transaction()
        if self.meanwhile is not None:
            meanwhile, self.meanwhile = self.meanwhile, None
            await meanwhile()
        if not self.up:
            raise StorageUnavailableError()
        assert public and "max-age" in cache_control
        self.puts += 1
        self.objects[key] = (data, content_type)
        return True

    async def delete_object(self, key) -> bool:
        assert not self.session.in_transaction()
        if not self.up:
            raise StorageUnavailableError()
        self.objects.pop(key)
        return True

    def get_public_url(self, key) -> str:
        return f"https://files.test/{key}"


def _document(*layers: dict) -> dict:
    scenes: dict[str, dict] = {key: {"layers": []} for key in ("match", "rosters", "bans", "bracket", "pause")}
    scenes["match"]["layers"] = [{"id": f"l{index}", **_BOX, **layer} for index, layer in enumerate(layers)]
    return {"scenes": scenes}


def _media(asset_id: int) -> dict:
    return {"type": "media", "asset_id": asset_id}


def _text(font: str) -> dict:
    return {"type": "text", "text": "x", "style": {"font": font}}


class CastStylesDbTest(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")
        self.tag = uuid.uuid4().hex[:10]
        self.s3 = FakeS3(self.session)
        self.touch = AsyncMock()
        for patcher in (
            patch.object(service, "_s3", self.s3),
            patch.object(service_module.cast_service, "touch", self.touch),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.ws = await self._workspace("own")
        self.other = await self._workspace("other")

    async def asyncTearDown(self) -> None:
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    # ── fixtures ─────────────────────────────────────────────────────────

    async def _add(self, row: Any) -> Any:
        self.session.add(row)
        await self.session.flush()
        return row

    async def _workspace(self, name: str) -> int:
        slug = f"{name}-{self.tag}"
        return (await self._add(models.Workspace(slug=slug, name=slug, disciplines_enabled=["overwatch"]))).id

    async def _tournament(self, day: int | None, *, workspace_id: int | None = None, hidden: bool = False) -> int:
        slug = f"t-{uuid.uuid4().hex[:12]}"
        tournament = models.Tournament(
            workspace_id=workspace_id or self.ws,
            discipline="overwatch",
            name=slug,
            slug=slug,
            status=enums.TournamentStatus.LIVE,
            start_date=None if day is None else T0 + timedelta(days=day),
            is_hidden=hidden,
        )
        return (await self._add(tournament)).id

    async def _on_air(self, tournament_id: int | None) -> None:
        (await CastRepository().lock_or_create(self.session, self.ws)).tournament_id = tournament_id
        await self.session.flush()

    def _data(self, workspace_id: int | None = None, payload: dict | None = None, **path: Any) -> dict[str, Any]:
        """A request as the gateway sends it, from someone holding ``cast.style`` in both communities."""
        grants = [
            {"workspace_id": id_, "rbac_roles": [], "rbac_permissions": [{"resource": "cast", "action": "style"}]}
            for id_ in (self.ws, self.other)
        ]
        identity = {"user_id": 1, "username": "editor", "is_active": True, "workspaces": grants}
        path = {key: str(value) for key, value in path.items()}
        return {
            "identity": identity,
            "workspace_id": str(workspace_id or self.ws),
            **path,
            **({} if payload is None else {"payload": payload}),
        }

    async def _style(self, name: str = "Style", *layers: dict, workspace_id: int | None = None) -> int:
        payload = {"name": name, "document": _document(*layers)}
        return (await rpc.cast_style_create(self.session, self._data(workspace_id, payload))).id

    async def _choose(
        self, tournament_id: int, choice: str, style_id: int | None = None, theme: str | None = None
    ) -> Any:
        payload = {"choice": choice, "style_id": style_id, "theme": theme}
        return await rpc.cast_tournament_style_set(
            self.session, self._data(tournament_id=tournament_id, payload=payload)
        )

    async def _effective(self, tournament_id: int) -> int | None:
        read = await rpc.cast_tournament_style(self.session, self._data(tournament_id=tournament_id))
        return read.effective_style_id

    async def _upload(
        self, body: bytes, *, name: str = "f", declared: str = "", workspace_id: int | None = None
    ) -> Any:
        data = self._data(workspace_id)
        data |= {"content_b64": base64.b64encode(body).decode(), "content_type": declared, "filename": name}
        return await rpc.cast_asset_upload(self.session, data)

    async def _refused(self, status: int, code: str, call: Any) -> str:
        with self.assertRaises(BaseAPIException) as caught:
            await call
        self.assertEqual(caught.exception.status_code, status)
        (item,) = caught.exception.detail
        self.assertEqual(item["code"], code)
        return item["msg"]

    # ── inheritance ──────────────────────────────────────────────────────

    async def test_a_tournament_renders_its_own_choice_or_the_nearest_previous_one(self) -> None:
        undated = await self._tournament(None)
        third = await self._tournament(3)
        first = await self._tournament(1)
        second = await self._tournament(2)
        second_same_day = await self._tournament(2)
        old, new = await self._style("Old"), await self._style("New")
        foreign = await self._tournament(1, workspace_id=self.other)
        foreign_style = await self._style("Foreign", workspace_id=self.other)
        payload = {"choice": "style", "style_id": foreign_style}
        await rpc.cast_tournament_style_set(
            self.session, self._data(self.other, payload=payload, tournament_id=foreign)
        )

        self.assertIsNone(await self._effective(third), "nothing was ever chosen: the template")

        await self._choose(first, "style", old)
        for tournament_id in (first, second, second_same_day, third, undated):
            self.assertEqual(await self._effective(tournament_id), old)

        read = await self._choose(second, "style", new)
        self.assertEqual((read.choice, read.style_id, read.effective_style_id), ("style", new, new))
        self.assertEqual(await self._effective(first), old, "a later choice does not reach back")
        self.assertEqual(await self._effective(second_same_day), new, "the id orders one day's tournaments")
        self.assertEqual(await self._effective(undated), new)

        read = await self._choose(third, "template")
        self.assertEqual((read.choice, read.style_id, read.effective_style_id), ("template", None, None))
        self.assertIsNone(await self._effective(undated), "an explicit template is inherited as well")

        read = await self._choose(third, "inherit")
        self.assertEqual((read.choice, read.style_id, read.effective_style_id), ("inherit", None, new))

    async def test_a_theme_is_a_choice_like_any_other(self) -> None:
        first, second = [await self._tournament(day) for day in (1, 2)]
        style = await self._style()
        await self._on_air(second)
        anonymous = {"workspace_id": str(self.ws)}

        def look(read: Any) -> tuple:
            return read.choice, read.style_id, read.theme, read.effective_style_id, read.effective_theme

        async def second_look() -> tuple:
            return look(await rpc.cast_tournament_style(self.session, self._data(tournament_id=second)))

        read = await self._choose(first, "theme", theme="poster")
        self.assertEqual(look(read), ("theme", None, "poster", None, "poster"))
        self.assertEqual(await second_look(), ("inherit", None, None, None, "poster"))
        shown = await rpc.cast_current_style(self.session, anonymous)
        self.assertEqual((shown.id, shown.revision, shown.name, shown.assets), (0, 0, "poster", []))
        self.assertEqual(shown.document, CastStyleDocument.model_validate({"theme": "poster", "scenes": {}}))
        (summary,) = await rpc.cast_styles(self.session, self._data())
        self.assertFalse(summary.on_air)

        self.assertEqual(look(await self._choose(first, "style", style)), ("style", style, None, style, None))
        self.assertEqual(await second_look(), ("inherit", None, None, style, None))
        await self._choose(first, "theme", theme="arena")
        await self._choose(second, "template")
        self.assertEqual(await second_look(), ("template", None, None, None, None))
        self.assertIsNone(await rpc.cast_current_style(self.session, anonymous))

    async def test_summaries_name_the_tournaments_and_the_style_on_air(self) -> None:
        first, second, third = [await self._tournament(day) for day in (1, 2, 3)]
        used, spare = await self._style("Used"), await self._style("Spare")
        await self._choose(first, "style", used)
        await self._choose(second, "style", used)
        await self._on_air(third)

        styles = {style.id: style for style in await rpc.cast_styles(self.session, self._data())}
        self.assertEqual([item.id for item in styles[used].tournaments], [second, first])
        self.assertTrue(styles[used].on_air, "the tournament on air inherits it")
        self.assertEqual((styles[spare].tournaments, styles[spare].on_air), ([], False))

    # ── the public read ──────────────────────────────────────────────────

    async def test_the_style_on_air_is_public_with_its_files(self) -> None:
        tournament = await self._tournament(1)
        picture = await self._upload(PNG)
        await self._upload(PNG + b"unused")
        style = await self._style("On air", _media(picture.id))
        anonymous = {"workspace_id": str(self.ws)}

        self.assertIsNone(await rpc.cast_current_style(self.session, anonymous), "no broadcast yet")
        await self._on_air(tournament)
        self.assertIsNone(await rpc.cast_current_style(self.session, anonymous), "the template")
        await self._choose(tournament, "style", style)
        read = await rpc.cast_current_style(self.session, anonymous)
        self.assertEqual((read.id, [asset.url for asset in read.assets]), (style, [picture.url]))

    async def test_a_hidden_tournaments_style_is_not_public(self) -> None:
        tournament = await self._tournament(1, hidden=True)
        await self._choose(tournament, "style", await self._style())
        await self._on_air(tournament)
        self.assertIsNone(await rpc.cast_current_style(self.session, {"workspace_id": str(self.ws)}))

    async def test_a_hidden_communitys_style_is_not_public(self) -> None:
        tournament = await self._tournament(1)
        await self._choose(tournament, "style", await self._style())
        await self._on_air(tournament)
        anonymous = {"workspace_id": str(self.ws)}
        self.assertIsNotNone(await rpc.cast_current_style(self.session, anonymous))
        (await self.session.get(models.Workspace, self.ws)).is_hidden = True
        await self.session.flush()
        self.assertIsNone(await rpc.cast_current_style(self.session, anonymous))

    async def test_a_style_deleted_during_the_public_read_is_the_template(self) -> None:
        await self._on_air(await self._tournament(1))
        gone = AsyncMock(return_value=EffectiveStyle(id=2**62, revision=1, theme=None))
        with patch.object(service._styles, "effective", gone):
            self.assertIsNone(await rpc.cast_current_style(self.session, {"workspace_id": str(self.ws)}))

    async def test_a_tournaments_own_style_is_public_whatever_is_on_air(self) -> None:
        on_air, pinned, later = [await self._tournament(day) for day in (1, 2, 3)]
        hidden = await self._tournament(4, hidden=True)
        foreign = await self._tournament(1, workspace_id=self.other)
        shown, own = await self._style("On air"), await self._style("Pinned")
        await self._choose(on_air, "style", shown)
        await self._choose(pinned, "style", own)
        await self._on_air(on_air)

        def read(tournament_id: Any) -> Any:
            query = {"tournament_id": [str(tournament_id)]}
            return rpc.cast_current_style(self.session, {"workspace_id": str(self.ws), "query": query})

        self.assertEqual([(await read(id_)).id for id_ in (on_air, pinned, later)], [shown, own, own])
        await self._choose(pinned, "template")
        self.assertIsNone(await read(later))
        for id_ in (hidden, foreign, 2**62):
            await self._refused(404, "not_found", read(id_))
        for wrong in ("x", "", 0, 2**63):
            with self.assertRaises(BaseAPIException) as caught:
                await read(wrong)
            self.assertEqual(caught.exception.status_code, 422)
        (await self.session.get(models.Workspace, self.ws)).is_hidden = True
        await self.session.flush()
        await self._refused(404, "not_found", read(pinned))

    async def test_an_unknown_or_inactive_workspace_is_404(self) -> None:
        await self._refused(404, "not_found", rpc.cast_current_style(self.session, {"workspace_id": "999999999"}))
        (await self.session.get(models.Workspace, self.ws)).is_active = False
        await self.session.flush()
        await self._refused(404, "not_found", rpc.cast_current_style(self.session, {"workspace_id": str(self.ws)}))

    # ── saving ───────────────────────────────────────────────────────────

    async def test_a_stale_revision_is_refused_and_every_save_is_a_new_one(self) -> None:
        style = await self._style("Before")

        def save(**payload: Any) -> Any:
            return rpc.cast_style_update(self.session, self._data(style_id=style, payload=payload))

        renamed = await save(revision=1, name="After")
        self.assertEqual((renamed.revision, renamed.name), (2, "After"))
        await self._refused(409, "cast_style_changed", save(revision=1, document=_document(_text("inter"))))
        read = await rpc.cast_style(self.session, self._data(style_id=style))
        self.assertEqual((read.revision, read.document.scenes.match.layers), (2, []))
        redrawn = await save(revision=2, document=_document(_text("inter")))
        self.assertEqual((redrawn.revision, redrawn.name, len(redrawn.document.scenes.match.layers)), (3, "After", 1))

    async def test_an_oversized_document_is_refused(self) -> None:
        layers = [{"id": f"l{index}", **_BOX, "type": "text", "text": "я" * 300} for index in range(80)]
        document = {
            "scenes": {key: {"layers": layers} for key in ("match", "rosters", "bans", "bracket", "pause")},
        }
        payload = {"name": "Huge", "document": document}
        await self._refused(
            422, "cast_style_too_large", rpc.cast_style_create(self.session, self._data(payload=payload))
        )

    async def test_a_style_uses_only_this_communitys_files_of_the_right_kind(self) -> None:
        picture, font = await self._upload(PNG), await self._upload(FONT)
        foreign = await self._upload(PNG, workspace_id=self.other)
        await self._style("Fine", _media(picture.id), _text(f"asset:{font.id}"))
        for layer in (_media(foreign.id), _media(font.id), _text(f"asset:{picture.id}"), _media(10**9)):
            with self.subTest(layer):
                await self._refused(422, "cast_style_file", self._style("Wrong", layer))

    async def test_match_cards_take_pictures_only(self) -> None:
        picture, loop = await self._upload(PNG), await self._upload(b"\x1a\x45\xdf\xa3\x42\x82\x84webm")
        await self._style("Loop", _media(loop.id))
        style = await self._style("Cards", {"type": "bracket", "card_asset_id": picture.id})
        read = await rpc.cast_style(self.session, self._data(style_id=style))
        self.assertEqual([asset.id for asset in read.assets], [picture.id])
        for field in ("card_asset_id", "live_asset_id"):
            await self._refused(422, "cast_style_file", self._style("Wrong", {"type": "bracket", field: loop.id}))
        delete = rpc.cast_asset_delete(self.session, self._data(asset_id=picture.id))
        await self._refused(409, "cast_asset_in_use", delete)

    async def test_what_the_database_cannot_hold_is_a_validation_error(self) -> None:
        tournament = await self._tournament(1)
        for call in (
            self._style("a\x00b"),
            self._style("Layer name", {**_text("onest"), "name": "a\x00"}),
            self._style("Text", {**_text("onest"), "text": "\x00"}),
            self._style("Id", _media(2**63)),
            self._style("Card id", {"type": "bracket", "card_asset_id": 2**63}),
            rpc.cast_style_update(self.session, self._data(style_id=1, payload={"revision": 1, "name": "\x00"})),
            self._choose(tournament, "style", 2**63),
        ):
            with self.assertRaises(ValidationError):
                await call
        await self._style("Fine", {**_text("onest"), "text": "первая\nвторая"})

    # ── access ───────────────────────────────────────────────────────────

    async def test_nothing_of_another_community_is_reachable(self) -> None:
        style = await self._style(workspace_id=self.other)
        asset = await self._upload(PNG, workspace_id=self.other)
        tournament = await self._tournament(1, workspace_id=self.other)
        own_tournament = await self._tournament(1)
        template = {"choice": "template"}
        for call in (
            rpc.cast_style(self.session, self._data(style_id=style)),
            rpc.cast_style_update(self.session, self._data(style_id=style, payload={"revision": 1, "name": "x"})),
            rpc.cast_style_delete(self.session, self._data(style_id=style)),
            rpc.cast_asset_delete(self.session, self._data(asset_id=asset.id)),
            rpc.cast_tournament_style(self.session, self._data(tournament_id=tournament)),
            rpc.cast_tournament_style_set(self.session, self._data(tournament_id=tournament, payload=template)),
            self._choose(own_tournament, "style", style),
        ):
            await self._refused(404, "not_found", call)
        self.assertEqual(await rpc.cast_styles(self.session, self._data()), [])
        self.assertEqual(await rpc.cast_assets(self.session, self._data()), [])

    async def test_the_editor_needs_the_permission_in_the_paths_workspace(self) -> None:
        stranger = await self._workspace("third")
        body = {"revision": 1, "choice": "template", "name": "x", "document": _document()}
        for op in (
            rpc.cast_styles,
            rpc.cast_style_create,
            rpc.cast_style,
            rpc.cast_style_update,
            rpc.cast_style_delete,
            rpc.cast_assets,
            rpc.cast_asset_upload,
            rpc.cast_asset_delete,
            rpc.cast_tournament_style,
            rpc.cast_tournament_style_set,
        ):
            with self.subTest(op.__name__), self.assertRaises(BaseAPIException) as caught:
                await op(self.session, self._data(stranger, body, style_id=1, asset_id=1, tournament_id=1))
            self.assertEqual(caught.exception.status_code, 403)

    # ── files ────────────────────────────────────────────────────────────

    async def test_the_stored_type_is_the_files_own(self) -> None:
        asset = await self._upload(PNG, name="logo.svg", declared="image/svg+xml")
        self.assertEqual((asset.kind, asset.content_type, asset.name), ("image", "image/png", "logo.svg"))
        ((key, (body, content_type)),) = self.s3.objects.items()
        self.assertEqual((asset.url, body, content_type), (f"https://files.test/{key}", PNG, "image/png"))
        self.assertRegex(key, rf"^cast/{self.ws}/[0-9a-f]{{16}}-[0-9a-f]{{8}}\.png$")

        await self._refused(422, "cast_file_type", self._upload(b"<svg/>", name="logo.png", declared="image/png"))
        self.assertEqual(self.s3.puts, 1)

    async def test_the_same_file_twice_is_one_file(self) -> None:
        first = await self._upload(PNG, name="one")
        again = await self._upload(PNG, name="two")
        self.assertEqual(again, first)
        self.assertEqual(self.s3.puts, 1)
        elsewhere = await self._upload(PNG, workspace_id=self.other)
        self.assertNotEqual(elsewhere.id, first.id)

    async def test_the_same_file_uploaded_twice_at_once_is_one_file(self) -> None:
        winner: list[Any] = []

        async def twin() -> None:
            winner.append(await self._upload(PNG, name="twin"))

        self.s3.meanwhile = twin
        self.assertEqual([await self._upload(PNG)], winner)
        self.assertEqual([asset.url for asset in winner], [self.s3.get_public_url(key) for key in self.s3.objects])
        self.assertEqual(self.s3.puts, 2)

    async def test_an_object_whose_row_was_refused_does_not_stay(self) -> None:
        self.s3.meanwhile = lambda: self._upload(PNG + b"1" * 12)
        with patch.object(service_module, "MAX_WORKSPACE_BYTES", 25):
            await self._refused(409, "cast_storage_full", self._upload(FONT + b"1" * 16))
        self.assertEqual([data for data, _ in self.s3.objects.values()], [PNG + b"1" * 12])

        create = AsyncMock(side_effect=RuntimeError("the insert failed"))
        with patch.object(service._assets, "create", create), self.assertRaises(RuntimeError):
            await self._upload(FONT)
        self.assertEqual((self.s3.puts, len(self.s3.objects)), (3, 1))

    async def test_a_nul_in_the_file_name_is_dropped(self) -> None:
        self.assertEqual((await self._upload(PNG, name="a\x00.png")).name, "a.png")

    async def test_limits(self) -> None:
        with patch.object(rpc, "MAX_ASSET_BYTES", 10), patch.object(rpc, "_MAX_ASSET_B64", 16):
            await self._upload(PNG + b"12")
            for extra in (3, 4, 50):
                await self._refused(422, "cast_file_too_large", self._upload(PNG + b"1" * extra))
        with patch.object(service_module, "MAX_WORKSPACE_BYTES", 30):
            await self._upload(FONT + b"1" * 16)
            await self._refused(409, "cast_storage_full", self._upload(FONT + b"2"))
            await self._upload(PNG + b"12")  # already stored: takes no more room
            await self._upload(FONT + b"2", workspace_id=self.other)

    async def test_a_broken_body_is_refused(self) -> None:
        data = {**self._data(), "content_b64": "not base64!"}
        await self._refused(422, "cast_file_invalid", rpc.cast_asset_upload(self.session, data))

    async def test_a_failed_upload_leaves_no_row(self) -> None:
        self.s3.up = False
        await self._refused(503, "storage_unavailable", self._upload(PNG))
        self.assertEqual(await rpc.cast_assets(self.session, self._data()), [])

    async def test_a_file_in_use_stays_until_its_styles_let_go(self) -> None:
        picture, font = await self._upload(PNG), await self._upload(FONT)
        style = await self._style("Finals", _media(picture.id), _text(f"asset:{font.id}"))
        for asset in (picture, font):
            delete = rpc.cast_asset_delete(self.session, self._data(asset_id=asset.id))
            self.assertIn("Finals", await self._refused(409, "cast_asset_in_use", delete))
        self.assertEqual(len(self.s3.objects), 2)

        await rpc.cast_style_delete(self.session, self._data(style_id=style))
        await rpc.cast_asset_delete(self.session, self._data(asset_id=picture.id))
        self.assertEqual([content_type for _, content_type in self.s3.objects.values()], ["font/woff2"])
        # The row is gone whatever happens to the object after it.
        self.s3.up = False
        await rpc.cast_asset_delete(self.session, self._data(asset_id=font.id))
        self.assertEqual(await rpc.cast_assets(self.session, self._data()), [])

    async def test_without_storage_styles_work_and_uploads_are_refused(self) -> None:
        with patch.object(service, "_s3", None):
            style = await self._style("Plain", _text("onest"))
            self.assertEqual((await rpc.cast_style(self.session, self._data(style_id=style))).assets, [])
            await self._refused(503, "storage_not_configured", self._upload(PNG))

    # ── what wakes the scenes ────────────────────────────────────────────

    async def test_scenes_are_told_only_when_the_style_on_air_changes(self) -> None:
        previous, on_air, later = [await self._tournament(day) for day in (1, 2, 3)]
        shown, spare = await self._style("Shown"), await self._style("Spare")
        await self._choose(previous, "style", shown)
        self.touch.assert_not_awaited()  # there is no broadcast yet
        await self._on_air(on_air)

        async def rename(style_id: int) -> None:
            revision = (await rpc.cast_style(self.session, self._data(style_id=style_id))).revision
            payload = {"revision": revision, "name": "Renamed"}
            await rpc.cast_style_update(self.session, self._data(style_id=style_id, payload=payload))

        async def told(expected: bool, step: str, call: Any) -> None:
            self.touch.reset_mock()
            await call
            self.assertEqual(self.touch.await_args_list, [((self.session, self.ws),)] if expected else [], step)

        await told(False, "a style nobody renders is saved", rename(spare))
        await told(True, "the inherited style is saved", rename(shown))
        await told(False, "a later tournament chooses", self._choose(later, "style", spare))
        await told(False, "the choice is the style already inherited", self._choose(on_air, "style", shown))
        await told(False, "the previous tournament no longer matters", self._choose(previous, "template"))
        await told(True, "back to inheriting, now the template", self._choose(on_air, "inherit"))
        await told(True, "the previous tournament picks a theme", self._choose(previous, "theme", theme="sunset"))
        await told(True, "another theme", self._choose(previous, "theme", theme="arena"))
        await told(False, "the theme already inherited", self._choose(on_air, "theme", theme="arena"))
        await told(False, "back to inheriting it", self._choose(on_air, "inherit"))
        await told(True, "the previous tournament picks another", self._choose(previous, "style", spare))
        await told(True, "the style is deleted", rpc.cast_style_delete(self.session, self._data(style_id=spare)))
        await told(False, "an unused one is deleted", rpc.cast_style_delete(self.session, self._data(style_id=shown)))

    async def test_a_style_saved_during_the_first_broadcast_choice_is_announced(self) -> None:
        """Two connections, so the rows are committed for real and removed at the end."""
        engine = create_test_async_engine()
        slug = f"race-{self.tag}"
        try:
            async with (
                AsyncSession(engine, expire_on_commit=False) as caster,
                AsyncSession(engine, expire_on_commit=False) as editor,
            ):
                workspace = models.Workspace(slug=slug, name=slug, disciplines_enabled=["overwatch"])
                editor.add(workspace)
                await editor.flush()
                document = CastStyleDocument.model_validate(_document()).model_dump(mode="json")
                style = models.CastStyle(workspace_id=workspace.id, name="S", document=document)
                tournament = models.Tournament(
                    workspace_id=workspace.id,
                    discipline="overwatch",
                    name=slug,
                    slug=slug,
                    status=enums.TournamentStatus.LIVE,
                )
                editor.add_all([style, tournament])
                await editor.flush()
                editor.add(models.CastTournamentStyle(tournament_id=tournament.id, style_id=style.id))
                await editor.commit()

                (await CastRepository().lock_or_create(caster, workspace.id)).tournament_id = tournament.id
                await caster.flush()
                update = CastStyleUpdate(revision=1, name="New")
                saving = asyncio.create_task(service.update_style(editor, workspace.id, style.id, update))
                done, _ = await asyncio.wait({saving}, timeout=0.3)
                await caster.commit()
                await saving
                self.assertFalse(done, "the save waits for the caster's choice")
                self.touch.assert_awaited_once_with(editor, workspace.id)
        finally:
            async with engine.begin() as connection:
                await connection.execute(sa.delete(models.Workspace).where(models.Workspace.slug == slug))
            await engine.dispose()

    async def test_a_choice_must_name_its_look_and_no_other(self) -> None:
        tournament = await self._tournament(1)
        for choice, style_id, theme in (
            ("style", None, None),
            ("style", 1, "arena"),
            ("theme", None, None),
            ("theme", 1, "arena"),
            ("theme", None, "neon"),
            ("template", None, "arena"),
        ):
            with self.subTest(choice=choice, style_id=style_id, theme=theme), self.assertRaises(ValidationError):
                await self._choose(tournament, choice, style_id, theme)
