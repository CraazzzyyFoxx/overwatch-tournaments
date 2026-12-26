"""What a stored broadcast style document points at."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, NamedTuple

__all__ = ("UsedAssets", "used_assets")

_ASSET_FONT = "asset:"


class UsedAssets(NamedTuple):
    """Ids of the uploaded files a document draws."""

    #: Pictures or loops.
    media: frozenset[int]
    #: Pictures only: they repeat on every match card, and a loop would run once per card.
    pictures: frozenset[int]
    fonts: frozenset[int]

    @property
    def ids(self) -> frozenset[int]:
        return self.media | self.pictures | self.fonts


def used_assets(document: Mapping[str, Any]) -> UsedAssets:
    """Every file of a dumped ``CastStyleDocument``, hidden layers included: the organizer may show them again."""
    media: set[int] = set()
    pictures: set[int] = set()
    fonts: set[int] = set()
    # ``None`` is a scene the style leaves to its theme or the platform's sample: neither has an uploaded file.
    for scene in filter(None, document["scenes"].values()):
        for layer in scene["layers"]:
            if layer["type"] == "media":
                media.add(layer["asset_id"])
            pictures.update(filter(None, (layer.get("card_asset_id"), layer.get("live_asset_id"))))
            font = layer.get("style", {}).get("font", "")
            if font.startswith(_ASSET_FONT):
                fonts.add(int(font.removeprefix(_ASSET_FONT)))
    # A style saved before transitions existed has none.
    transition = document.get("transition", {}).get("asset_id")
    if transition is not None:
        media.add(transition)
    return UsedAssets(frozenset(media), frozenset(pictures), frozenset(fonts))
