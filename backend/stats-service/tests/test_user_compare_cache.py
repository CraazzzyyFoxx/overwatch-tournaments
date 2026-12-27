from __future__ import annotations

import asyncio
import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from cashews import cache

from shared.schemas.role import RoleRef
from shared.testing.cache import configure_test_cache

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "stats-service"))


flows = importlib.import_module("src.services.user.service")
schemas = importlib.import_module("src.schemas")
enums = importlib.import_module("shared.core.enums")
division_grid = importlib.import_module("shared.division_grid")
user_cache = importlib.import_module("shared.services.user_cache")
caching = importlib.import_module("src.core.caching")
users = flows.UserService.of("overwatch")


def _grid(version_id: int = 17):
    return division_grid.DivisionGrid(version_id=version_id, tiers=())


class UserCompareCacheTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        configure_test_cache()
        await cache.clear()

    async def test_overall_cache_ignores_runtime_session_and_uses_grid_version(self) -> None:
        response = {"result": "overall"}
        compute = AsyncMock(return_value=response)
        params = schemas.UserCompareParams(
            baseline="cohort", role=RoleRef(dimension="player_role", role="support"), div_min=4, div_max=9
        )

        with patch.object(users, "get_compare", compute):
            first = await users.get_compare_cached(object(), 101, params, grid=_grid(17))
            second = await users.get_compare_cached(object(), 101, params, grid=_grid(17))
            third = await users.get_compare_cached(object(), 101, params, grid=_grid(18))

        self.assertEqual(first, response)
        self.assertEqual(second, response)
        self.assertEqual(third, response)
        self.assertEqual(2, compute.await_count)

    async def test_a_pair_keeps_its_role_and_the_global_baseline_drops_it(self) -> None:
        compute = AsyncMock(return_value={"result": "pair"})
        role = RoleRef(dimension="player_role", role="support")
        with patch.object(users, "get_compare", compute):
            for baseline, target in (("target_user", 9), ("global", None)):
                params = schemas.UserCompareParams(baseline=baseline, target_user_id=target, role=role, div_min=4)
                await users.get_compare_cached(object(), 101, params, grid=_grid(17))

        pair, everyone = (call.args[2] for call in compute.await_args_list)
        self.assertEqual(("support", None), (pair.role.role, pair.div_min))
        self.assertIsNone(everyone.role)

    async def test_two_workspaces_sharing_a_grid_version_do_not_share_an_entry(self) -> None:
        """``grid_version`` alone is not a workspace: two workspaces can sit on the
        same version while comparing different tournaments."""
        compute = AsyncMock(return_value={"result": "scoped"})
        params = schemas.UserCompareParams(baseline="global")

        with patch.object(users, "get_compare", compute):
            await users.get_compare_cached(object(), 101, params, grid=_grid(17), workspace_id=1)
            await users.get_compare_cached(object(), 101, params, grid=_grid(17), workspace_id=1)
            await users.get_compare_cached(object(), 101, params, grid=_grid(17), workspace_id=2)
            await users.get_compare_cached(object(), 101, params, grid=_grid(17))

        self.assertEqual(3, compute.await_count)

    async def test_hero_cache_keys_the_workspace_apart(self) -> None:
        compute = AsyncMock(return_value=object())
        params = schemas.UserCharacterCompareParams(baseline="global", stats=[enums.LogStatsName.Eliminations])

        with patch.object(users, "get_hero_compare", compute):
            await users.get_hero_compare_cached(object(), 202, params, grid=_grid(), workspace_id=1)
            await users.get_hero_compare_cached(object(), 202, params, grid=_grid(), workspace_id=1)
            await users.get_hero_compare_cached(object(), 202, params, grid=_grid(), workspace_id=2)

        self.assertEqual(2, compute.await_count)

    async def test_two_disciplines_never_share_an_entry(self) -> None:
        """The same subject, ids and workspace in another game is another read, not a cache hit of the first."""
        league = flows.UserService.of("lol")
        overwatch_compute = AsyncMock(return_value={"game": "overwatch"})
        league_compute = AsyncMock(return_value={"game": "lol"})
        params = schemas.UserCompareParams(baseline="global")

        with patch.object(users, "get_compare", overwatch_compute), patch.object(league, "get_compare", league_compute):
            first = await users.get_compare_cached(object(), 505, params, grid=_grid(), workspace_id=1)
            second = await league.get_compare_cached(object(), 505, params, grid=_grid(), workspace_id=1)

        self.assertEqual(({"game": "overwatch"}, {"game": "lol"}), (first, second))
        self.assertEqual((1, 1), (overwatch_compute.await_count, league_compute.await_count))

    async def test_any_users_edit_misses_both_compare_namespaces(self) -> None:
        # Global/cohort baselines move when ANY user changes, so a merge of 7 into 9 misses 101's compares too.
        overall = AsyncMock(return_value={"result": "overall"})
        hero = AsyncMock(return_value={"result": "hero"})
        overall_params = schemas.UserCompareParams(baseline="global")
        hero_params = schemas.UserCharacterCompareParams(baseline="global", stats=[enums.LogStatsName.Eliminations])

        async def read_both() -> None:
            await users.get_compare_cached(object(), 101, overall_params, grid=_grid(), workspace_id=1)
            await users.get_hero_compare_cached(object(), 101, hero_params, grid=_grid(), workspace_id=1)

        with patch.object(users, "get_compare", overall), patch.object(users, "get_hero_compare", hero):
            await read_both()
            await read_both()
            await user_cache.invalidate_user_caches(7, 9)
            await read_both()

        self.assertEqual((2, 2), (overall.await_count, hero.await_count))

    def test_cache_configuration_registers_the_lock_namespace(self) -> None:
        with patch.object(caching.cache, "setup") as setup:
            caching.configure_cache()

        self.assertTrue(
            any(call.kwargs.get("prefix") == "lock:" for call in setup.call_args_list),
            msg="cashews lock=True needs a routable lock: backend",
        )

    def test_cache_configuration_registers_the_lock_ping_namespace(self) -> None:
        """``Backend.lock()`` pings with ``b"LOCK"`` and cashews routes that
        message as a key, so the probe needs its own routable backend."""
        with patch.object(caching.cache, "setup") as setup:
            caching.configure_cache()

        prefixes = {call.kwargs.get("prefix") for call in setup.call_args_list}
        self.assertIn("LOCK", prefixes, msg="cashews lock() health-probes ping(b'LOCK')")

    async def test_a_lock_held_by_another_replica_still_serves_the_read(self) -> None:
        """The production failure, end to end.

        ``@cache(lock=True)`` only probes the connection when ``set_lock`` loses
        the race, and cashews' in-process ``thunder_protection`` collapses
        same-key concurrency — so contention only ever happens ACROSS replicas,
        against the shared Redis. Simulated here by planting the herd-lock key
        before the call. Registering ``lock:`` alone left the probe unroutable and
        turned every contended read into ``NotConfiguredError`` (1146 events).
        """
        for prefix in caching.CACHE_PING_PREFIXES:
            cache.setup("mem://", prefix=prefix)

        @cache(ttl="60s", key="contended:{n}", prefix="backend:", lock=True)
        async def cached(n: int) -> int:
            return n * 2

        # Short expiry so the stampede wait ends instead of hanging the test.
        await cache.set_lock("lock:contended:7", "other-replica", expire=0.3)

        self.assertEqual(14, await asyncio.wait_for(cached(7), timeout=5))

    async def test_hero_cache_normalizes_stat_order_and_deduplicates(self) -> None:
        response = object()
        compute = AsyncMock(return_value=response)
        first_params = schemas.UserCharacterCompareParams(
            baseline="global",
            left_entity_id=1,
            right_entity_id=2,
            stats=[enums.LogStatsName.Deaths, enums.LogStatsName.Eliminations],
        )
        second_params = schemas.UserCharacterCompareParams(
            baseline="global",
            left_entity_id=1,
            right_entity_id=2,
            stats=[
                enums.LogStatsName.Eliminations,
                enums.LogStatsName.Deaths,
                enums.LogStatsName.Eliminations,
            ],
        )

        with patch.object(users, "get_hero_compare", compute):
            await users.get_hero_compare_cached(object(), 202, first_params, grid=_grid())
            await users.get_hero_compare_cached(object(), 202, second_params, grid=_grid())

        compute.assert_awaited_once()

    async def test_wire_stat_codes_are_the_games_declared_character_stats(self) -> None:
        """Codes arrive as plain strings: declared ones are read, a team stat or an undeclared code is a 422."""
        compute = AsyncMock(return_value=object())
        wire = schemas.UserCharacterCompareParams(baseline="global", stats=["eliminations", "deaths"])
        with patch.object(users, "get_hero_compare", compute):
            await users.get_hero_compare_cached(object(), 202, wire, grid=_grid())
            self.assertEqual(
                [enums.LogStatsName.Deaths, enums.LogStatsName.Eliminations],
                sorted(compute.await_args.args[2].stats),
            )
            for service, stats in (
                (users, ["score"]),
                (users, ["eliminations", "nope"]),
                (flows.UserService.of("lol"), ["eliminations"]),
            ):
                params = schemas.UserCharacterCompareParams(baseline="global", stats=stats)
                with self.assertRaises(flows.errors.ApiHTTPException) as raised:
                    await service.get_hero_compare_cached(object(), 202, params, grid=_grid())
                self.assertEqual(422, raised.exception.status_code)
                self.assertEqual("stat_not_declared", raised.exception.detail[0]["code"])
        compute.assert_awaited_once()

    async def test_no_named_stats_reads_the_games_own_vocabulary(self) -> None:
        """Omitted stats default to the game's declared comparable stats; League declares none, so it compares none."""
        league = flows.UserService.of("lol")
        compute = AsyncMock(return_value=object())
        params = schemas.UserCharacterCompareParams(baseline="target_user", target_user_id=9)
        with patch.object(users, "get_hero_compare", compute), patch.object(league, "get_hero_compare", compute):
            await users.get_hero_compare_cached(object(), 202, params, grid=_grid())
            overwatch_stats = set(compute.await_args.args[2].stats)
            await league.get_hero_compare_cached(object(), 202, params, grid=_grid())
            league_stats = compute.await_args.args[2].stats
        self.assertIn(enums.LogStatsName.Eliminations, overwatch_stats)
        self.assertNotIn(enums.LogStatsName.HeroTimePlayed, overwatch_stats)
        self.assertEqual([], league_stats)

        # The uncached compute itself: a League comparison reads no stat and reports no metric.
        reads = AsyncMock(return_value=(1200.0, {}))
        with (
            patch.object(
                league, "get", AsyncMock(side_effect=lambda _s, uid, _e: SimpleNamespace(id=uid, name=f"u{uid}"))
            ),
            patch.object(league.compare, "get_compare_catalog_entities", AsyncMock(return_value=(None, None, None))),
            patch.object(league.compare, "get_user_hero_compare_stats", reads),
            patch.object(league.compare, "get_head_to_head", AsyncMock(return_value=(0, 0, 0))),
        ):
            response = await league.get_hero_compare(object(), 202, params, grid=_grid())
        self.assertEqual([], response.metrics)
        self.assertEqual([[], []], [call.kwargs["stats"] for call in reads.await_args_list])

    async def test_subjects_share_one_hero_baseline(self) -> None:
        stat = enums.LogStatsName.Eliminations
        baseline = AsyncMock(
            return_value=({7: 1200.0, 8: 600.0, 9: 599.0}, {(7, stat): 10.0, (8, stat): 20.0, (9, stat): 99.0})
        )
        subject = AsyncMock(return_value=(1200.0, {stat: 30.0}))
        params = schemas.UserCharacterCompareParams(baseline="global", stats=[stat])
        with (
            patch.object(users, "get", AsyncMock(side_effect=lambda _s, id, _e: SimpleNamespace(id=id, name=str(id)))),
            patch.object(users.compare, "get_users_hero_compare_stats", baseline),
            patch.object(users.compare, "get_user_hero_compare_stats", subject),
        ):
            first = await users.get_hero_compare_cached(AsyncMock(), 7, params, grid=_grid())
            second = await users.get_hero_compare_cached(AsyncMock(), 11, params, grid=_grid())
            await users.get_hero_compare_cached(AsyncMock(), 7, params, grid=_grid(), workspace_id=1)

        self.assertEqual((2, 3), (baseline.await_count, subject.await_count))
        for response in (first, second):
            # Players under 10 minutes on the character stay out of the averages.
            self.assertEqual((2, 900.0), (response.baseline.sample_size, response.right_playtime_seconds))
            self.assertEqual((30.0, 15.0), (response.metrics[0].left_value, response.metrics[0].right_value))

    async def test_stampede_lock_computes_identical_request_once(self) -> None:
        entered = asyncio.Event()
        release = asyncio.Event()

        async def compute(*args, **kwargs):
            entered.set()
            await release.wait()
            return {"ok": True}

        params = schemas.UserCompareParams(baseline="global")
        with patch.object(users, "get_compare", AsyncMock(side_effect=compute)) as mocked:
            first = asyncio.create_task(users.get_compare_cached(object(), 303, params, grid=_grid()))
            await entered.wait()
            second = asyncio.create_task(users.get_compare_cached(object(), 303, params, grid=_grid()))
            await asyncio.sleep(0)
            release.set()
            self.assertEqual(await first, {"ok": True})
            self.assertEqual(await second, {"ok": True})

        mocked.assert_awaited_once()

    async def test_exceptions_are_not_cached(self) -> None:
        params = schemas.UserCompareParams(baseline="global")
        compute = AsyncMock(side_effect=RuntimeError("boom"))

        with patch.object(users, "get_compare", compute):
            with self.assertRaisesRegex(RuntimeError, "boom"):
                await users.get_compare_cached(object(), 404, params, grid=_grid())
            with self.assertRaisesRegex(RuntimeError, "boom"):
                await users.get_compare_cached(object(), 404, params, grid=_grid())

        self.assertEqual(2, compute.await_count)
