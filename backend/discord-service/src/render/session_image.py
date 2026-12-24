"""Draw a session at 1200 px, for reading at Discord's roughly 550 px wide.

The day's score stands on a dark plate beside the most played heroes, cut by the family's diagonal. The plate takes
its hue from the first of those portraits. What went well is in a green bar, what did not in a pink one.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from itertools import chain

from PIL import Image, ImageDraw, ImageFilter, ImageOps

from src.render.image_style import (
    _LEAN,
    _between,
    _Color,
    _decode,
    _font,
    _hsl,
    _jpeg,
    _line,
    _palette,
    _rows,
    _slant,
)
from src.render.session import Hero, Highlight, SessionPicture

WIDTH = 1200
_LEFT, _RIGHT = 56, WIDTH - 56
#: The plate's hue on a day with no picture to take it from.
_HUE = 84
#: A bar's fill and the text on it: what went well, what did not.
_GOOD, _BAD = ((102, 222, 169), (5, 43, 27)), ((255, 143, 148), (43, 5, 7))
_BAR_PAD, _MARK, _MARK_GAP = 26, 40, 14
#: The portraits' height at least, and where the first of them starts at its foot, by how many there are.
_STRIPS, _STRIPS_X = 400, (WIDTH, 800, 660, 560)
#: The size a strip's portrait is opened at: no strip is taller.
_PORTRAIT = 512
_COLUMNS, _COLUMN, _COLUMN_GAP = 3, 336, 40
_FACE, _FACE_STEP = 76, 102


def _lines(text: str, width: float, size: int) -> list[str]:
    font = _font("onest-600", size)
    lines: list[str] = []
    for word in re.sub(r"(?<=\d) (?=\d{3}\b)", "\u00a0", text).split(" "):
        word = word.replace("\u00a0", " ")
        if lines and font.getlength(f"{lines[-1]} {word}") <= width:
            lines[-1] += " " + word
        else:
            lines.append(word)
    return lines


@cache
def _trophy(color: _Color) -> Image.Image:
    scale = 4
    glyph = Image.new("RGBA", (_MARK * scale, _MARK * scale))
    pen = ImageDraw.Draw(glyph)

    def points(*coords):
        return tuple((v - 4) * scale for v in coords)

    stroke = 3 * scale
    pen.arc(points(9, 10, 39, 27), 0, 180, fill=color, width=stroke)
    pen.polygon(points(15, 10, 33, 10, 32, 21, 28, 26, 24, 28, 20, 26, 16, 21), fill=color)
    pen.line(points(24, 26, 24, 38), fill=color, width=stroke)
    pen.line(points(15, 38, 33, 38), fill=color, width=stroke)
    return glyph.reduce(scale)


def _rounded(width: int, height: int, radius: int) -> Image.Image:
    mask = Image.new("L", (width * 4, height * 4))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, width * 4 - 1, height * 4 - 1), radius=radius * 4, fill=255)
    return mask.reduce(4)


def _hue(art: Image.Image) -> int | None:
    """The hue a picture is remembered by, ``None`` for a grey one: vivid pixels outweigh skin and steel."""
    small = art.resize((32, 32), Image.Resampling.BOX)
    pixels = zip(
        small.convert("RGB").convert("HSV").get_flattened_data(),
        small.getchannel("A").get_flattened_data(),
        strict=True,
    )
    hues = [(h * 360 / 256, s * v) for (h, s, v), alpha in pixels if alpha > 128 and s > 64 and v > 40]
    if not hues:
        return None
    area = [0] * 24
    for hue, weight in hues:
        area[int(hue // 15)] += weight
    peak = max(range(24), key=lambda i: area[i - 1] / 2 + area[i] + area[(i + 1) % 24] / 2) * 15 + 7.5
    near = [(off, weight) for hue, weight in hues if abs(off := (hue - peak + 540) % 360 - 180) < 22]
    return round(peak + sum(off * weight for off, weight in near) / sum(weight for _, weight in near)) % 360


def _strip(art: Image.Image | None, hue: int, width: int, height: int) -> Image.Image:
    """One portrait over a gradient of its own colour, or the gradient alone."""
    strip = Image.new("RGB", (width, height), _hsl(hue, 80, 58))
    strip.paste(_hsl(hue, 70, 26), (0, 0, width, height), _rows((width, height), lambda y: y / height))
    if art is not None:
        size = max(width, height)
        face = ImageOps.fit(art, (size, size), Image.Resampling.LANCZOS).filter(ImageFilter.UnsharpMask(1, 60, 0))
        strip.paste(face, ((width - size) // 2, 0), face)
    shade = _rows((width, height), lambda y: _between(y, height * 0.8, height * 1.5))
    strip.paste(_hsl(hue, 60, 14), (0, 0, width, height), shade)
    return strip


@dataclass(frozen=True, slots=True)
class _Row:
    """One highlight, laid out: its detail beside the title when both fit, under it otherwise."""

    title: str
    beside: str
    below: list[str]
    #: A record's trophy or a rank's emblem. A hero's portrait is in the grid below already.
    mark: Image.Image | None
    height: int


def _row(row: Highlight, ink: _Color, images: Mapping[str, bytes], faces: set[str | None]) -> _Row:
    mark = _trophy(ink) if row.trophy else None if row.image in faces else _decode(images, row.image, _MARK, _MARK)
    width = _font("onest-700", 29).getlength(row.title) + 40 + _font("onest-600", 25).getlength(row.detail)
    room = _RIGHT - _LEFT - 2 * _BAR_PAD
    beside = width + (_MARK + _MARK_GAP if mark else 0) <= room
    below = [] if beside else _lines(row.detail, room, 25)
    return _Row(row.title, row.detail if beside else "", below, mark, 44 + 32 * len(below))


def _strips(
    image: Image.Image, heroes: list[Hero], portraits: Mapping[str | None, Image.Image], hue: int, height: int
) -> None:
    """The heroes in slanted strips up to the right edge; one with no portrait keeps the plate's ``hue``."""
    x0, lean = _STRIPS_X[len(heroes)], round(height * _LEAN)
    step = (WIDTH - x0 - lean) // len(heroes) + lean // len(heroes)
    for i, hero in enumerate(heroes):
        last = i == len(heroes) - 1
        x = x0 + i * step
        width = WIDTH - x if last else step + lean - 10
        art = portraits.get(hero.image)
        own = _hue(art) if art else None
        strip = _strip(art, hue if own is None else own, width, height)
        image.paste(strip, (x, 0), _slant(width, height, right=not last))


