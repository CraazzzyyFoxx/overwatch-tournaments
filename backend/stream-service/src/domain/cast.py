"""What one press in the caster's panel changes, and what of a broadcast the public may see.

Pure: no session, no I/O. ``src.services.cast`` loads, checks and stores.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from shared.models.stream.cast import CastState

__all__ = ("BANNER_TIME", "CASTER_WAIT", "banner_on_screen", "changed_columns", "public_picks")

#: How long the teams of a picked match are asked to wait for the caster, once he is free to come.
CASTER_WAIT = timedelta(minutes=10)
#: How long a plate the caster put up stays on screen.
BANNER_TIME = timedelta(seconds=10)


def banner_on_screen(state: CastState, now: datetime) -> dict[str, Any] | None:
    banner = state.banner
    return banner if banner and datetime.fromisoformat(banner["until"]) > now else None


def _fresh_match() -> dict[str, Any]:
    # Not the break: the caster finishes a match and puts the next one on air while its timer is still on screen.
    return {"marks": {}, "swapped": False}


def _waited_for(on_air: int | None, upcoming: int | None) -> tuple[int | None, int | None]:
    """The pick whose teams the caster can join now: while one is on air, he is not late for the next."""
    return (on_air, None if on_air is not None else upcoming)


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
            "banner": None,
            "live_logs": {},
            **_fresh_match(),
        }
    if "next_encounter_id" in change:
        columns["next_encounter_id"] = change["next_encounter_id"]
    if "encounter_id" in change:
        columns |= {"encounter_id": change["encounter_id"], **_fresh_match()}
        # The same match again keeps them: a log stays the map it was.
        if change["encounter_id"] != state.encounter_id:
            columns["live_logs"] = {}
        if columns.get("next_encounter_id", state.next_encounter_id) == change["encounter_id"]:
            columns["next_encounter_id"] = None
    on_air = columns.get("encounter_id", state.encounter_id)
    upcoming = columns.get("next_encounter_id", state.next_encounter_id)
    if (on_air, upcoming) != (state.encounter_id, state.next_encounter_id):
        # An answer goes on air with its match, and is forgotten once the match is not picked any more.
        answers = {state.next_encounter_id: state.next_lobby, state.encounter_id: state.lobby, None: None}
        columns |= {"lobby": answers.get(on_air), "next_lobby": answers.get(upcoming)}
        waited_for = _waited_for(on_air, upcoming)
        if waited_for != _waited_for(state.encounter_id, state.next_encounter_id):
            columns["wait_until"] = None if waited_for == (None, None) else now + CASTER_WAIT
    if answer := change.get("lobby"):
        columns["lobby" if answer["encounter_id"] == on_air else "next_lobby"] = answer["state"]
    if "invite_tag" in change:
        columns["invite_tag"] = change["invite_tag"]
    if "scene" in change:
        columns["scene"] = change["scene"]
        columns["scene_at"] = now if change["scene"] else None
        if change["scene"]:
            columns["scene_command"] = state.scene_command + 1
    if "pause_minutes" in change:
        minutes = change["pause_minutes"]
        columns["pause_until"] = now + timedelta(minutes=minutes) if minutes else None
    if "pause_until" in change:
        columns["pause_until"] = change["pause_until"]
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
    if "caster_hosts" in change:
        columns["caster_hosts"] = bool(change["caster_hosts"])
    if "banner" in change:
        banner = change["banner"]
        columns["banner"] = banner and {
            "id": state.revision + 1,
            "title": banner["title"],
            "detail": banner.get("detail"),
            "kills": None,
            "seconds": None,
            "team_id": banner.get("team_id"),
            "character_id": banner.get("character_id"),
            "until": (now + BANNER_TIME).isoformat(),
        }
    if change.get("moment"):
        columns["replay_command"] = state.replay_command + 1
    return columns


def public_picks(state: CastState, *, tournament_public: bool, now: datetime) -> dict[str, Any]:
    """The part of the state that names a tournament, as anyone may read it.

    A hidden tournament reads as if none was chosen. Marks need their match: a deleted encounter empties the
    column by itself (``ON DELETE SET NULL``) and leaves the marks behind.
    """
    if not tournament_public:
        return {
            "tournament_id": None,
            "encounter_id": None,
            "next_encounter_id": None,
            "swapped": False,
            "marks": [],
            "lobby": None,
            "next_lobby": None,
            "wait_until": None,
            "banner": None,
        }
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
        "lobby": state.lobby,
        "next_lobby": state.next_lobby,
        "wait_until": state.wait_until,
        "banner": banner_on_screen(state, now),
    }
