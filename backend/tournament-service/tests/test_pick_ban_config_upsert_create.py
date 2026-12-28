"""``PickBanConfigService`` writes: the single upsert and the whole-set save.

The create path must not lazy-load its pool.

``config_repo.create`` flushes, so a freshly inserted ``PickBanConfig`` is
persistent with ``items``/``slots`` *unloaded*. The wholesale replacement then
assigned onto those collections, and SQLAlchemy lazy-loaded them first to work
out the ``delete-orphan`` diff — a SELECT emitted outside the greenlet under
asyncpg, i.e. ``MissingGreenlet`` on every first-time config upsert.

Asserted as "no SELECT against the child tables fires after the config INSERT",
which is exactly the condition that raised, and is driver-independent: no
aiosqlite in this environment, and a synchronous session would happily service
the lazy load instead of raising.
"""

from __future__ import annotations

import random
import sys
import warnings
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock

import sqlalchemy as sa
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))

from sqlalchemy.dialects.postgresql import ARRAY, JSONB  # noqa: E402

from shared import models  # noqa: E402
from shared.core.enums import (  # noqa: E402
    FirstBanRotation,
    FirstPickRule,
    MapVetoMode,
    PickBanKind,
)
from shared.core.errors import BaseAPIException  # noqa: E402
from shared.domain import pick_ban_rules as pbr  # noqa: E402
from shared.models.tournament.pick_ban import PickBanConfig  # noqa: E402
from shared.testing import create_sqlite_tables  # noqa: E402
from src.services.encounter.pick_ban_config import (  # noqa: E402
    ConfigSpec,
    PickBanConfigService,
    SlotSpec,
    rules_revision,
    serialize_pick_ban_config,
)


@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(type_, compiler, **kw):  # noqa: ANN001, ANN003, ANN202
    return "JSON"


@compiles(ARRAY, "sqlite")
def _compile_array_sqlite(type_, compiler, **kw):  # noqa: ANN001, ANN003, ANN202
    return "JSON"


@compiles(sa.BigInteger, "sqlite")
def _compile_bigint_sqlite(type_, compiler, **kw):  # noqa: ANN001, ANN003, ANN202
    return "INTEGER"


TABLE_NAMES = (
    "workspace",
    "tournament.tournament",
    "tournament.stage",
    "tournament.scrim_room",
    "tournament.pick_ban_config",
    "tournament.pick_ban_config_item",
    "tournament.pick_ban_config_slot",
    "tournament.pick_ban_config_slot_item",
)

TOURNAMENT_ID = 11
CHILD_TABLES = ("pick_ban_config_item", "pick_ban_config_slot", "pick_ban_config_slot_item")


