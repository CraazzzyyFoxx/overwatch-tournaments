"""Cache behaviour + invalidation coverage for the /users/* read surface.

Guards two things that are easy to break silently:

* the per-flow ``@versioned`` keys actually memoize (and normalize their inputs), and
* every user read cache misses after *both* invalidation shapes (a tournament write → every user; a profile/identity
  edit → that user), so a longer TTL never serves stale data.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from cashews import cache

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "stats-service"))


flows = importlib.import_module("src.services.user.service")
statistics_service = importlib.import_module("src.services.statistics.service")
achievement_queries = importlib.import_module("src.services.achievement_reads.queries")
enums = importlib.import_module("shared.core.enums")
pagination = importlib.import_module("shared.core.pagination")
user_cache = importlib.import_module("shared.services.user_cache")
users = flows.UserService.of("overwatch")

from shared.schemas.events import CacheInvalidatedEvent  # noqa: E402
from shared.schemas.identity import PersonDisplayRead  # noqa: E402
from shared.services.realtime import Resource  # noqa: E402
from shared.services.realtime.consumer import invalidate_from_event  # noqa: E402
from shared.testing.cache import configure_test_cache  # noqa: E402


async def _tournament_write(*resources: Resource, tournament_id: int = 42) -> None:
    await invalidate_from_event(
        CacheInvalidatedEvent(scope_kind="tournament", scope_id=tournament_id, resources=[str(r) for r in resources])
    )


class _CacheTestBase(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        configure_test_cache()
        await cache.clear()


class _SummaryReads(_CacheTestBase):
    """``get_matches_summary`` stands in for every per-user read: all of them are keyed by ``user_generations``."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.opponents = AsyncMock(return_value=[])
        for patcher in (
            patch.object(users, "get", AsyncMock(return_value=SimpleNamespace(id=1, name="Player"))),
            patch.object(users.encounters, "get_user_opponents", self.opponents),
            patch.object(users.encounters, "get_user_stage_breakdown", AsyncMock(return_value=[])),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    async def read(self, *user_ids: int) -> int:
        """Read each user's summary; how many were rebuilt."""
        before = self.opponents.await_count
        for user_id in user_ids:
            await users.get_matches_summary(object(), user_id, workspace_id=1)
        return self.opponents.await_count - before


class UserCacheInvalidationTests(_SummaryReads):
    async def test_a_tournament_write_misses_every_users_reads(self) -> None:
        # The event does not name the users a tournament touched.
        self.assertEqual(2, await self.read(5, 6))
        for resource in (
            Resource.TOURNAMENT_STANDINGS,
            Resource.TOURNAMENT_TEAMS,
            Resource.TOURNAMENT_STRUCTURE,
            Resource.TOURNAMENT_DETAIL,
            Resource.TOURNAMENT_STAGES,
        ):
            await _tournament_write(resource)
            self.assertEqual(2, await self.read(5, 6), resource)

    async def test_a_score_report_or_a_registration_misses_no_users_reads(self) -> None:
        self.assertEqual(2, await self.read(5, 6))
        await _tournament_write(Resource.TOURNAMENT_ENCOUNTERS, Resource.TOURNAMENT_REGISTRATIONS)
        self.assertEqual(0, await self.read(5, 6))

    async def test_a_profile_edit_misses_only_the_subjects_reads(self) -> None:
        self.assertEqual(2, await self.read(5, 6))
        await user_cache.invalidate_user_caches(5)
        self.assertEqual(1, await self.read(5, 6))
        self.assertEqual(0, await self.read(5, 6))

    async def test_a_merge_misses_both_users_reads(self) -> None:
        self.assertEqual(3, await self.read(7, 9, 11))
        await user_cache.invalidate_user_caches(7, 9)
        self.assertEqual(2, await self.read(7, 9, 11))


class TournamentRanksCacheTests(_CacheTestBase):
    """One ranking per tournament serves every player's card, and only that tournament's writes rebuild it."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.compute = AsyncMock(return_value={"stats": {}, "mvp": {}, "winrate": {}})
        patcher = patch.object(users.statistics_queries, "get_tournament_ranks", self.compute)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def read(self, tournament_id: int = 42) -> int:
        """Read the tournament's ranking; how many times it was computed."""
        before = self.compute.await_count
        await users._tournament_ranks_cached(object(), tournament_id)
        return self.compute.await_count - before

    async def test_every_card_of_a_tournament_shares_one_ranking(self) -> None:
        self.assertEqual((1, 0), (await self.read(), await self.read()))

    async def test_a_publication_a_score_report_or_a_roster_change_reranks_the_tournament(self) -> None:
        # A parsed log emits encounters + standings; a score report or an admin match edit only encounters.
        for resources in (
            (Resource.TOURNAMENT_ENCOUNTERS, Resource.TOURNAMENT_STANDINGS),
            (Resource.TOURNAMENT_ENCOUNTERS,),
            (Resource.TOURNAMENT_STRUCTURE,),
            (Resource.TOURNAMENT_TEAMS,),
        ):
            await self.read()
            await _tournament_write(*resources)
            self.assertEqual(1, await self.read(), resources)

    async def test_another_tournaments_writes_keep_the_ranking(self) -> None:
        await self.read()
        await _tournament_write(*(r for r in Resource if r.startswith("tournament.")), tournament_id=43)
        self.assertEqual(0, await self.read())

    async def test_an_identity_edit_reranks_every_tournament(self) -> None:
        # A merge moves a workspace member to another player, and the ranking is keyed by player.
        await self.read(42)
        await self.read(43)
        await user_cache.invalidate_user_caches(5)
        self.assertEqual(2, await self.read(42) + await self.read(43))


class RecordsCacheTests(_CacheTestBase):
    """The all-time records are computed once and again only after a write that can move them."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.compute = AsyncMock(return_value=None)
        empty = AsyncMock(return_value=None)
        queries = SimpleNamespace(
            get_win_streak=self.compute,
            get_biggest_upset=empty,
            get_underdog_champion=empty,
            get_closest_final=empty,
            get_map_stat_records=AsyncMock(return_value=[]),
            get_most_mvps=empty,
            get_longest_map=empty,
        )
        patcher = patch.object(statistics_service.StatisticsQueries, "of", return_value=queries)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def read(self, discipline: str | None = "overwatch", workspace_id: int | None = None) -> int:
        """Read the records; how many times they were computed."""
        before = self.compute.await_count
        await statistics_service.statistics.get_records(object(), discipline=discipline, workspace_id=workspace_id)
        return self.compute.await_count - before

    async def test_each_game_and_workspace_has_its_own_records(self) -> None:
        scopes = [("overwatch", None), ("overwatch", 1), ("lol", None), (None, None), (None, 1)]
        self.assertEqual([1] * 5, [await self.read(*scope) for scope in scopes])
        self.assertEqual([0] * 5, [await self.read(*scope) for scope in scopes])

    async def test_a_match_a_tournament_or_a_user_edit_recomputes_them(self) -> None:
        await self.read()
        for resource in (
            Resource.TOURNAMENT_ENCOUNTERS,
            Resource.TOURNAMENT_STANDINGS,
            Resource.TOURNAMENT_TEAMS,
            Resource.TOURNAMENT_STRUCTURE,
            Resource.TOURNAMENT_DETAIL,
            Resource.TOURNAMENT_STAGES,
        ):
            await _tournament_write(resource)
            self.assertEqual((1, 0), (await self.read(), await self.read()), resource)
        await user_cache.invalidate_user_caches(5)
        self.assertEqual((1, 0), (await self.read(), await self.read()))
        await _tournament_write(Resource.TOURNAMENT_REGISTRATIONS)
        self.assertEqual(0, await self.read())


class RarityCacheTests(_CacheTestBase):
    """One rarity map per workspace, rebuilt when rosters, users or awards change and not by new standings."""

    async def read(self) -> int:
        """Read the map; how many statements that took."""
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(all=lambda: [(1, 0.5)])))
        rarity = await achievement_queries.queries._get_rarity_map(session, workspace_id=1)
        self.assertEqual({1: 0.5}, rarity)
        return session.execute.await_count

    async def test_only_a_write_it_counts_rebuilds_the_map(self) -> None:
        self.assertEqual((1, 0), (await self.read(), await self.read()))
        await _tournament_write(Resource.TOURNAMENT_STANDINGS, Resource.TOURNAMENT_ENCOUNTERS)
        self.assertEqual(0, await self.read())
        # A balancer export; an admin's roster edit or a deleted tournament; a merge; an award, override or rule.
        for write in (
            _tournament_write(Resource.TOURNAMENT_TEAMS),
            _tournament_write(Resource.TOURNAMENT_STRUCTURE),
            user_cache.invalidate_user_caches(5),
            user_cache.invalidate_after_commit(user_cache.ACHIEVEMENTS),
        ):
            await write
            self.assertEqual((1, 0), (await self.read(), await self.read()))


class CharactersCacheTests(_CacheTestBase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        # The reads under test cache whole payloads; naming the user is a database read these tests do not have.
        patcher = patch.object(
            flows, "load_person_displays", AsyncMock(return_value={101: PersonDisplayRead(name="Player")})
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _patch_deps(self):
        user = SimpleNamespace(id=101, name="Player")
        get_user = patch.object(users, "get", AsyncMock(return_value=user))
        compute = AsyncMock(return_value=[])
        svc = patch.multiple(
            users.profile,
            get_statistics_by_heroes=compute,
            get_statistics_by_heroes_all_values=AsyncMock(return_value=[]),
        )
        records = patch.object(users.encounters, "get_user_hero_records", AsyncMock(return_value=[]))
        return get_user, svc, compute, records

    async def test_repeat_request_is_served_from_cache(self) -> None:
        get_user, svc, compute, records = self._patch_deps()
        params = pagination.PaginationParams(page=1, per_page=10)
        stats = [enums.LogStatsName.Deaths, enums.LogStatsName.Eliminations]
        with get_user, svc, records:
            await users.get_heroes(object(), 101, params, stats, workspace_id=1)
            await users.get_heroes(object(), 101, params, stats, workspace_id=1)
            stored = [key async for key in cache.scan("backend:user_characters*")]
        compute.assert_awaited_once()
        # Versioned (rows gained fields).
        self.assertTrue(stored)
        self.assertTrue(all(key.startswith("backend:user_characters:v3:101:") for key in stored), stored)

    async def test_stats_order_and_duplicates_share_one_key(self) -> None:
        get_user, svc, compute, records = self._patch_deps()
        params = pagination.PaginationParams(page=1, per_page=10)
        with get_user, svc, records:
            await users.get_heroes(
                object(),
                101,
                params,
                [enums.LogStatsName.Deaths, enums.LogStatsName.Eliminations],
                workspace_id=1,
            )
            await users.get_heroes(
                object(),
                101,
                params,
                [enums.LogStatsName.Eliminations, enums.LogStatsName.Deaths, enums.LogStatsName.Eliminations],
                workspace_id=1,
            )
        compute.assert_awaited_once()

    async def test_pagination_is_part_of_the_key(self) -> None:
        get_user, svc, compute, records = self._patch_deps()
        stats = [enums.LogStatsName.Deaths]
        with get_user, svc, records:
            await users.get_heroes(
                object(), 101, pagination.PaginationParams(page=1, per_page=10), stats, workspace_id=1
            )
            await users.get_heroes(
                object(), 101, pagination.PaginationParams(page=2, per_page=10), stats, workspace_id=1
            )
        self.assertEqual(2, compute.await_count)


class MatchesSummaryCacheTests(_CacheTestBase):
    async def test_repeat_request_is_served_from_cache(self) -> None:
        user = SimpleNamespace(id=202, name="Player")
        opponents = AsyncMock(return_value=[])
        with (
            patch.object(users, "get", AsyncMock(return_value=user)),
            patch.object(users.encounters, "get_user_opponents", opponents),
            patch.object(users.encounters, "get_user_stage_breakdown", AsyncMock(return_value=[])),
        ):
            await users.get_matches_summary(object(), 202, workspace_id=1)
            await users.get_matches_summary(object(), 202, workspace_id=1)
            await users.get_matches_summary(object(), 202, workspace_id=2)  # different scope
        self.assertEqual(2, opponents.await_count)


class VersionedEncounterFamiliesTests(_CacheTestBase):
    async def test_both_encounter_families_miss_after_both_invalidation_shapes(self) -> None:
        """``user_encounters`` and ``user_tournament_encounters`` embed the native match header of one game, so their
        keys are versioned (``:v8:``); a subject's edit and a tournament write must both still reach them."""
        user = SimpleNamespace(id=404, name="Player")
        page = AsyncMock(return_value=([], 0))
        dossier = AsyncMock(return_value=[])
        params = pagination.PaginationSortParams(page=1, per_page=10, sort="played_at")
        with (
            patch.object(users, "get", AsyncMock(return_value=user)),
            patch.object(users.encounters, "get_user_encounters_paginated", page),
            patch.object(users.encounters, "get_user_encounter_matches_unpaginated", dossier),
        ):

            async def read() -> None:
                await users.get_encounters_by_user(object(), 404, params, workspace_id=1)
                await users.get_tournament_encounters(object(), 404, 7)

            await read()
            stored = sorted([key async for key in cache.scan("backend:*")])
            self.assertEqual(
                ["backend:user_encounters:v10:404:", "backend:user_tournament_encounters:v10:404:"],
                [key[: key.index("404:") + 4] for key in stored],
            )
            await read()
            await user_cache.invalidate_user_caches(404)
            await read()
            await _tournament_write(Resource.TOURNAMENT_STANDINGS)
            await read()
        self.assertEqual(3, page.await_count)
        self.assertEqual(3, dossier.await_count)


class CacheKeyShapeTests(_CacheTestBase):
    def test_no_cache_decorator_reintroduces_the_prefix_kwarg(self) -> None:
        """``prefix="backend:"`` next to a bare ``key="user_…"`` renders ``backend::user_…`` (cashews joins them with
        a colon). The prefix belongs in the key template."""
        domain = Path(__file__).resolve().parents[1] / "src" / "services"
        offenders = [
            path.relative_to(domain).as_posix()
            for path in domain.rglob("*.py")
            if 'prefix="backend:"' in path.read_text(encoding="utf-8")
        ]
        self.assertEqual([], offenders)
