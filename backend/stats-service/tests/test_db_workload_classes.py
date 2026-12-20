"""stats-service's two engines: each session runs its class, and a read's large aggregate gets an olap session without
holding the request's connection or, on a cache hit, an olap one."""

import asyncio
from typing import cast

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import QueuePool

from shared.testing import ensure_test_postgres
from src.core import config, db
from src.rpc import _common as c


async def _setting(session: AsyncSession, name: str) -> str:
    return (await session.execute(sa.text("SELECT current_setting(:name)"), {"name": name})).scalar_one()


def _checked_out(engine: AsyncEngine) -> int:
    return cast(QueuePool, engine.pool).checkedout()


def test_each_engine_runs_its_class() -> None:
    ensure_test_postgres()

    async def run() -> list[tuple[str, str]]:
        async with db.async_session_maker() as oltp, db.olap_session_maker() as olap:
            return [(await _setting(s, "work_mem"), await _setting(s, "application_name")) for s in (oltp, olap)]

    assert asyncio.run(run()) == [
        (config.settings.db_oltp_work_mem, "stats:oltp"),
        (config.settings.db_olap_work_mem, "stats:olap"),
    ]


def test_olap_session_frees_the_request_connection_and_connects_on_first_statement() -> None:
    ensure_test_postgres()

    async def run() -> tuple[int, int, str, int]:
        async with db.async_session_maker() as session:
            await session.execute(sa.text("SELECT 1"))
            async with c.olap(session) as olap:
                request_held = _checked_out(db.async_engine)
                olap_before = _checked_out(db.olap_engine)  # what a cache hit costs: nothing
                work_mem = await _setting(olap, "work_mem")
                olap_after = _checked_out(db.olap_engine)
        return request_held, olap_before, work_mem, olap_after

    assert asyncio.run(run()) == (0, 0, config.settings.db_olap_work_mem, 1)
