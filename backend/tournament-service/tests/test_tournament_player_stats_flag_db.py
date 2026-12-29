"""``has_player_stats`` on the tournaments list: only a tournament whose statistics rank somebody links to its MVPs."""

from __future__ import annotations

import asyncio

import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from src import schemas
from src.services.tournament.flows import flows_service


def test_only_tournaments_that_rank_somebody_say_so(stats_parity_database) -> None:
    url, ids = stats_parity_database

    async def run() -> tuple[dict[int, bool | None], set[bool | None]]:
        engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
        try:
            async with AsyncSession(engine, expire_on_commit=False) as session:
                # Career 1 lost its logs; career 2 kept them, without a single MVP placement in them.
                await session.execute(
                    sa.text("DELETE FROM stats.match WHERE encounter_id = :id"), {"id": ids["encounter_career_1"]}
                )
                await session.execute(
                    sa.text(
                        "UPDATE stats.match_line l SET values[d.slot] = NULL FROM stats.stat_def d, stats.match m "
                        "WHERE d.discipline = 'overwatch' AND d.code = 'impact_rank' AND m.id = l.match_id "
                        "AND m.encounter_id = :id"
                    ),
                    {"id": ids["encounter_career_2"]},
                )

                async def flags(entities: list[str]) -> dict[int, bool | None]:
                    params = schemas.TournamentPaginationSortSearchParams(
                        page=1, per_page=50, sort="start_date", entities=entities
                    )
                    page = await flows_service.get_all(session, params)
                    return {row.id: row.has_player_stats for row in page.results}

                return await flags(["player_stats"]), set((await flags([])).values())
        finally:
            await engine.dispose()

    flags, unasked = asyncio.run(run())
    assert {key: flags[ids[key]] for key in ("tournament", *(f"tournament_career_{i}" for i in (1, 2, 3)))} == {
        "tournament": True,
        "tournament_career_1": False,
        "tournament_career_2": False,
        "tournament_career_3": True,
    }
    assert unasked == {None}
