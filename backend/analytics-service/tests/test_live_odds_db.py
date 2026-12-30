"""The stored title odds of a tournament: who replaces whom.

Real Postgres. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

import asyncio
import uuid

from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.repository import AnalyticsTournamentOddsRepository
from shared.testing.db import real_db_sessionmaker

odds_repo = AnalyticsTournamentOddsRepository()


def _run(check) -> None:
    async def main() -> None:
        async with real_db_sessionmaker() as factory, factory.kw["bind"].connect() as conn:
            outer = await conn.begin()
            sessions = async_sessionmaker(conn, expire_on_commit=False, join_transaction_mode="create_savepoint")
            try:
                async with sessions() as session:
                    await check(session)
            finally:
                await outer.rollback()

    asyncio.run(main())


async def _tournament(session) -> models.Tournament:
    key = uuid.uuid4().hex
    workspace = models.Workspace(slug=key, name=key, verification_status="trusted")
    session.add(workspace)
    await session.flush()
    tournament = models.Tournament(workspace_id=workspace.id, name=key, slug=key, discipline="overwatch")
    session.add(tournament)
    await session.flush()
    return tournament


def test_an_older_generation_never_replaces_a_newer_one() -> None:
    async def check(session) -> None:
        tournament = await _tournament(session)
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        assert await odds_repo.upsert(session, {**row, "generation": 5})
        assert not await odds_repo.upsert(session, {**row, "generation": 4, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "ready"
        # The same generation may be stored again.
        assert await odds_repo.upsert(session, {**row, "generation": 5, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "failed"

    _run(check)


def test_a_run_without_start_chances_keeps_the_stored_ones() -> None:
    async def check(session) -> None:
        tournament = await _tournament(session)
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        await odds_repo.upsert(session, {**row, "generation": 1, "start": {"7": 0.25}})
        await odds_repo.upsert(session, {**row, "generation": 2, "start": {"7": 0.5}})
        await odds_repo.upsert(session, {**row, "generation": 3, "start": None})
        await odds_repo.upsert(session, {**row, "generation": 4})
        stored = await odds_repo.get(session, tournament.id)
        assert (stored.generation, stored.start) == (4, {"7": 0.5})

    _run(check)
