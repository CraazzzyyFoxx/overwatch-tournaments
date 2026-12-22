"""The prize pool document and the sponsors of a tournament, on the test Postgres."""

from __future__ import annotations

import base64
from datetime import UTC, datetime
from typing import Any
from unittest import TestCase
from unittest.mock import patch

import sqlalchemy as sa
from loguru import logger
from pydantic import ValidationError

from shared import models
from shared.models.platform.realtime import WorkspaceEvent
from shared.rpc.crud import CrudDispatcher
from shared.services.realtime import INVALIDATION_EVENT_TYPE, Resource
from src import schemas
from src.rpc import _helpers as rpc_helpers
from src.rpc import sponsor_binary
from src.services.admin.registry import REGISTRY
from src.services.admin.tournament import tournament_service
from src.services.tournament.flows import flows_service
from tests._encounter_layer import EncounterLayerCase
from tests._rpc_fakes import CapturingBroker, make_identity

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


class PrizePoolSchemaTests(TestCase):
    def _pool(self, *places: dict[str, Any], **fields: Any) -> schemas.PrizePool:
        return schemas.PrizePool(currency="RUB", places=list(places), **fields)

    def test_a_total_alone_and_a_split_alone_are_both_a_pool(self) -> None:
        self.assertEqual([], self._pool(amount=100_000).places)
        self.assertIsNone(self._pool({"place_from": 1, "place_to": 1, "text": "Skin"}).amount)

    def test_places_come_back_in_order(self) -> None:
        pool = self._pool(
            {"place_from": 5, "place_to": 8, "amount": 1000},
            {"place_from": 1, "place_to": 1, "amount": 5000},
        )
        self.assertEqual([1, 5], [place.place_from for place in pool.places])

    def test_what_is_not_a_prize_pool_is_refused(self) -> None:
        cases: dict[str, list[dict[str, Any]]] = {
            "nothing at all": [],
            "a place with no prize": [{"place_from": 1, "place_to": 1}],
            "a place with a blank text": [{"place_from": 1, "place_to": 1, "text": "  "}],
            "a reversed range": [{"place_from": 4, "place_to": 3, "amount": 1}],
            "a place inside another range": [
                {"place_from": 3, "place_to": 4, "amount": 1},
                {"place_from": 4, "place_to": 4, "amount": 1},
            ],
            "a zero amount": [{"place_from": 1, "place_to": 1, "amount": 0}],
        }
        for name, places in cases.items():
            with self.subTest(name), self.assertRaises(ValidationError):
                self._pool(*places)


class _TournamentCase(EncounterLayerCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        day = datetime(2026, 12, 19, tzinfo=UTC)
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Tournament)
                .where(models.Tournament.id == self.tournament_id)
                .values(start_date=day, end_date=day)
            )
            await s.commit()

    async def _read(self, *entities: str) -> schemas.TournamentRead:
        async with self.Session() as s:
            tournament = await s.get_one(models.Tournament, self.tournament_id)
            return await flows_service.tournament_read(s, tournament, list(entities))


class PrizePoolStorageTests(_TournamentCase):
    async def _save(self, pool: dict[str, Any] | None) -> None:
        async with self.Session() as s:
            await tournament_service.update_tournament(
                s, self.tournament_id, schemas.TournamentUpdate.model_validate({"prize_pool": pool})
            )

    async def test_a_saved_pool_is_read_only_when_asked_for(self) -> None:
        place = {"place_from": 1, "place_to": 2, "text": "x"}
        await self._save({"currency": "RUB", "amount": 100_000, "places": [place]})
        pool = (await self._read("prize_pool")).prize_pool
        assert pool is not None
        self.assertEqual(("RUB", 100_000, 2), (pool.currency, pool.amount, pool.places[0].place_to))
        self.assertIsNone((await self._read()).prize_pool)

    async def test_null_removes_the_pool(self) -> None:
        await self._save({"currency": "RUB", "amount": 100_000})
        await self._save(None)
        async with self.Session() as s:
            self.assertTrue(
                await s.scalar(
                    sa.select(models.Tournament.prize_pool.is_(None)).where(models.Tournament.id == self.tournament_id)
                )
            )

    async def test_an_edit_of_another_field_keeps_the_pool(self) -> None:
        await self._save({"currency": "RUB", "amount": 100_000})
        async with self.Session() as s:
            await tournament_service.update_tournament(
                s, self.tournament_id, schemas.TournamentUpdate(description="Winter cup")
            )
        self.assertIsNotNone((await self._read("prize_pool")).prize_pool)


