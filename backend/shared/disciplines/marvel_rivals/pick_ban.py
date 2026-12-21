"""Marvel Rivals' MRC S7 hero ban & lock preset.

A lock is the engine's ``protect`` action. From game 2, the previous game's winner bans first.
Validates clean for ``kind="hero"`` ``mode="pool"``.
"""

from __future__ import annotations

from typing import Any

from shared.domain.pick_ban_rules.presets import Preset
from shared.domain.pick_ban_rules.schema import parse_ruleset


def _step(step_id: str, action: str, actors: str) -> dict[str, Any]:
    return {
        "id": step_id,
        "action": action,
        "actors": actors,
        "count": 1,
        "min": None,
        "blind": False,
        "target": None,
        "lifetime": 1 if action == "ban" else None,
        "timer_seconds": None,
        "on_timeout": None,
        "dispute": {"enabled": False, "max": 0},
        "eligible": {},
        "constraints": [],
    }


MRC_BAN_LOCK: dict[str, Any] = {
    "version": 2,
    "timer_seconds": 30,
    "on_timeout": "random_fill",
    "phases": [
        {
            "id": "main",
            "name": None,
            "when": {},
            "pool_filter": {},
            "generator": None,
            "steps": [
                _step("ban1", "ban", "first"),
                _step("ban2", "ban", "second"),
                _step("protect1", "protect", "second"),
                _step("protect2", "protect", "first"),
                _step("ban3", "ban", "first"),
                _step("ban4", "ban", "second"),
                _step("protect3", "protect", "second"),
                _step("protect4", "protect", "first"),
                _step("ban5", "ban", "first"),
                _step("ban6", "ban", "second"),
            ],
        }
    ],
}

PRESETS: tuple[Preset, ...] = (
    Preset(
        "marvel_rivals_mrc_ban_lock",
        "hero",
        ("pool",),
        parse_ruleset(MRC_BAN_LOCK),
        first_ban_rotation="result_winner_first",
    ),
)
