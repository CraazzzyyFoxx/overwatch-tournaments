"""Points, payload and rounds of a Workshop log as events of the match timeline.

Written for a log without a single kill row, where they are all the timeline there is. The rules were read off the
2 751 such logs of 2023-2026:

* Control, Hybrid, Escort and Assault name the team that captured. On a payload map the third objective is the end of
  the route; Hybrid's first is its point.
* Flashpoint and Clash name the second team whoever captured. Clash numbers its points from the second team's side to
  the first's, so the direction of the change tells the team; in Flashpoint nothing does, and nobody is named.
* Clash keeps its score in the progress columns of ``round_end``; Push writes nothing but 0:0.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping
from typing import Any

from loguru import logger

from shared.disciplines.overwatch.enums import LogEventType

__all__ = ("CAPTURED", "OBJECTIVE_EVENT_CODES", "PAYLOAD", "ROUND_END", "objective_events")

CAPTURED, PAYLOAD, ROUND_END = "objective_captured", "payload_progress", "round_end"
OBJECTIVE_EVENT_CODES = (CAPTURED, PAYLOAD, ROUND_END)

_MODES = frozenset({"assault", "clash", "control", "escort", "flashpoint", "hybrid"})
_PAYLOAD_MODES = frozenset({"escort", "hybrid"})
_ROUTE_END = 3


def _objective(mode: str, number: int) -> dict[str, Any]:
    if mode in _PAYLOAD_MODES:
        if number == _ROUTE_END:
            return {"objective": "destination"}
        if mode == "hybrid":
            number -= 1
        return {"objective": "checkpoint", "number": number} if number else {"objective": "point"}
    return {"objective": "point"} if mode == "control" else {"objective": "point", "number": number}


def _event(row: Any, mode: str, sides: Mapping[str, str]) -> dict[str, Any] | None:
    """One log row as an event, or ``None`` when the timeline has no use for it."""
    kind, data = row.event_type, row.data
    home, away = sides.values()
    if mode == "flashpoint" and kind in (LogEventType.ObjectiveCaptured, LogEventType.ObjectiveUpdated):
        # Either row marks a switch, and some logs write only one of the two; both open with the next point's number.
        return {"type": CAPTURED, "actor_team": None, "data": _objective(mode, int(data[0]) - 1)}
    if kind == LogEventType.ObjectiveCaptured and mode != "clash":
        team = sides.get(data[1])
        found = _objective(mode, int(data[2]))
        if mode == "control":
            own, other = (data[3], data[4]) if team == home else (data[4], data[3])
            found |= {"progress": round(float(own)), "opponent_progress": round(float(other))}
        return {"type": CAPTURED, "actor_team": team, "data": found}
    if kind == LogEventType.ObjectiveUpdated and mode == "clash":
        return {
            "type": CAPTURED,
            "actor_team": home if int(data[2]) > int(data[1]) else away,
            "data": {"objective": "point"},
        }
    if kind == LogEventType.PayloadProgress and mode in _PAYLOAD_MODES and float(data[3]) > 0:
        return {"type": PAYLOAD, "actor_team": sides.get(data[1]), "data": {"progress": round(float(data[3]))}}
    if kind == LogEventType.RoundEnd:
        score, opponent = (data[5], data[6]) if mode == "clash" else (data[2], data[3])
        found = {"score": int(float(score)), "opponent_score": int(float(opponent))}
        if mode == "control":
            found |= {"progress": round(float(data[5])), "opponent_progress": round(float(data[6]))}
        return {"type": ROUND_END, "actor_team": home, "target_team": away, "data": found}
    return None


def objective_events(rows: Iterable[Any], mode: str | None, sides: Mapping[str, str]) -> list[dict[str, Any]]:
    """The timeline of a log's objectives; ``sides`` maps its two declared team names to their document keys, in order.

    ``rows`` are the log's parsed rows (``event_type``, ``time``, ``data``, ``round_number``). A row that does not read
    is skipped: it must never cost the log its statistics.
    """
    if mode not in _MODES:
        return []
    events: list[dict[str, Any]] = []
    for row in rows:
        # Clash opens its middle point before the first round. A time no event can have is no event.
        if row.round_number < 1 or not 0 <= row.time < math.inf:
            continue
        try:
            event = _event(row, mode, sides)
        except IndexError, OverflowError, ValueError:
            logger.warning(f"Skipping malformed {row.event_type.value} row: {row.data}")
            continue
        if event is None:
            continue
        event |= {"t": float(row.time), "segment": int(row.round_number)}
        if mode != "flashpoint" or events[-1:] != [event]:  # both rows of one switch, next to each other
            events.append(event)
    # The last capture is logged at the very moment of the round's end, on either side of it.
    return sorted(events, key=lambda event: (event["segment"], event["t"], event["type"] == ROUND_END))
