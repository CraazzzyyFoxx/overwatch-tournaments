"""Marvel Rivals' native ladder, top first.

The API's ``level`` determines the tier. Clamp the score to that tier's band so a score outside it never
promotes or demotes the player. Eternity starts at 5100; One Above All has a nominal floor of 5600.
As in Deadlock, all divisions of a tier share one badge.
"""

from __future__ import annotations

from shared.disciplines.spec import NativeTier

__all__ = ("NATIVE_LADDER", "rank_value", "tier_of_level")

TIERS = ("Bronze", "Silver", "Gold", "Platinum", "Diamond", "Grandmaster", "Celestial")
DIVISIONS = 3
LEVELS = 23
_FLOOR, _SPAN, _ETERNITY, _APEX = 3000, 100, 5100, 5600
_ROMAN = {3: "III", 2: "II", 1: "I"}


def _tier(level: int) -> NativeTier:
    division: int | None = None
    if level == LEVELS:
        name = tier = "One Above All"
        slug, icon = "one-above-all", "oaa"
        floor, ceiling = _APEX, None
    elif level == LEVELS - 1:
        name = tier = "Eternity"
        slug = icon = "eternity"
        floor, ceiling = _ETERNITY, _APEX - 1
    else:
        index, offset = divmod(level - 1, DIVISIONS)
        tier, division = TIERS[index], DIVISIONS - offset
        name = f"{tier} {_ROMAN[division]}"
        stem = tier.lower()
        slug = f"{stem}-{division}"
        icon = "gm" if stem == "grandmaster" else stem
        floor = _FLOOR + (level - 1) * _SPAN
        ceiling = floor + _SPAN - 1
    return NativeTier(
        number=LEVELS - level + 1,
        slug=slug,
        name=name,
        rank_min=floor,
        rank_max=ceiling,
        icon_url=f"/disciplines/marvel_rivals/ranks/{icon}.png",
        native_division=tier,
        native_tier=division,
    )


NATIVE_LADDER: tuple[NativeTier, ...] = tuple(_tier(level) for level in range(LEVELS, 0, -1))


def tier_of_level(level: int) -> NativeTier | None:
    return NATIVE_LADDER[LEVELS - level] if 1 <= level <= LEVELS else None


def rank_value(level: int, score: float) -> int | None:
    tier = tier_of_level(level)
    if tier is None:
        return None
    value = max(tier.rank_min, int(score))
    return min(value, tier.rank_max) if tier.rank_max is not None else value
