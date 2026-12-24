"""Site colors, fonts and drawing primitives shared by the Discord PNGs."""

from __future__ import annotations

import colorsys
import io
from collections.abc import Mapping
from functools import cache
from pathlib import Path

from loguru import logger
from PIL import Image, ImageDraw, ImageFont, UnidentifiedImageError

_ASSETS = Path(__file__).resolve().parents[2] / "assets" / "lineup"


def _hsl(h: float, s: float, lightness: float) -> tuple[int, int, int]:
    """A ``globals.css`` token, written the way the stylesheet writes it."""
    r, g, b = colorsys.hls_to_rgb(h / 360, lightness / 100, s / 100)
    return round(r * 255), round(g * 255), round(b * 255)


# The site's dark theme (``frontend/src/app/globals.css``, ``--aqt-*``).
_BG = _hsl(220, 21, 5)
_BG_2 = _hsl(220, 22, 7)
_CARD = _hsl(220, 22, 8)
_BORDER = _hsl(219, 19, 15)
_BORDER_2 = _hsl(217, 17, 21)
_FG = _hsl(214, 33, 96)
_FG_MUTED = _hsl(212, 13, 65)
_FG_FAINT = _hsl(214, 10, 52)
#: ``--aqt-amber``: the captain's crown on either team, as the board tints it.
_AMBER = _hsl(36, 88, 65)


@cache
def _font(face: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(_ASSETS / f"{face}.ttf"), size)


def _decode(images: Mapping[str, bytes], url: str | None) -> Image.Image | None:
    if url is None or url not in images:
        return None
    try:
        with Image.open(io.BytesIO(images[url])) as source:
            return source.convert("RGBA")
    except UnidentifiedImageError, OSError:
        logger.warning(f"Discord picture: {url} is not an image")
        return None


def _fit(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, width: float) -> str:
    """``text``, cut with an ellipsis until it fits ``width``."""
    if draw.textlength(text, font=font) <= width:
        return text
    while text and draw.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text.rstrip() + "…"
