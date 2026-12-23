"""The lock of a ``versioned(lock=True)`` read: one computation across processes, and a dead holder blocks nobody long.

Each decorated copy of a read stands for one process: cashews already collapses the concurrent calls of one copy.
"""

from __future__ import annotations

import asyncio
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

backend_root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(backend_root))

from cashews import cache  # noqa: E402

from shared.services import cache_generations  # noqa: E402
from shared.testing.cache import configure_test_cache  # noqa: E402

DAY = 24 * 60 * 60


class VersionedLockTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        configure_test_cache()
        await cache.clear()

    def process(self, compute: Callable[[], Awaitable[int]]) -> Callable[[int], Awaitable[int]]:
        @cache_generations.versioned(generations=("test:{n}",), key="backend:locked_read:{n}", ttl=DAY, lock=True)
        async def read(n: int) -> int:
            return await compute()

        return read

    async def test_a_holder_that_died_delays_a_reader_by_the_lease_not_by_the_results_ttl(self) -> None:
        async def dies() -> int:
            started.set()
            await asyncio.Event().wait()
            return 1

        async def two() -> int:
            return 2

        started = asyncio.Event()
        with patch.object(cache_generations, "_LOCK_LEASE_SECONDS", 0.3):
            dead, alive = self.process(dies), self.process(two)
        holder = asyncio.create_task(dead(7))
        self.addCleanup(holder.cancel)
        await started.wait()

        reader = asyncio.create_task(alive(7))
        await asyncio.sleep(0.1)
        self.assertFalse(reader.done(), "the lock was not held")
        self.assertEqual(2, await asyncio.wait_for(reader, timeout=2))

    async def test_concurrent_misses_of_several_processes_compute_once(self) -> None:
        computed = 0

        async def compute() -> int:
            nonlocal computed
            computed += 1
            await asyncio.sleep(0.05)
            return computed

        processes = [self.process(compute) for _ in range(3)]
        self.assertEqual([1] * 6, await asyncio.gather(*(read(7) for read in processes for _ in range(2))))
        self.assertEqual(1, await processes[0](7))
