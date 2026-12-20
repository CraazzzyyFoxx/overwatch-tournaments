"""0-0 encounters must not divide by zero in tournament winrate SQL.

OWT-TOURNAMENTS-29M: ``sum(maps_won) / (sum(won)+sum(lost))`` is 0/0 when a
player's only encounters are unplayed/0-0, and Postgres aborts the whole
profile query with DivisionByZeroError.
"""

from __future__ import annotations

import inspect
from unittest import IsolatedAsyncioTestCase

from sqlalchemy.dialects import postgresql

from src.services.statistics.queries import StatisticsQueries


class _Capture:
    def all(self):
        return []


class _Session:
    def __init__(self) -> None:
        self.statement = None

    async def execute(self, statement):
        self.statement = statement
        return _Capture()


class TournamentWinrateNullifTests(IsolatedAsyncioTestCase):
    async def test_winrate_sql_nullif_protects_zero_maps(self) -> None:
        session = _Session()
        await StatisticsQueries.of("overwatch").get_tournament_winrates(session, 1)
        sql = str(session.statement.compile(dialect=postgresql.dialect())).lower()
        self.assertIn("nullif", sql)

    def test_leaderboard_winrate_uses_nullif(self) -> None:
        self.assertIn("nullif", inspect.getsource(StatisticsQueries.get_top_winrate_players).lower())
