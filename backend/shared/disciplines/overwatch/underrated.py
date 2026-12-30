"""The organizer's answer to "is this rank set too low?". Outside the analytics package, whose import loads pandas and
the estimators: the read service applies an answer without them."""

import math
from typing import Final

from .underrated_weights import ANSWER

__all__ = ("KIND", "answered_estimate")

KIND: Final = "underrated"


def answered_estimate(kind: str, score: float, verdict: str | None) -> float:
    """The stored score with the organizer's answer in it; other kinds pass through."""
    if kind != KIND or verdict is None:
        return score
    odds = score / (1.0 - score) * math.exp(ANSWER if verdict == "confirmed" else -ANSWER)
    return odds / (1.0 + odds)