class _AsyncSessionShim:
    """Async facade over a synchronous ``Session``; the service awaits only
    ``execute``/``scalar``/``scalars``/``delete``/``flush``."""

    def __init__(self, session: Session) -> None:
        self.sync_session = session

    async def execute(self, statement, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003, ANN202
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return self.sync_session.execute(statement, *args, **kwargs)

    async def flush(self, *args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return self.sync_session.flush(*args, **kwargs)

    async def scalar(self, statement):  # noqa: ANN001, ANN202
        return self.sync_session.scalar(statement)

    async def scalars(self, statement):  # noqa: ANN001, ANN202
        return self.sync_session.scalars(statement)

    async def delete(self, instance):  # noqa: ANN001, ANN202
        self.sync_session.delete(instance)

    def __getattr__(self, name):  # noqa: ANN001, ANN204
        return getattr(self.sync_session, name)


class _ConfigStoreCase(IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        metadata = models.Tournament.__table__.metadata
        tables = [metadata.tables[name] for name in TABLE_NAMES]
        self.engine = sa.create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        with self.engine.begin() as conn:
            for schema in sorted({table.schema for table in tables if table.schema}):
                conn.exec_driver_sql(f"ATTACH DATABASE ':memory:' AS {schema}")
            create_sqlite_tables(conn, tables)
        self.session = Session(self.engine)
        self.shim = _AsyncSessionShim(self.session)
        self.statements: list[str] = []

        @sa.event.listens_for(self.engine, "before_cursor_execute")
        def _record(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001, ANN202
            self.statements.append(" ".join(statement.split()))

        self.service = PickBanConfigService()

    def tearDown(self) -> None:
        self.session.close()
        self.engine.dispose()


class UpsertConfigCreatePathTest(_ConfigStoreCase):
    async def _upsert(self, **overrides) -> PickBanConfig:  # noqa: ANN003
        spec = {
            "kind": PickBanKind.MAP,
            "mode": MapVetoMode.SLOTS,
            "first_pick_rule": FirstPickRule.HIGHER_SEED,
            "first_ban_rotation": FirstBanRotation.ALTERNATE,
            "ruleset": pbr.GENERIC_PRESETS_BY_ID["map_slot_veto"].ruleset.to_json(),
            "item_ids": [1, 2, 3],
            "slots": [SlotSpec(candidates=[1, 2], reserve_item_id=3)],
        }
        return await self.service.upsert_config(
            self.shim, tournament_id=TOURNAMENT_ID, spec=ConfigSpec(**(spec | overrides))
        )

    async def test_create_path_emits_no_child_select(self) -> None:
        config = await self._upsert()
        self.session.commit()

        selects = [s for s in self.statements if s.startswith("SELECT") and any(t in s for t in CHILD_TABLES)]
        assert not selects, f"create path lazy-loaded the pool: {selects}"

        assert [item.item_id for item in config.items] == [1, 2, 3]
        assert [slot.position for slot in config.slots] == [1]
        assert [item.item_id for item in config.slots[0].items] == [1, 2]
        assert config.slots[0].reserve_item_id == 3

    async def test_update_path_replaces_pool(self) -> None:
        await self._upsert()
        self.session.commit()

        config = await self._upsert(item_ids=[4], slots=[SlotSpec(candidates=[4])])
        self.session.commit()

        assert [item.item_id for item in config.items] == [4]
        assert [item.item_id for item in config.slots[0].items] == [4]
        assert self.session.scalar(sa.select(sa.func.count()).select_from(PickBanConfig)) == 1

    async def test_bronze_and_final_at_one_round_are_two_rows(self) -> None:
        self.service.stage_repo = SimpleNamespace(get_tournament_id=AsyncMock(return_value=TOURNAMENT_ID))
        final = await self._upsert(stage_id=3, round=4)
        bronze = await self._upsert(stage_id=3, round=4, third_place=True)
        self.session.commit()

        assert final.id != bronze.id
        assert (final.third_place, bronze.third_place) == (False, True)
        assert self.session.scalar(sa.select(sa.func.count()).select_from(PickBanConfig)) == 2

        again = await self._upsert(stage_id=3, round=4, third_place=True, item_ids=[9], slots=[])
        assert again.id == bronze.id


STAGE_ID, FOREIGN_STAGE_ID = 21, 22
BRACKET = pbr.GENERIC_PRESETS_BY_ID["map_bracket"].ruleset.to_json()


def _pool(*item_ids: int, **level) -> ConfigSpec:  # noqa: ANN003
    return ConfigSpec(
        kind=level.pop("kind", PickBanKind.MAP),
        mode=MapVetoMode.POOL,
        ruleset=BRACKET,
        item_ids=list(item_ids),
        **level,
    )


def _slots(*groups: list[int], **level) -> ConfigSpec:  # noqa: ANN003
    return ConfigSpec(
        kind=PickBanKind.MAP,
        mode=MapVetoMode.SLOTS,
        ruleset=pbr.GENERIC_PRESETS_BY_ID["map_slot_veto"].ruleset.to_json(),
        slots=[SlotSpec(candidates=group) for group in groups],
        **level,
    )


class ReplaceConfigsTest(_ConfigStoreCase):
    def setUp(self) -> None:
        super().setUp()
        for stage_id, tournament_id in ((STAGE_ID, TOURNAMENT_ID), (FOREIGN_STAGE_ID, TOURNAMENT_ID + 1)):
            self.session.execute(
                sa.insert(models.Stage.__table__).values(
                    id=stage_id,
                    tournament_id=tournament_id,
                    scoring_rule_id=1,
                    name="stage",
                    stage_type="single_elimination",
                    max_rounds=1,
                    order=1,
                )
            )
        self.session.commit()

    async def rows(self) -> list[PickBanConfig]:
        # Out of the identity map, so what is compared is what was stored.
        self.session.expire_all()
        return list(await self.service.list_configs(self.shim, tournament_id=TOURNAMENT_ID))

    async def save(self, *specs: ConfigSpec, revision: str | None = None) -> Counter:
        revision = rules_revision(await self.rows()) if revision is None else revision
        before = await self.service.replace_configs(
            self.shim, tournament_id=TOURNAMENT_ID, specs=specs, revision=revision
        )
        self.session.commit()
        return before

    async def refused(self, *specs: ConfigSpec, revision: str | None = None) -> BaseAPIException:
        stored = [serialize_pick_ban_config(config) for config in await self.rows()]
        with self.assertRaises(BaseAPIException) as caught:
            await self.save(*specs, revision=revision)
        self.session.rollback()
        assert [serialize_pick_ban_config(config) for config in await self.rows()] == stored
        return caught.exception

    async def test_the_set_is_created_updated_and_deleted_by_level(self) -> None:
        final = {"stage_id": STAGE_ID, "round": 4}
        assert await self.save(_pool(1, 2), _slots([1, 2], [3, 4], **final), _pool(8, kind=PickBanKind.HERO)) == {}
        ids = {(row.kind, row.round): row.id for row in await self.rows()}

        before = await self.save(
            # The same maps in another order, and over one of the row's own: both would trip the unique constraints
            # without the clear.
            _pool(2, 1, 3),
            _slots([1, 2], [4, 3], **final),
            _pool(5, 6, third_place=True, **final),
        )

        assert before == {PickBanKind.MAP: 2, PickBanKind.HERO: 1}
        whole, round_final, bronze = await self.rows()
        assert whole.id == ids[(PickBanKind.MAP, None)]
        assert [item.item_id for item in whole.items] == [2, 1, 3]
        assert round_final.id == ids[(PickBanKind.MAP, 4)]
        assert [[item.item_id for item in slot.items] for slot in round_final.slots] == [[1, 2], [4, 3]]
        assert (bronze.third_place, [item.item_id for item in bronze.items]) == (True, [5, 6])

    async def test_an_unchanged_row_is_not_written(self) -> None:
        specs = [_pool(1, 2), _slots([1, 2], [3], [], stage_id=STAGE_ID)]
        await self.save(*specs)
        stored = [serialize_pick_ban_config(config) for config in await self.rows()]
        self.statements.clear()

        await self.save(*specs)

        writes = [s for s in self.statements if not s.startswith("SELECT")]
        assert not writes, writes
        assert [serialize_pick_ban_config(config) for config in await self.rows()] == stored

    async def test_reads_do_not_grow_with_the_set(self) -> None:
        async def reads(count: int) -> int:
            specs = [_pool(1, 2, stage_id=STAGE_ID, round=round) for round in range(1, count + 1)]
            await self.save(*specs)
            revision = rules_revision(await self.rows())
            changed = [_pool(3, 4, stage_id=STAGE_ID, round=round) for round in range(1, count + 1)]
            self.session.expunge_all()
            self.statements.clear()
            await self.save(*changed, revision=revision)
            return sum(s.startswith("SELECT") for s in self.statements)

        assert await reads(2) == await reads(9)

    async def test_an_empty_set_deletes_everything(self) -> None:
        await self.save(_slots([1, 2]), _pool(8, kind=PickBanKind.HERO))
        await self.save()
        assert await self.rows() == []
        for table in CHILD_TABLES:
            count = self.session.scalar(sa.text(f"SELECT count(*) FROM tournament.{table}"))
            assert count == 0, table

    async def test_a_level_named_twice_is_refused(self) -> None:
        await self.save(_pool(1, 2))
        error = await self.refused(_pool(1, stage_id=STAGE_ID), _pool(2, stage_id=STAGE_ID))
        assert (error.status_code, error.detail[0].code) == (422, "duplicate_scope")
        # The other kind and the bronze match are levels of their own.
        final = {"stage_id": STAGE_ID, "round": 4}
        await self.save(
            _pool(1, **final), _pool(1, third_place=True, **final), _pool(1, kind=PickBanKind.HERO, **final)
        )

    async def test_a_stale_revision_is_refused(self) -> None:
        opened = rules_revision(await self.rows())
        await self.save(_pool(1, 2))
        error = await self.refused(_pool(3, 4), revision=opened)
        assert (error.status_code, error.detail[0].code) == (409, "pick_ban_rules_changed")

    def while_waiting_for_the_lock(self, competing_write) -> None:  # noqa: ANN001
        """The next lock is granted only after ``competing_write`` (another transaction, unseen by this session)
        has committed."""
        repo = self.service.tournament_repo

        async def lock(session, tournament_id: int) -> int:  # noqa: ANN001
            assert tournament_id == TOURNAMENT_ID
            competing_write()
            return tournament_id

        self.service.tournament_repo = SimpleNamespace(lock_for_computation=lock)
        self.addCleanup(setattr, self.service, "tournament_repo", repo)

    def store_items(self, config_id: int, *item_ids: int) -> None:
        connection = self.session.connection()
        old = connection.exec_driver_sql("SELECT max(id) FROM tournament.pick_ban_config_item").scalar()
        # Inserted before the old rows go: SQLite would hand their ids out again, which Postgres never does.
        for order, item_id in enumerate(item_ids):
            connection.exec_driver_sql(
                "INSERT INTO tournament.pick_ban_config_item (pick_ban_config_id, item_id, sort_order)"
                " VALUES (?, ?, ?)",
                (config_id, item_id, order),
            )
        connection.exec_driver_sql(
            "DELETE FROM tournament.pick_ban_config_item WHERE pick_ban_config_id = ? AND id <= ?", (config_id, old)
        )

    async def test_a_single_write_committed_before_the_lock_makes_the_save_stale(self) -> None:
        await self.save(_pool(1, 2))
        (row,) = await self.rows()
        opened = rules_revision([row])
        self.session.expunge_all()
        self.while_waiting_for_the_lock(lambda: self.store_items(row.id, 7, 8))
        with self.assertRaises(BaseAPIException) as caught:
            await self.service.replace_configs(self.shim, tournament_id=TOURNAMENT_ID, specs=[], revision=opened)
        assert caught.exception.detail[0].code == "pick_ban_rules_changed"

    async def test_the_upsert_writes_over_what_the_lock_holder_stored(self) -> None:
        await self.save(_pool(1, 2))
        # Loaded before the lock, as `scope_best_of` does: 7 is then in the table and not in the loaded pool.
        (loaded,) = await self.rows()
        self.while_waiting_for_the_lock(lambda: self.store_items(loaded.id, 7, 8))
        await self.service.upsert_config(self.shim, tournament_id=TOURNAMENT_ID, spec=_pool(7, 9))
        self.session.commit()
        (row,) = await self.rows()
        assert (row.id, [item.item_id for item in row.items]) == (loaded.id, [7, 9])

    async def test_a_delete_finds_the_row_gone_after_the_lock(self) -> None:
        await self.save(_pool(1, 2))
        (row,) = await self.rows()

        def save_without_it() -> None:
            self.session.connection().exec_driver_sql("DELETE FROM tournament.pick_ban_config")

        self.while_waiting_for_the_lock(save_without_it)
        with self.assertRaises(BaseAPIException) as caught:
            await self.service.delete_config(self.shim, row.id)
        assert caught.exception.status_code == 404

    async def test_the_scrim_containers_rules_are_neither_read_nor_saved_as_a_set(self) -> None:
        await self.save(_pool(1, 2, stage_id=STAGE_ID))
        self.session.execute(
            sa.insert(models.ScrimRoom.__table__).values(
                tournament_id=TOURNAMENT_ID,
                workspace_id=1,
                stage_id=STAGE_ID,
                encounter_id=1,
                token="t",
                label="room",
                created_by_auth_user_id=1,
            )
        )
        self.session.commit()
        error = await self.refused()
        assert (error.status_code, error.detail[0].code) == (422, "pick_ban_rules_tournament_only")
        with self.assertRaises(BaseAPIException) as caught:
            await self.service.rules_document(
                self.shim, tournament_id=TOURNAMENT_ID, workspace_id=1, discipline="overwatch", viewer=None
            )
        assert caught.exception.detail[0].code == "pick_ban_rules_tournament_only"

    async def test_another_tournaments_stage_is_refused(self) -> None:
        await self.save(_pool(1, 2))
        error = await self.refused(_pool(1, stage_id=STAGE_ID), _pool(1, stage_id=FOREIGN_STAGE_ID))
        assert error.status_code == 400

    async def test_the_rules_of_a_deleted_stage_are_dropped_and_the_rest_saved(self) -> None:
        await self.save(_pool(1, 2), _pool(3, stage_id=999), _pool(4, stage_id=999, round=1))
        (row,) = await self.rows()
        assert (row.stage_id, [item.item_id for item in row.items]) == (None, [1, 2])

    async def test_a_round_keeps_the_format_it_was_saved_for(self) -> None:
        def formats(rows: list[PickBanConfig]) -> list[str | None]:
            return [row.stage_type for row in rows]

        specs = [_pool(1, 2), _pool(3, 4, stage_id=STAGE_ID), _pool(5, 6, stage_id=STAGE_ID, round=2)]
        await self.save(*specs)
        # Only a round's number changes its meaning with the format.
        assert formats(await self.rows()) == [None, None, "single_elimination"]
        revision = rules_revision(await self.rows())

        self.session.execute(sa.update(models.Stage).where(models.Stage.id == STAGE_ID).values(stage_type="swiss"))
        self.session.commit()
        assert formats(await self.rows()) == [None, None, "single_elimination"]

        # Saved as they were: looked over, and the same rules to anybody editing them.
        await self.save(*specs)
        assert formats(await self.rows()) == [None, None, "swiss"]
        assert rules_revision(await self.rows()) == revision

    async def test_a_single_write_keeps_the_format_too(self) -> None:
        spec = _pool(5, 6, stage_id=STAGE_ID, round=2)
        await self.service.upsert_config(self.shim, tournament_id=TOURNAMENT_ID, spec=spec)
        self.session.execute(sa.update(models.Stage).where(models.Stage.id == STAGE_ID).values(stage_type="swiss"))
        await self.service.upsert_config(self.shim, tournament_id=TOURNAMENT_ID, spec=spec)
        self.session.commit()
        (row,) = await self.rows()
        assert row.stage_type == "swiss"

    async def test_the_revision_follows_the_content_only(self) -> None:
        specs = [_pool(1, 2), _slots([1, 2], stage_id=STAGE_ID), _pool(5, stage_id=STAGE_ID, round=-1)]
        await self.save(*specs)
        rows = await self.rows()
        revision = rules_revision(rows)
        assert rules_revision(random.Random(1).sample(rows, len(rows))) == revision

        # Written again under new ids: the same rules.
        await self.save()
        await self.save(*specs)
        assert rules_revision(await self.rows()) == revision

        for changed in (_pool(2, 1), _pool(1, 2, first_ban_rotation=FirstBanRotation.ALTERNATE)):
            await self.save(changed, *specs[1:])
            assert rules_revision(await self.rows()) != revision
        await self.save(*specs[:2])
        assert rules_revision(await self.rows()) != revision


class SourcesTest(_ConfigStoreCase):
    async def test_the_workspaces_other_tournaments_of_the_game_with_rules_newest_first(self) -> None:
        def tournament(tournament_id: int, *, day: int | None = None, rules: bool = True, **overrides) -> None:  # noqa: ANN003
            values = {"workspace_id": 1, "discipline": "overwatch", "is_hidden": False} | overrides
            self.session.execute(
                sa.insert(models.Tournament.__table__).values(
                    id=tournament_id,
                    name=f"t{tournament_id}",
                    slug=f"t{tournament_id}",
                    start_date=None if day is None else datetime(2026, 1, day, tzinfo=UTC),
                    **values,
                )
            )
            if rules:
                self.session.execute(
                    sa.insert(PickBanConfig.__table__).values(
                        tournament_id=tournament_id, kind="map", mode="pool", ruleset_json=BRACKET
                    )
                )

        tournament(TOURNAMENT_ID, day=9)
        tournament(1, day=2)
        tournament(2, day=3)
        tournament(3)
        tournament(4, day=2)
        tournament(5, day=4, rules=False)
        tournament(6, day=5, workspace_id=2)
        tournament(7, day=6, discipline="lol")
        tournament(8, day=7, is_hidden=True)
        tournament(9, day=8, is_hidden=True)
        self.session.execute(
            sa.insert(models.ScrimRoom.__table__).values(
                tournament_id=9,
                workspace_id=1,
                stage_id=1,
                encounter_id=1,
                token="t",
                label="room",
                created_by_auth_user_id=1,
            )
        )

        async def sources(viewer) -> list[dict]:  # noqa: ANN001
            return await self.service.list_sources(
                self.shim, tournament_id=TOURNAMENT_ID, workspace_id=1, discipline="overwatch", viewer=viewer
            )

        everything = await sources(SimpleNamespace(is_superuser=True))
        assert [row["tournament_id"] for row in everything] == [8, 2, 4, 1, 3]
        assert everything[1]["name"] == "t2"
        assert everything[1]["start_date"].startswith("2026-01-03")
        assert everything[-1]["start_date"] is None
        assert [row["tournament_id"] for row in await sources(None)] == [2, 4, 1, 3]


if __name__ == "__main__":
    import unittest

    unittest.main()
