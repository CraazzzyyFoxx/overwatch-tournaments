"""A game's role icon, painted for Discord: the picture's silhouette filled with one colour.

The modules' icons are white shapes in wide transparent margins, made for the site's dark theme. The emoji upload
(``src.tools.emoji_sync``) and the lineup picture (``src.render.mix_lineup_image``) both need the shape alone.
"""

from __future__ import annotations

import io

from PIL import Image, ImageColor

__all__ = ("emoji_png", "tinted")

#: An emoji is uploaded at 128 px with the glyph on 84% of it, like the set ``gen-discord-emoji.mjs`` draws.
_EMOJI, _EMOJI_GLYPH = 128, 108


def tinted(source: Image.Image, color: str, size: int) -> Image.Image:
    """``source``'s own shape in ``color`` (``#rrggbb``), its margins trimmed, centred on a ``size`` square."""
    alpha = source.convert("RGBA").getchannel("A")
    alpha = alpha.crop(alpha.getbbox())
    scale = size / max(alpha.size)
    alpha = alpha.resize(
        (max(1, round(alpha.width * scale)), max(1, round(alpha.height * scale))), Image.Resampling.LANCZOS
    )
    mask = Image.new("L", (size, size), 0)
    mask.paste(alpha, ((size - alpha.width) // 2, (size - alpha.height) // 2))
    out = Image.new("RGBA", (size, size), ImageColor.getrgb(color))
    out.putalpha(mask)
    return out


def emoji_png(source: Image.Image, color: str) -> bytes:
    """``source`` as an emoji upload."""
    canvas = Image.new("RGBA", (_EMOJI, _EMOJI), (0, 0, 0, 0))
    margin = (_EMOJI - _EMOJI_GLYPH) // 2
    canvas.paste(tinted(source, color, _EMOJI_GLYPH), (margin, margin))
    buffer = io.BytesIO()
    canvas.save(buffer, "PNG", optimize=True)
    return buffer.getvalue()
