"""Marvel Rivals' native ladder: 23 tiers top first, the tier from the API's level, the score clamped into its band."""

from __future__ import annotations

import pytest

from shared.disciplines.marvel_rivals.ladder import NATIVE_LADDER, rank_value, tier_of_level


def test_the_ladder_is_23_contiguous_tiers_top_first() -> None:
    assert len(NATIVE_LADDER) == 23
    assert [tier.number for tier in NATIVE_LADDER] == list(range(1, 24))
    top, eternity, celestial, bottom = NATIVE_LADDER[0], NATIVE_LADDER[1], NATIVE_LADDER[2], NATIVE_LADDER[-1]
    assert (top.slug, top.name, top.rank_min, top.rank_max, top.native_division, top.native_tier) == (
        "one-above-all",
        "One Above All",
        5600,
        None,
        "One Above All",
        None,
    )
    assert (eternity.slug, eternity.rank_min, eternity.rank_max, eternity.native_tier) == ("eternity", 5100, 5599, None)
    assert (celestial.slug, celestial.name, celestial.rank_min, celestial.rank_max) == (
        "celestial-1",
        "Celestial I",
        5000,
        5099,
    )
    assert (celestial.native_division, celestial.native_tier) == ("Celestial", 1)
    assert (bottom.slug, bottom.name, bottom.rank_min, bottom.rank_max) == ("bronze-3", "Bronze III", 3000, 3099)
    for upper, lower in zip(NATIVE_LADDER, NATIVE_LADDER[1:], strict=False):
        assert lower.rank_max + 1 == upper.rank_min


def test_all_divisions_of_a_tier_share_one_badge() -> None:
    base = "/disciplines/marvel_rivals/ranks"
    icons = {tier.slug: tier.icon_url for tier in NATIVE_LADDER}
    for division in (3, 2, 1):
        for tier in ("bronze", "silver", "gold", "platinum", "diamond", "celestial"):
            assert icons[f"{tier}-{division}"] == f"{base}/{tier}.png"
        assert icons[f"grandmaster-{division}"] == f"{base}/gm.png"
    assert icons["eternity"] == f"{base}/eternity.png"
    assert icons["one-above-all"] == f"{base}/oaa.png"
    assert len(set(icons.values())) == 9


@pytest.mark.parametrize(
    ("level", "slug"),
    [
        (1, "bronze-3"),
        (3, "bronze-1"),
        (4, "silver-3"),
        (10, "platinum-3"),
        (21, "celestial-1"),
        (22, "eternity"),
        (23, "one-above-all"),
        (0, None),
        (24, None),
    ],
)
def test_the_level_picks_the_tier(level: int, slug: str | None) -> None:
    tier = tier_of_level(level)
    assert (tier.slug if tier else None) == slug


@pytest.mark.parametrize(
    ("level", "score", "value"),
    [
        (10, 3950.7, 3950),
        (10, 4237.5, 3999),
        (10, 3500, 3900),
        (22, 5800, 5599),
        (22, 5000, 5100),
        (23, 5300, 5600),
        (23, 6100.9, 6100),
        (0, 3000, None),
        (24, 6000, None),
    ],
)
def test_rank_value_clamps_the_score_into_the_tiers_band(level: int, score: float, value: int | None) -> None:
    assert rank_value(level, score) == value
