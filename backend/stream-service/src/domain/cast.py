"""What one press in the caster's panel changes, and what of a broadcast the public may see.

Pure: no session, no I/O. ``src.services.cast`` loads, checks and stores.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from shared.models.stream.cast import CastState

__all__ = ("changed_columns", "public_picks")


def _fresh_match() -> dict[str, Any]:
    # Not the break: the caster finishes a match and puts the next one on air while its timer is still on screen.
    return {"marks": {}, "swapped": False}


def changed_columns(state: CastState, change: Mapping[str, Any], *, now: datetime) -> dict[str, Any]:
    """The ``cast_state`` columns a ``CastUpdate`` writes; ``change`` holds only the fields that were sent.

    One request may carry several fields: the tournament goes first, then the next match, then the match on air
    (which takes itself off "next"), then the rest, so a mark sent along with a match lands on that match.
    """
    columns: dict[str, Any] = {}
    if "tournament_id" in change and change["tournament_id"] != state.tournament_id:
        columns |= {
            "tournament_id": change["tournament_id"],
            "encounter_id": None,
            "next_encounter_id": None,
            "pause_until": None,
            **_fresh_match(),
        }
    if "next_encounter_id" in change:
        columns["next_encounter_id"] = change["next_encounter_id"]
    if "encounter_id" in change:
        columns |= {"encounter_id": change["encounter_id"], **_fresh_match()}
        if columns.get("next_encounter_id", state.next_encounter_id) == change["encounter_id"]:
            columns["next_encounter_id"] = None
    if "scene" in change:
        columns["scene"] = change["scene"]
        columns["scene_at"] = now if change["scene"] else None
        if change["scene"]:
            columns["scene_command"] = state.scene_command + 1
    if "pause_minutes" in change:
        minutes = change["pause_minutes"]
        columns["pause_until"] = now + timedelta(minutes=minutes) if minutes else None
    if "swapped" in change:
        columns["swapped"] = bool(change["swapped"])
    if "mark" in change:
        mark = change["mark"]
        marks = dict(columns.get("marks", state.marks)) if mark else {}
        if mark and mark["team_id"] is not None:
            marks[str(mark["position"])] = mark["team_id"]
        elif mark:
            marks.pop(str(mark["position"]), None)
        columns["marks"] = marks
    return columns


def public_picks(state: CastState, *, tournament_public: bool) -> dict[str, Any]:
    """The part of the state that names a tournament, as anyone may read it.

    A hidden tournament reads as if none was chosen. Marks need their match: a deleted encounter empties the
    column by itself (``ON DELETE SET NULL``) and leaves the marks behind.
    """
    if not tournament_public:
        return {"tournament_id": None, "encounter_id": None, "next_encounter_id": None, "swapped": False, "marks": []}
    marks = state.marks if state.encounter_id is not None else {}
    return {
        "tournament_id": state.tournament_id,
        "encounter_id": state.encounter_id,
        "next_encounter_id": state.next_encounter_id,
        "swapped": state.swapped,
        "marks": [
            {"position": int(position), "team_id": team_id}
            for position, team_id in sorted(marks.items(), key=lambda item: int(item[0]))
        ],
    }
