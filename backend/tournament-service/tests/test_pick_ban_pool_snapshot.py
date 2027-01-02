"""The pool snapshot a new room writes is the one the live room reads.

The room's next-round healer and ``round_candidates`` read nothing but ``pick_ban_session.pool_json``. A drift between
writer and reader is invisible until a hero or slot room hangs at its second round, so each snapshot is read back
through the real reader.
"""

from __future__ import annotations

from shared.core import enums
from shared.models.tournament.pick_ban import PickBanConfig, PickBanConfigItem, PickBanConfigSlot, PickBanConfigSlotItem
from src.services.encounter.pick_ban_session import pool_rotation, pool_snapshot, round_candidates


def _config(
    mode: enums.MapVetoMode,
    kind: enums.PickBanKind,
    *,
    items: tuple[tuple[int, int], ...] = (),
    slots: tuple[tuple[int, tuple[int, ...]], ...] = (),
    rotation: enums.FirstBanRotation = enums.FirstBanRotation.FIXED,
) -> PickBanConfig:
    """A transient config; ``(item_id, sort_order)`` and ``(position, item ids)``."""
    return PickBanConfig(
        kind=kind,
        mode=mode,
        first_ban_rotation=rotation,
        items=[PickBanConfigItem(item_id=item_id, sort_order=order) for item_id, order in items],
        slots=[
            PickBanConfigSlot(
                position=position,
                items=[PickBanConfigSlotItem(item_id=item_id, sort_order=order) for order, item_id in enumerate(ids)],
            )
            for position, ids in slots
        ],
    )


def test_a_slot_pool_serves_each_round_its_own_candidates() -> None:
    config = _config(
        enums.MapVetoMode.SLOTS,
        enums.PickBanKind.MAP,
        slots=((2, (21, 22)), (1, (11, 12, 13)), (3, (31,)), (4, (41, 42))),
        rotation=enums.FirstBanRotation.ALTERNATE,
    )
    pool = pool_snapshot(config, enums.PickBanKind.MAP, best_of=3)

    assert pool["progressive"] is True
    assert [round_candidates(pool, n) for n in (1, 2, 3)] == [[11, 12, 13], [21, 22], [31]]
    # The series is best-of-3: the fourth slot is not a round.
    assert round_candidates(pool, 4) is None
    assert pool_rotation(pool) == enums.FirstBanRotation.ALTERNATE


def test_an_empty_slot_is_a_round_without_candidates() -> None:
    """``[]`` keeps the session in the round; ``None`` says there is no such round."""
    config = _config(enums.MapVetoMode.SLOTS, enums.PickBanKind.MAP, slots=((1, (1, 2)), (2, ())))
    pool = pool_snapshot(config, enums.PickBanKind.MAP, best_of=3)

    assert round_candidates(pool, 2) == []
    assert round_candidates(pool, 3) is None


def test_a_hero_pool_is_progressive_and_offers_its_items_every_round() -> None:
    config = _config(
        enums.MapVetoMode.POOL,
        enums.PickBanKind.HERO,
        items=((5, 0), (6, 1)),
        rotation=enums.FirstBanRotation.RESULT_LOSER_CHOICE,
    )
    pool = pool_snapshot(config, enums.PickBanKind.HERO, best_of=5)

    assert pool["progressive"] is True
    assert round_candidates(pool, 2) == [5, 6]
    assert pool_rotation(pool) == enums.FirstBanRotation.RESULT_LOSER_CHOICE


def test_a_classic_map_pool_stays_single_round() -> None:
    config = _config(enums.MapVetoMode.POOL, enums.PickBanKind.MAP, items=((7, 2), (3, 0), (9, 1)))
    pool = pool_snapshot(config, enums.PickBanKind.MAP, best_of=3)

    assert pool["progressive"] is False
    assert round_candidates(pool, None) == [3, 9, 7]
