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


async def _class(session: AsyncSession) -> tuple[int, str]:
    """The session's work_mem in bytes (Postgres reports ``1024kB`` as ``1MB``) and its application_name."""
    row = (
        await session.execute(
            sa.text("SELECT pg_size_bytes(current_setting('work_mem')), current_setting('application_name')")
        )
    ).one()
    return row[0], row[1]


async def _bytes(session: AsyncSession, size: str) -> int:
    return (await session.execute(sa.text("SELECT pg_size_bytes(:size)"), {"size": size})).scalar_one()


def _checked_out(engine: AsyncEngine) -> int:
    return cast(QueuePool, engine.pool).checkedout()


def test_each_engine_runs_its_class() -> None:
    ensure_test_postgres()

    async def run() -> tuple[list[tuple[int, str]], list[tuple[int, str]]]:
        async with db.async_session_maker() as oltp, db.olap_session_maker() as olap:
            expected = [
                (await _bytes(oltp, config.settings.db_oltp_work_mem), "stats:oltp"),
                (await _bytes(oltp, config.settings.db_olap_work_mem), "stats:olap"),
            ]
            return [await _class(oltp), await _class(olap)], expected

    actual, expected = asyncio.run(run())
    assert actual == expected


def test_olap_session_frees_the_request_connection_and_connects_on_first_statement() -> None:
    ensure_test_postgres()

    async def run() -> tuple[int, int, str, int]:
        async with db.async_session_maker() as session:
            await session.execute(sa.text("SELECT 1"))
            async with c.olap(session) as olap:
                request_held = _checked_out(db.async_engine)
                olap_before = _checked_out(db.olap_engine)  # what a cache hit costs: nothing
                _, application_name = await _class(olap)
                olap_after = _checked_out(db.olap_engine)
        return request_held, olap_before, application_name, olap_after

    assert asyncio.run(run()) == (0, 0, "stats:olap", 1)
