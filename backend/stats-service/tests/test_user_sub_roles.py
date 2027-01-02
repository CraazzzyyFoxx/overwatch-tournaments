"""The played sub-role read without a database: precedence, the cache and the id list."""

from __future__ import annotations

from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

from cashews import cache

from shared.core.errors import BaseAPIException
from shared.schemas.events import CacheInvalidatedEvent
from shared.services.realtime import Resource
from shared.services.realtime.consumer import invalidate_from_event
from shared.testing.cache import configure_test_cache
from src.rpc.users import MAX_SUB_ROLE_USERS, _user_ids
from src.services.user.service import UserService

users = UserService.of("overwatch")


async def _tournament_write(*resources: Resource, tournament_id: int = 42) -> None:
    await invalidate_from_event(
        CacheInvalidatedEvent(scope_kind="tournament", scope_id=tournament_id, resources=[str(r) for r in resources])
    )


class SubRolesTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        configure_test_cache()
        await cache.clear()

    def stub(self, service: UserService, play: dict, labels: dict) -> tuple[AsyncMock, AsyncMock]:
        hero_seconds, organizer_labels = AsyncMock(return_value=play), AsyncMock(return_value=labels)
        patcher = patch.multiple(service.sub_roles, hero_seconds=hero_seconds, organizer_labels=organizer_labels)
        patcher.start()
        self.addCleanup(patcher.stop)
        return hero_seconds, organizer_labels

    async def read(self, *user_ids: int) -> dict[int, dict[str, str]]:
        found = await users.get_sub_roles(object(), user_ids)
        return {user.user_id: user.sub_roles for user in found.users}

    async def test_an_organizers_label_beats_play(self) -> None:
        self.stub(users, {(1, "damage"): {"soldier-76": 7200.0}}, {(1, "damage"): "flex"})
        self.assertEqual({1: {"damage": "flex"}}, await self.read(1))

    async def test_play_fills_the_roles_nobody_named(self) -> None:
        self.stub(users, {(1, "support"): {"mercy": 7200.0}}, {(1, "damage"): "flex"})
        self.assertEqual({1: {"damage": "flex", "support": "light_heal"}}, await self.read(1))

    async def test_under_an_hour_and_no_label_is_absent(self) -> None:
        self.stub(users, {(1, "damage"): {"soldier-76": 1800.0}}, {})
        self.assertEqual({}, await self.read(1))

    async def test_a_game_without_models_is_empty(self) -> None:
        lol = UserService.of("lol")
        hero_seconds, organizer_labels = self.stub(lol, {}, {})
        self.assertEqual([], (await lol.get_sub_roles(object(), [1])).users)
        hero_seconds.assert_not_awaited()
        organizer_labels.assert_not_awaited()

    async def test_the_id_list_is_one_cache_entry_and_a_roster_write_drops_it(self) -> None:
        hero_seconds, _ = self.stub(users, {(2, "damage"): {"genji": 7200.0}}, {})
        self.assertEqual({2: {"damage": "projectile"}}, await self.read(2, 1, 2))
        self.assertEqual({2: {"damage": "projectile"}}, await self.read(1, 2))
        self.assertEqual(1, hero_seconds.await_count)
        await _tournament_write(Resource.TOURNAMENT_STANDINGS)
        await self.read(1, 2)
        self.assertEqual(1, hero_seconds.await_count)
        await _tournament_write(Resource.TOURNAMENT_TEAMS)
        await self.read(1, 2)
        self.assertEqual(2, hero_seconds.await_count)
        # All that hiding a workspace bumps: its labels must not outlive that.
        await _tournament_write(Resource.TOURNAMENT_DETAIL)
        await self.read(1, 2)
        self.assertEqual(3, hero_seconds.await_count)


class UserIdsTests(TestCase):
    def test_bad_id_lists_are_refused(self) -> None:
        too_many = [str(n) for n in range(1, MAX_SUB_ROLE_USERS + 2)]
        for raw in (None, [], ["x"], ["0"], ["-1"], ["1", str(2**63)], too_many):
            with self.subTest(raw=raw), self.assertRaises(BaseAPIException) as refused:
                _user_ids({"query": {} if raw is None else {"user_id": raw}})
            self.assertEqual(422, refused.exception.status_code)
        self.assertEqual([1], _user_ids({"query": {"user_id": ["1", "1"]}}))
        self.assertEqual([2**63 - 1], _user_ids({"query": {"user_id": [str(2**63 - 1)]}}))
