"""Cascade ranking of the bronze match (its own round-level scope, never the final's config) and of closed rows."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))

from shared.core.enums import MapVetoMode, PickBanKind  # noqa: E402
from shared.core.errors import BaseAPIException  # noqa: E402
from shared.domain import pick_ban_rules as pbr  # noqa: E402
from shared.domain.pick_ban_config import closes, pick_config, pool_items  # noqa: E402
from shared.models.tournament.pick_ban import (  # noqa: E402
    PickBanConfig,
    PickBanConfigItem,
    PickBanConfigSlot,
    PickBanConfigSlotItem,
)
from src.services.encounter import pick_ban_config  # noqa: E402
from src.services.encounter.pick_ban_config import validate_config_payload  # noqa: E402

STAGE, ROUND = 7, 4
CLOSED_RULESET = {"version": 2, "phases": []}
#: Every cascade level of the (STAGE, ROUND) bronze match, most general first.
BRONZE_LEVELS = (
    {"stage_id": None, "round": None},
    {"round": None},
    {"third_place": True},
)


def _config(item_id: int, *, stage_id: int | None = STAGE, round: int | None = ROUND, third_place: bool = False):
    return PickBanConfig(
        tournament_id=1,
        kind=PickBanKind.MAP,
        stage_id=stage_id,
        round=round,
        third_place=third_place,
        mode=MapVetoMode.POOL,
        ruleset_json={},
        items=[PickBanConfigItem(item_id=item_id, sort_order=0)],
    )


class PickConfigThirdPlaceTest(TestCase):
    def test_bronze_encounter_picks_the_bronze_config(self) -> None:
        final, bronze = _config(1), _config(2, third_place=True)
        picked = pick_config([final, bronze], stage_id=STAGE, round=ROUND, third_place=True)
        assert picked is bronze

    def test_final_ignores_the_bronze_config(self) -> None:
        final, bronze = _config(1), _config(2, third_place=True)
        assert pick_config([bronze, final], stage_id=STAGE, round=ROUND) is final
        assert pick_config([bronze], stage_id=STAGE, round=ROUND) is None

    def test_bronze_without_its_own_config_falls_to_stage_wide_not_the_final(self) -> None:
        final, stage_wide, tournament_wide = _config(1), _config(2, round=None), _config(3, stage_id=None, round=None)
        assert pick_config([final, stage_wide, tournament_wide], stage_id=STAGE, round=ROUND, third_place=True) is (
            stage_wide
        )
        assert pick_config([final, tournament_wide], stage_id=STAGE, round=ROUND, third_place=True) is tournament_wide
        assert pick_config([final], stage_id=STAGE, round=ROUND, third_place=True) is None

    def test_pool_items_follow_the_bronze_flag(self) -> None:
        configs = [_config(1), _config(2, third_place=True)]
        assert pool_items(configs, stage_id=STAGE, round=ROUND, third_place=True) == {2}
        assert pool_items(configs, stage_id=STAGE, round=ROUND) == {1}


def _closed(**level) -> PickBanConfig:
    config = _config(0, **level)
    config.items, config.ruleset_json = [], CLOSED_RULESET
    return config


def _template(**level) -> PickBanConfig:
    config = _config(0, **level)
    config.items, config.ruleset_json = [], pbr.GENERIC_PRESETS_BY_ID["map_bracket"].ruleset.to_json()
    return config


def _slots(*groups: list[int]) -> PickBanConfig:
    config = _config(0)
    config.items, config.mode = [], MapVetoMode.SLOTS
    config.slots = [
        PickBanConfigSlot(position=position, items=[PickBanConfigSlotItem(item_id=item) for item in group])
        for position, group in enumerate(groups, start=1)
    ]
    return config


class ClosedRowTest(TestCase):
    def test_only_a_row_with_neither_phases_nor_pool_is_closed(self) -> None:
        assert closes(_closed())
        assert not closes(_template())
        pooled = _config(1)
        pooled.ruleset_json = CLOSED_RULESET
        assert not closes(pooled)
        for ruleset in ({}, None):
            blank = _closed()
            blank.ruleset_json = ruleset
            assert not closes(blank)
        assert not closes(SimpleNamespace(mode=MapVetoMode.POOL, items=[], slots=[]))

    def test_a_closed_row_stops_the_cascade_at_every_level(self) -> None:
        for index, level in enumerate(BRONZE_LEVELS):
            wider = [_config(10 + depth, **above) for depth, above in enumerate(BRONZE_LEVELS[:index])]
            closed = _closed(**level)
            configs = [*wider, closed]
            assert pick_config(configs, stage_id=STAGE, round=ROUND, third_place=True) is closed
            assert pool_items(configs, stage_id=STAGE, round=ROUND, third_place=True) is None

    def test_a_narrower_pool_opens_under_a_closed_row(self) -> None:
        for index, level in enumerate(BRONZE_LEVELS[1:], start=1):
            pooled = _config(1, **level)
            configs = [*(_closed(**above) for above in BRONZE_LEVELS[:index]), pooled]
            assert pick_config(configs, stage_id=STAGE, round=ROUND, third_place=True) is pooled

    def test_a_template_is_passed_over_for_a_closed_row_above_it(self) -> None:
        closed, stage_template = _closed(stage_id=None, round=None), _template(round=None)
        assert pick_config([closed, stage_template], stage_id=STAGE, round=ROUND) is closed
        tournament_template, round_template = _template(stage_id=None, round=None), _template()
        assert pick_config([tournament_template, round_template], stage_id=STAGE, round=ROUND) is round_template

    def test_closing_the_final_leaves_the_bronze_match_alone(self) -> None:
        closed_final, stage_wide = _closed(), _config(2, round=None)
        assert pick_config([closed_final, stage_wide], stage_id=STAGE, round=ROUND, third_place=True) is stage_wide

    def test_a_slot_without_candidates_admits_any_map(self) -> None:
        assert pool_items([_slots([1, 2], [])], stage_id=STAGE, round=ROUND) is None
        assert pool_items([_slots([1, 2], [3])], stage_id=STAGE, round=ROUND) == {1, 2, 3}


class ScopeBestOfTest(IsolatedAsyncioTestCase):
    async def test_a_closed_round_takes_its_encounters_away_from_the_wider_pool(self) -> None:
        bracket = [(STAGE, ROUND - 1, 3, False), (STAGE, ROUND, 7, False)]
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(all=lambda: bracket)))
        for narrower, longest in (([], 7), ([_template()], 7), ([_closed()], 3)):
            with patch.object(
                pick_ban_config.pick_ban_config_service, "list_configs", AsyncMock(return_value=narrower)
            ):
                best_of = await pick_ban_config.scope_best_of(
                    session, tournament_id=1, kind=PickBanKind.MAP, stage_id=STAGE, round=None
                )
            assert best_of == longest


class ThirdPlaceNeedsRoundTest(TestCase):
    def test_bronze_without_round_is_rejected(self) -> None:
        with self.assertRaises(BaseAPIException) as caught:
            validate_config_payload(
                kind=PickBanKind.MAP,
                mode=MapVetoMode.POOL,
                ruleset={},
                item_ids=[],
                slots=[],
                stage_id=STAGE,
                round=None,
                discipline="overwatch",
                third_place=True,
            )
        assert caught.exception.status_code == 422


if __name__ == "__main__":
    import unittest

    unittest.main()
