"""The look the Discord pictures share with the site's link pictures: a dark plate, text in the plate's own hue, one diagonal."""

from __future__ import annotations

import colorsys
import io
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from loguru import logger
from PIL import Image, ImageDraw, ImageFont, UnidentifiedImageError

_ASSETS = Path(__file__).resolve().parents[2] / "assets" / "lineup"

type _Color = tuple[int, int, int]

#: What opening one picture may take of the container's 256 MiB, and the bytes a pixel takes meanwhile, as measured:
#: a WebP is held several times over, a progressive JPEG with its coefficients.
_DECODE_LIMIT = 64 * 1024 * 1024
_DECODE_COST, _PROGRESSIVE_COST, _WEBP_COST = 4, 7, 18
_DECODING = threading.Lock()

#: Every diagonal of the family leans by the same amount: dx per dy.
_LEAN = 0.2
#: Letter-spacing of the heaviest text, in ems.
_TRACKING = -0.03


def _hsl(h: float, s: float, lightness: float) -> _Color:
    r, g, b = colorsys.hls_to_rgb(h / 360, lightness / 100, s / 100)
    return round(r * 255), round(g * 255), round(b * 255)


def _luminance(color: _Color) -> float:
    r, g, b = (v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in (c / 255 for c in color))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _bright(hue: float, saturation: int, target: float) -> _Color:
    """The hue at one perceived brightness: blue needs a lighter shade than yellow to read equally well."""
    return next(
        color
        for lightness in range(45, 91)
        if _luminance(color := _hsl(hue, saturation, lightness)) >= target or lightness == 90
    )


@dataclass(frozen=True, slots=True)
class _Palette:
    hue: int
    plate: _Color
    #: A tile on the plate, where a portrait is missing.
    tile: _Color
    title: _Color
    body: _Color
    soft: _Color


@cache
def _palette(hue: int) -> _Palette:
    """Every colour of a plate and of the text on it, from one hue."""
    return _Palette(
        hue,
        plate=_hsl(hue, 58, 10),
        tile=_hsl(hue, 52, 19),
        title=_bright(hue, 86, 0.44),
        body=_bright(hue, 62, 0.5),
        soft=_bright(hue, 42, 0.32),
    )


@cache
def _font(face: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(_ASSETS / f"{face}.ttf"), size)


def _decode(images: Mapping[str, bytes], url: str | None, width: int, height: int) -> Image.Image | None:
    """The picture behind ``url``, scaled down to cover ``width`` by ``height``; one smaller than that stays as it is."""
    if url is None or url not in images:
        return None
    try:
        # One at a time, whatever is being drawn: a decoded source is by far the largest thing in the bot's memory.
        with _DECODING:
            if _webp_pixels(images[url]) * _WEBP_COST > _DECODE_LIMIT:
                logger.warning(f"Discord picture: {url} is too large to open")
                return None
            with Image.open(io.BytesIO(images[url])) as source:
                cost = _PROGRESSIVE_COST if "progressive" in source.info else _DECODE_COST
                if source.width * source.height * cost > _DECODE_LIMIT:
                    logger.warning(f"Discord picture: {url} is too large to open")
                    return None
                source.draft("RGB", (2 * width, 2 * height))
                art = _reduced(source, min(source.width // width, source.height // height) // 2)
            scale = max(width / art.width, height / art.height)
            if scale >= 1:
                return art
            size = (max(width, round(art.width * scale)), max(height, round(art.height * scale)))
            return art.resize(size, Image.Resampling.LANCZOS)
    except UnidentifiedImageError, Image.DecompressionBombError, OSError:
        logger.warning(f"Discord picture: {url} is not an image")
        return None


def _webp_pixels(data: bytes) -> int:
    """How many pixels a WebP holds, by its header, 0 for any other format: Pillow has no way to ask without room for two."""
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return 0
    if data[12:16] == b"VP8X":
        return (int.from_bytes(data[24:27], "little") + 1) * (int.from_bytes(data[27:30], "little") + 1)
    if data[12:16] == b"VP8L":
        size = int.from_bytes(data[21:25], "little")
        return ((size & 0x3FFF) + 1) * ((size >> 14 & 0x3FFF) + 1)
    return (int.from_bytes(data[26:28], "little") & 0x3FFF) * (int.from_bytes(data[28:30], "little") & 0x3FFF)


def _reduced(source: Image.Image, factor: int) -> Image.Image:
    """``source`` as RGBA, ``factor`` times smaller; in bands, as Pillow scales a premultiplied copy of what it is given."""
    if factor < 2:
        return source.convert("RGBA")
    reduced = Image.new("RGBA", (-(-source.width // factor), -(-source.height // factor)))
    band = max(1, 256 // factor) * factor
    for top in range(0, source.height, band):
        part = source.crop((0, top, source.width, min(source.height, top + band)))
        reduced.paste(part.convert("RGBA").reduce(factor), (0, top // factor))
    return reduced


def _line(
    draw: ImageDraw.ImageDraw,
    xy: tuple[float, float],
    text: str,
    size: int,
    color: _Color,
    *,
    room: float,
    face: str = "onest-600",
    anchor: str = "lm",
) -> float:
    """One line no wider than ``room``: set smaller first, down to half but not under 21 px, then cut. Returns its width."""
    tracking = _TRACKING if face == "onest-900" else 0

    def width(value: str) -> float:
        return _font(face, size).getlength(value) + tracking * size * len(value)

    smallest = max(size // 2, min(size, 21))
    while size > smallest and width(text) > room:
        size -= 1
    if width(text) > room:
        while text and width(text + "…") > room:
            text = text[:-1]
        text = text.rstrip() + "…"
    font, step = _font(face, size), tracking * size
    if not tracking:
        draw.text(xy, text, font=font, fill=color, anchor=anchor)
        return font.getlength(text)
    # Pillow has no letter-spacing, so the line goes glyph by glyph.
    x, y = xy
    length = font.getlength(text) + step * (len(text) - 1)
    if anchor[0] == "r":
        x -= length
    for i, char in enumerate(text):
        draw.text((x + font.getlength(text[:i]) + step * i, y), char, font=font, fill=color, anchor=f"l{anchor[1]}")
    return length


def _jpeg(image: Image.Image) -> bytes:
    """The finished picture as an upload; full-size chroma keeps coloured text clean on a dark plate."""
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=86, subsampling=0, optimize=True)
    return buffer.getvalue()


def _slant(width: int, height: int, *, left: bool = True, right: bool = True) -> Image.Image:
    """The mask of a box whose named edges lean, drawn 4x and scaled down so the cut is smooth."""
    scale = 4
    lean = height * _LEAN
    mask = Image.new("L", (width * scale, height * scale))
    corners = ((lean if left else 0, 0), (width, 0), (width - (lean if right else 0), height), (0, height))
    ImageDraw.Draw(mask).polygon([(x * scale, y * scale) for x, y in corners], fill=255)
    return mask.reduce(scale)


def _rows(size: tuple[int, int], value: Callable[[int], float]) -> Image.Image:
    """A mask holding ``value(y)``, 0 to 1, along each row."""
    column = Image.new("L", (1, size[1]))
    column.putdata([round(255 * value(y)) for y in range(size[1])])
    return column.resize(size, Image.Resampling.NEAREST)


def _between(y: float, start: float, end: float) -> float:
    """How far ``y`` has come from ``start`` to ``end``, 0 to 1."""
    return min(1.0, max(0.0, (y - start) / (end - start)))
