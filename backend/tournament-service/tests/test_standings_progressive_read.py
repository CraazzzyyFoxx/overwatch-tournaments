"""The stored round history is the sole source of both fields in a standings response."""

from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from shared.core import enums
from shared.models.tournament.stage import Stage
from shared.models.tournament.standings import Standing
from src.services.standings.flows import flows_service


class ProgressiveStandingReadTests(IsolatedAsyncioTestCase):
    async def test_round_history_and_score_survive_storage_and_disappear_when_disabled(self) -> None:
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as conn:
            conn.exec_driver_sql("ATTACH DATABASE ':memory:' AS tournament")
            Standing.__table__.create(conn)
        cases = (
            ({}, True, 0.0),
            ({"1": 0.5, "2": 1.5, "3": 1.5}, True, 3.5),
            ({"1": 0.5}, False, None),  # Rule disabled before the next recalculation.
            (None, False, None),
        )
        for rounds, enabled, score in cases:
            with self.subTest(rounds=rounds, enabled=enabled), Session(engine) as db:
                row = Standing(id=1, tournament_id=1, stage_id=1, team_id=1, position=1, matches=0, points=0)
                row.progressive_rounds = rounds
                db.add(row)
                db.flush()
                db.refresh(row)
                db.expunge(row)
                if rounds is None:
                    self.assertEqual(db.scalar(sa.select(Standing.id).where(Standing.progressive_rounds.is_(None))), 1)

                order = ["points", "progressive_score"] if enabled else ["points"]
                row.stage = Stage(id=1, stage_type=enums.StageType.SWISS, tiebreak_order=order)
                async with AsyncSession() as session:
                    read = await flows_service.to_pydantic(session, row, [], bye_rounds={})
                wire = read.model_dump(mode="json", exclude_none=True)
                if enabled:
                    self.assertEqual(wire["progressive_rounds"], rounds)
                    self.assertEqual(wire["tb_metrics"]["progressive_score"], score)
                else:
                    self.assertNotIn("progressive_rounds", wire)
                    self.assertNotIn("progressive_score", wire["tb_metrics"])
