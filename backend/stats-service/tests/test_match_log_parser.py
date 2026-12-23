from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "stats-service"))


models = importlib.import_module("shared.models")
from shared.repository.stats import _bulk_insert


class BulkInsertTests(IsolatedAsyncioTestCase):
    """The native Core writer retains explicit NULL entity keys in one batch."""

    async def test_rows_with_and_without_hero_share_one_statement(self) -> None:
        engine = sa.create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        statements: list[tuple[str, bool]] = []

        @sa.event.listens_for(engine, "before_cursor_execute")
        def _record(_conn, _cursor, statement, _params, _ctx, executemany):  # noqa: ANN001, ANN202
            statements.append((statement, executemany))

        with engine.begin() as conn:
            conn.exec_driver_sql("ATTACH DATABASE ':memory:' AS stats")
            conn.exec_driver_sql(
                "CREATE TABLE stats.event (id INTEGER PRIMARY KEY, match_id BIGINT, segment INTEGER, t FLOAT,"
                " type_id BIGINT, actor_member_id BIGINT, entity_id BIGINT, entity_kind VARCHAR)"
            )
        statements.clear()

        rows = [
            {
                "match_id": 1,
                "segment": 1,
                "t": t,
                "type_id": type_id,
                "actor_member_id": 3,
                "entity_id": None,
            }
            for type_id, t in ((1, 4.0), (2, 1.0))
        ]
        rows.insert(1, {**rows[0], "entity_id": 9, "type_id": 3, "t": 60.0})

        with Session(engine) as session:
            await _bulk_insert(SimpleNamespace(execute=_sync_execute(session)), models.StatsEvent, rows)
            session.commit()
            stored = session.execute(
                sa.select(models.StatsEvent.entity_id, models.StatsEvent.t).order_by(models.StatsEvent.t)
            ).all()

        self.assertEqual([(None, 1.0), (None, 4.0), (9, 60.0)], [(hero_id, t) for hero_id, t in stored])
        inserts = [(statement, many) for statement, many in statements if statement.lstrip().startswith("INSERT")]
        self.assertEqual(1, len(inserts), inserts)
        self.assertTrue(inserts[0][1], "the batch must go out as one executemany")
        self.assertIn("entity_id", inserts[0][0])


def _sync_execute(session: Session):  # noqa: ANN202
    async def execute(statement, params=None):  # noqa: ANN001, ANN202
        return session.execute(statement, params)

    return execute
