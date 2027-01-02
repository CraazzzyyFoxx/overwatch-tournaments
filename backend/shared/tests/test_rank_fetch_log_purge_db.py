"""The rank fetch-log purges: they run as soon as a worker starts, and delete a backlog in batches, one game's rows only."""

from __future__ import annotations

import asyncio
import os
import sys
import time
from datetime import UTC, datetime, timedelta
from types import ModuleType
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared.disciplines import rank_collection
from shared.disciplines.deadlock import collector as deadlock
from shared.disciplines.lol import collector as lol
from shared.disciplines.marvel_rivals import collector as marvel_rivals
from shared.disciplines.overwatch.collector import scheduler as overwatch
from shared.models import RankFetchLog
from shared.testing import create_test_async_engine
from shared.testing.db import ensure_test_postgres


@pytest.mark.parametrize("collector", [overwatch, deadlock, lol, marvel_rivals], ids=lambda m: m.__name__)
def test_the_purge_runs_at_startup_even_when_startup_holds_the_loop(
    collector: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    ran: list[bool] = []

    async def purge() -> None:
        ran.append(True)

    monkeypatch.setattr(collector, "run_fetch_log_purge", purge)

    async def main() -> None:
        collector.start_scheduler()
        time.sleep(1.1)  # noqa: ASYNC251 -- the rest of a worker's startup, past APScheduler's default grace of 1 s
        await asyncio.sleep(0.05)
        collector.shutdown_scheduler()

    asyncio.run(main())
    assert ran == [True]


class PurgeFetchLogTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        self.game = f"purge-{os.getpid()}"

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(RankFetchLog).where(RankFetchLog.discipline.startswith(self.game)))
            await s.commit()
        await self.engine.dispose()

    async def test_old_rows_of_one_game_go_batch_by_batch(self) -> None:
        cutoff = datetime.now(UTC) - timedelta(days=7)
        old, recent = cutoff - timedelta(hours=1), cutoff + timedelta(hours=1)
        rows = [(self.game, f"old-{i}", old) for i in range(5)]
        rows += [(self.game, "recent", recent), (f"{self.game}-other", "other", old)]
        async with self.Session() as s:
            s.add_all(
                RankFetchLog(discipline=game, handle=handle, status="ok", source="scheduled", created_at=at)
                for game, handle, at in rows
            )
            await s.commit()

        with patch.object(rank_collection, "FETCH_LOG_PURGE_BATCH", 2):
            deleted = await rank_collection.purge_fetch_log(self.Session, discipline=self.game, cutoff=cutoff)

        self.assertEqual(5, deleted)
        async with self.Session() as s:
            left = await s.scalars(
                sa.select(RankFetchLog.handle)
                .where(RankFetchLog.discipline.startswith(self.game))
                .order_by(RankFetchLog.handle)
            )
            self.assertEqual(["other", "recent"], list(left))
