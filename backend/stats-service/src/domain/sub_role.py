"""The sub-role a player plays, told from the hero time they logged on the role."""

from __future__ import annotations

import math
from collections.abc import Mapping

from shared.disciplines.spec import SubRoleModel

__all__ = ("CONFIDENCE", "GENERALIST", "MIN_SECONDS", "classify")

#: Below an hour on the role the answer is visibly less often right.
MIN_SECONDS = 3600.0
CONFIDENCE = 0.75
GENERALIST = "generalist"


def classify(seconds: Mapping[str, float], model: SubRoleModel) -> str | None:
    """The sub-role of ``{hero slug: seconds}`` on one role; ``None`` when that is too little time to tell.

    A hero without a weight keeps its share of the time and pulls towards ``GENERALIST``.
    """
    total = sum(seconds.values())
    if total < MIN_SECONDS:
        return None
    z = model.intercept + sum(model.weights.get(slug, 0.0) * spent for slug, spent in seconds.items()) / total
    p = 1.0 / (1.0 + math.exp(-z))
    if p >= CONFIDENCE:
        return model.second
    if p <= 1.0 - CONFIDENCE:
        return model.first
    return GENERALIST
