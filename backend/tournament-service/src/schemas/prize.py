from typing import Annotated, Literal, Self

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

__all__ = (
    "PrizeCurrency",
    "PrizePlace",
    "PrizePool",
)

#: ISO 4217. The frontend formats these codes itself, so a new one is added on both sides.
PrizeCurrency = Literal["RUB", "USD", "EUR", "KZT", "BYN", "UAH"]

#: Whole currency units: no prize pool is announced in kopecks.
PrizeAmount = Annotated[int, Field(ge=1, le=1_000_000_000)]


class PrizePlace(BaseModel):
    """What one place, or each place of a range (``5``-``8``), wins: money, a described prize or both."""

    place_from: int = Field(ge=1, le=1000)
    place_to: int = Field(ge=1, le=1000)
    amount: PrizeAmount | None = None
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None = None

    @model_validator(mode="after")
    def _is_a_prize(self) -> Self:
        if self.place_to < self.place_from:
            raise ValueError("place_to must not be before place_from")
        if self.amount is None and self.text is None:
            raise ValueError("a place needs an amount or a text")
        return self


class PrizePool(BaseModel):
    """A tournament's prize pool: a total, a split by place, or both.

    The total is the organizer's own number, never the sum of the places: a pool
    is announced before it is split, so the two may disagree.
    """

    currency: PrizeCurrency
    amount: PrizeAmount | None = None
    places: list[PrizePlace] = Field(default=[], max_length=32)

    @field_validator("places")
    @classmethod
    def _in_order_without_overlap(cls, places: list[PrizePlace]) -> list[PrizePlace]:
        ordered = sorted(places, key=lambda place: place.place_from)
        for previous, current in zip(ordered, ordered[1:], strict=False):
            if current.place_from <= previous.place_to:
                raise ValueError(f"place {current.place_from} is listed twice")
        return ordered

    @model_validator(mode="after")
    def _is_not_empty(self) -> Self:
        if self.amount is None and not self.places:
            raise ValueError("a prize pool needs an amount or at least one place")
        return self
