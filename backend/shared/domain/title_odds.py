"""Which stored steps of the title chances still hold.

A step keeps the results it counts as they were (``shared.services.stage_encounters.load_results``). Its chances rest on
them and on those of every step before it.
"""

from __future__ import annotations

from collections.abc import Sequence
from itertools import takewhile
from typing import Any, Protocol

__all__ = ("CountedStep", "Result", "standing_steps", "uncounted")

#: ``{encounter_id, winner, teams, scores}``
Result = dict[str, Any]


class CountedStep(Protocol):
    results: Any


def standing_steps[Step: CountedStep](steps: Sequence[Step], results: Sequence[Result]) -> list[Step]:
    """The steps before the first one that counted a result which was corrected or taken back since."""
    now = {result["encounter_id"]: result for result in results}
    return list(takewhile(lambda step: all(now.get(one["encounter_id"]) == one for one in step.results), steps))


def uncounted(steps: Sequence[CountedStep], results: Sequence[Result]) -> list[Result]:
    """The results none of ``steps`` counts."""
    counted = {one["encounter_id"] for step in steps for one in step.results}
    return [result for result in results if result["encounter_id"] not in counted]