class _Bucket:
    def __init__(self) -> None:
        self.objects: set[str] = set()

    async def put_object(self, key, data, content_type="", *, public=False) -> bool:
        self.objects.add(key)
        return True

    def get_public_url(self, key: str) -> str:
        return f"https://cdn.test/{key}"

    async def delete_prefix(self, prefix: str, *, keep: str | None = None) -> int:
        doomed = {key for key in self.objects if key.startswith(prefix) and key != keep}
        self.objects -= doomed
        return len(doomed)


class SponsorTests(_TournamentCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.dispatcher = CrudDispatcher(REGISTRY, self.Session)
        self.bucket = _Bucket()

    def _identity(self, action: str) -> dict[str, Any]:
        grant = {"resource": "tournament", "action": action}
        return make_identity(
            workspaces=[{"workspace_id": self.workspace_id, "rbac_roles": [], "rbac_permissions": [grant]}]
        )

    async def _create(self, action: str = "update", **fields: Any) -> dict[str, Any]:
        return await self.dispatcher.do_create(
            {
                "entity": "tournament_sponsor",
                "identity": self._identity(action),
                "payload": {"tournament_id": self.tournament_id, "name": "Voltik", **fields},
            }
        )

    async def _call(self, subject: str, sponsor_id: int, action: str = "update", **data: Any) -> dict[str, Any]:
        broker = CapturingBroker()
        sponsor_binary.register(broker, logger)

        async def get_s3() -> _Bucket:
            return self.bucket

        with (
            patch.object(rpc_helpers.db, "async_session_maker", self.Session),
            patch.object(sponsor_binary, "get_s3", get_s3),
        ):
            return await broker.handlers[subject]({"id": sponsor_id, "identity": self._identity(action), **data}, None)

    async def _upload(self, sponsor_id: int, content: bytes = PNG) -> dict[str, Any]:
        return await self._call(
            "rpc.tournament.sponsors.logo_upload",
            sponsor_id,
            content_b64=base64.b64encode(content).decode(),
            content_type="image/png",
        )

    async def _public(self) -> list[schemas.TournamentSponsorRead]:
        return (await self._read("sponsors")).sponsors

    async def test_the_public_read_lists_sponsors_in_organizer_order(self) -> None:
        for name, order in (("Second", 2), ("First", 1), ("Also second", 2)):
            self.assertTrue((await self._create(name=name, sort_order=order))["ok"])
        self.assertEqual(["First", "Second", "Also second"], [sponsor.name for sponsor in await self._public()])

    async def test_every_write_needs_tournament_update(self) -> None:
        self.assertEqual("forbidden", (await self._create("create"))["error"]["code"])
        sponsor_id = (await self._create())["data"]["id"]
        for subject in ("logo_upload", "logo_delete", "delete"):
            with self.subTest(subject):
                reply = await self._call(f"rpc.tournament.sponsors.{subject}", sponsor_id, "delete")
                self.assertEqual("forbidden", reply["error"]["code"])
        self.assertEqual(1, len(await self._public()))

    async def test_only_http_links_are_accepted(self) -> None:
        reply = await self._create(url="javascript:alert(1)")
        self.assertFalse(reply["ok"])
        self.assertEqual([], await self._public())

    async def test_a_new_logo_replaces_the_file_and_a_delete_takes_it_along(self) -> None:
        sponsor_id = (await self._create())["data"]["id"]
        first = (await self._upload(sponsor_id))["data"]["logo_url"]
        second = (await self._upload(sponsor_id, PNG + b"\x01"))["data"]["logo_url"]
        self.assertNotEqual(first, second)
        self.assertEqual({second.removeprefix("https://cdn.test/")}, self.bucket.objects)

        reply = await self._call("rpc.tournament.sponsors.delete", sponsor_id)
        self.assertTrue(reply["ok"], reply)
        self.assertEqual(set(), self.bucket.objects)
        self.assertEqual([], await self._public())

    async def test_every_write_stales_the_cached_overview(self) -> None:
        sponsor_id = (await self._create())["data"]["id"]
        await self.dispatcher.do_update(
            {
                "entity": "tournament_sponsor",
                "id": sponsor_id,
                "identity": self._identity("update"),
                "payload": {"label": "General partner"},
            }
        )
        await self._upload(sponsor_id)
        await self._call("rpc.tournament.sponsors.logo_delete", sponsor_id)
        await self._call("rpc.tournament.sponsors.delete", sponsor_id)
        async with self.Session() as s:
            payloads = await s.scalars(
                sa.select(WorkspaceEvent.payload).where(
                    WorkspaceEvent.tournament_id == self.tournament_id,
                    WorkspaceEvent.event_type == INVALIDATION_EVENT_TYPE,
                )
            )
            stale = [payload for payload in payloads if Resource.TOURNAMENT_DETAIL.value in payload["resources"]]
        self.assertEqual(5, len(stale))