def render_jpeg(p: SessionPicture, images: Mapping[str, bytes]) -> bytes:
    en = p.locale == "en"
    # A hero played in two queues has two cells in the grid, but one strip.
    distinct: dict[str, Hero] = {}
    for hero in p.heroes:
        distinct.setdefault(hero.name, hero)
    shown = list(distinct.values())[:3]
    sizes = {hero.image: _FACE for hero in p.heroes} | {hero.image: _PORTRAIT for hero in shown}
    portraits = {url: art for url, size in sizes.items() if (art := _decode(images, url, size, size))}
    seen = chain(
        (portraits.get(hero.image) for hero in shown),
        (_decode(images, row.image, _MARK, _MARK) for row in (*p.bad, *p.good)),
    )
    colors = _palette(next((hue for art in seen if art and (hue := _hue(art)) is not None), _HUE))

    # Everything is measured first: the picture is as tall as the day needs. ``foot`` is the air under the score.
    foot = 36 if shown else 0
    room = _STRIPS_X[len(shown)] - _LEFT - 20
    if p.wins:
        big, big_height = "", 150
        facts = [(p.result, 27, "onest-600", colors.title), (p.matches, 26, "onest-400", colors.soft)]
        facts += [(queue, 26, "onest-600", colors.body) for queue in p.queues]
        notes = _lines(p.hidden, _RIGHT - _LEFT, 25) if p.hidden else []
    else:
        big, big_height = "No games were seen" if en else "Игр не видно", 74
        facts = [(line, 27, "onest-400", colors.soft) for line in _lines(p.hidden, room, 27)]
        notes = []
    facts = [fact for fact in facts if fact[0]]
    top = max(_STRIPS if shown else 0, (156 if p.period else 124) + 24 + big_height + 33 * len(facts) + foot)
    facts_y = top - foot - 33 * len(facts)
    faces = {hero.image for hero in p.heroes}
    bars = [
        ([_row(row, ink, images, faces) for row in rows], fill, ink)
        for rows, (fill, ink) in ((p.good, _GOOD), (p.bad, _BAD))
        if rows
    ]
    notes_y = top + 36
    bars_y = notes_y + (32 * len(notes) + 20 if notes else 0)
    heroes_y = bars_y + sum(34 + sum(row.height for row in rows) for rows, _, _ in bars)
    heroes_y += 16 if bars else 56 if p.quiet else 0
    hero_rows = -(-len(p.heroes) // _COLUMNS)
    footer_y = heroes_y + (_FACE_STEP * hero_rows - (_FACE_STEP - _FACE) + 30 if hero_rows else 0)
    image = Image.new("RGB", (WIDTH, footer_y + 52), colors.plate)
    if shown:
        _strips(image, shown, portraits, colors.hue, top)
    draw = ImageDraw.Draw(image)

    _line(draw, (_LEFT, 68), p.name, 44, colors.title, room=room + (60 if shown else 0), face="onest-900")
    _line(draw, (_LEFT, 109), f"{p.date} · {p.game}", 26, colors.soft, room=room, face="onest-400")
    if p.period:
        _line(draw, (_LEFT, 142), p.period[0].upper() + p.period[1:], 26, colors.body, room=room)
    if big:
        _line(draw, (_LEFT, facts_y - big_height / 2), big, 60, colors.title, room=room, face="onest-900")
    else:
        # A long tally sets the whole score smaller, not its last part.
        size = min(150, int(150 * (room - 40) / _font("onest-900", 150).getlength(f"{p.wins}:{p.losses}")))
        x = _LEFT
        score = ((p.wins, size, colors.title), (":", size * 11 // 15, colors.soft), (p.losses, size, colors.soft))
        for value, at, color in score:
            x += 18 + _line(draw, (x, facts_y - 75), value, at, color, room=room, face="onest-900")
    for i, (value, size, face, color) in enumerate(facts):
        _line(draw, (_LEFT, facts_y + 33 * i + 16), value, size, color, room=room, face=face)
    for i, line in enumerate(notes):
        _line(draw, (_LEFT, notes_y + 32 * i + 16), line, 25, colors.soft, room=_RIGHT - _LEFT)
    if p.quiet:
        _line(draw, (_LEFT, bars_y + 13), p.quiet, 27, colors.body, room=_RIGHT - _LEFT)

    y = bars_y
    for rows, fill, ink in bars:
        height = 20 + sum(row.height for row in rows)
        image.paste(fill, (_LEFT, y), _rounded(_RIGHT - _LEFT, height, 20))
        y += 10
        start, end = _LEFT + _BAR_PAD, _RIGHT - _BAR_PAD
        for row in rows:
            x = end
            if row.beside:
                x -= _line(draw, (end, y + 22), row.beside, 25, ink, room=end - start, anchor="rm") + _MARK_GAP
            if row.mark:
                x = round(x) - _MARK
                mark = ImageOps.contain(row.mark, (_MARK, _MARK), Image.Resampling.LANCZOS)
                image.paste(mark, (x + (_MARK - mark.width) // 2, y + 22 - mark.height // 2), mark)
                x -= _MARK_GAP
            _line(draw, (start, y + 22), row.title, 29, ink, room=x - start, face="onest-700")
            for i, line in enumerate(row.below):
                _line(draw, (start, y + 54 + 32 * i), line, 25, ink, room=end - start)
            y += row.height
        y += 24

    tile = _rounded(_FACE, _FACE, 18)
    for i, hero in enumerate(p.heroes):
        x = _LEFT + i % _COLUMNS * (_COLUMN + _COLUMN_GAP)
        y = heroes_y + i // _COLUMNS * _FACE_STEP
        face = Image.new("RGB", (_FACE, _FACE), colors.tile)
        if art := portraits.get(hero.image):
            art = ImageOps.fit(art, (_FACE, _FACE), Image.Resampling.LANCZOS)
            face.paste(art, (0, 0), art)
        image.paste(face, (x, y), tile)
        x, end = x + _FACE + 16, x + _COLUMN
        score = _line(
            draw, (end, y + 38), hero.score.replace("–", ":"), 34, colors.title, room=120, face="onest-900", anchor="rm"
        )
        # The queue is named once, under the score, unless the day had several.
        queue, _, minutes = hero.detail.rpartition(" · ")
        details = [line for line in (queue if queue not in p.matches else "", minutes) if line]
        middles = (14, 41, 65) if len(details) == 2 else (26, 54)
        text_room = end - x - score - 12
        _line(draw, (x, y + middles[0]), hero.name, 28, colors.body, room=text_room, face="onest-700")
        for middle, line in zip(middles[1:], details, strict=True):
            _line(draw, (x, y + middle), line, 23, colors.soft, room=text_room, face="onest-400")
    footnote = (
        "Days are estimates: games appear when Blizzard publishes the totals."
        if en
        else "Дни приблизительны: игры видны, когда Blizzard публикует итоги."
    )
    _line(draw, (_LEFT, footer_y + 12), footnote, 22, colors.soft, room=_RIGHT - _LEFT, face="onest-400")
    return _jpeg(image)
