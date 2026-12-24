"""Draw a session at 1200 px, for reading at Discord's roughly 550 px wide."""

from __future__ import annotations

import io
import re
from collections.abc import Mapping
from functools import cache

from PIL import Image, ImageDraw

from src.render.image_style import _AMBER, _BG, _BORDER_2, _CARD, _FG, _FG_MUTED, _decode, _fit, _font
from src.render.session import SessionPicture

WIDTH = 1200
_LEFT, _RIGHT = 44, WIDTH - 44
_PAD, _MARK, _MARK_GAP = 24, 48, 14
_UP, _DOWN = (102, 222, 169), (255, 143, 148)


def _lines(text: str, width: int, size: int) -> list[str]:
    font = _font("inter-500", size)
    lines: list[str] = []
    for word in re.sub(r"(?<=\d) (?=\d{3}\b)", "\u00a0", text).split(" "):
        word = word.replace("\u00a0", " ")
        if lines and font.getlength(f"{lines[-1]} {word}") <= width:
            lines[-1] += " " + word
        else:
            lines.append(word)
    return lines


@cache
def _mark(color: tuple[int, int, int], trophy: bool) -> Image.Image:
    scale = 4
    glyph = Image.new("RGBA", (_MARK * scale, _MARK * scale))
    pen = ImageDraw.Draw(glyph)

    def points(*coords):
        return tuple(v * scale for v in coords)

    stroke = 3 * scale
    if trophy:
        pen.arc(points(9, 10, 39, 27), 0, 180, fill=_AMBER, width=stroke)
        pen.polygon(points(15, 10, 33, 10, 32, 21, 28, 26, 24, 28, 20, 26, 16, 21), fill=_AMBER)
        pen.line(points(24, 26, 24, 38), fill=_AMBER, width=stroke)
        pen.line(points(15, 38, 33, 38), fill=_AMBER, width=stroke)
    else:
        start, end = (38, 10) if color == _UP else (10, 38)
        pen.line(points(10, start, 38, end), fill=color, width=stroke)
        pen.line(points(19, end, 38, end, 38, 24), fill=color, width=stroke)
    return glyph.resize((_MARK, _MARK), Image.Resampling.LANCZOS)


def render_png(p: SessionPicture, images: Mapping[str, bytes]) -> bytes:
    en = p.locale == "en"
    groups = [
        (p.good, _UP, "Went well" if en else "Круто"),
        (p.bad, _DOWN, "Could be better" if en else "Не очень"),
    ]
    groups = [group for group in groups if group[0]]
    gap = 20
    width = (_RIGHT - _LEFT - gap) // 2 if len(groups) == 2 else _RIGHT - _LEFT
    note_width = width - 2 * _PAD - _MARK - _MARK_GAP
    notes = [[_lines(row.detail, note_width, 24) for row in rows] for rows, _, _ in groups]
    heights = [84 + sum(58 + 31 * len(lines) for lines in column) for column in notes]
    summary_top = 114 + (54 if p.period else 0)
    summary_height = (200 if p.queues else 194) if p.wins else 148
    highlights_y = summary_top + summary_height + 24 + (52 if p.hidden and p.wins else 0)
    highlights_height = max(heights, default=64 if p.quiet else 0)
    heroes_y = highlights_y + highlights_height + 22
    footer_y = heroes_y + (62 + 88 * ((len(p.heroes) + 1) // 2) if p.heroes else 0) + 18
    image = Image.new("RGBA", (WIDTH, footer_y + 68), _BG)
    draw = ImageDraw.Draw(image)

    def text(x, y, value, size, *, face="inter-500", color=_FG, anchor="lm", room=None):
        font = _font(face, size)
        draw.text(
            (x, y), _fit(draw, value, font, room) if room is not None else value, fill=color, font=font, anchor=anchor
        )

    def panel(x, y, w, h):
        draw.rounded_rectangle((x, y, x + w, y + h), radius=20, fill=_CARD, outline=_BORDER_2, width=2)

    def icon(url, x, middle, size):
        art = _decode(images, url)
        if art is None:
            return 0
        art.thumbnail((size, size), Image.Resampling.LANCZOS)
        image.alpha_composite(art, (x + (size - art.width) // 2, middle - art.height // 2))
        return size + _MARK_GAP

    text(_LEFT, 36, p.game, 23, color=_FG_MUTED)
    date_width = _font("inter-600", 32).getlength(p.date)
    text(_LEFT, 79, p.name, 44, face="onest-700", room=_RIGHT - _LEFT - date_width - _PAD)
    text(_RIGHT, 77, p.date, 32, face="inter-600", anchor="rm")
    if p.period:
        draw.line((_LEFT, 115, _LEFT, 146), fill=_AMBER, width=5)
        text(_LEFT + 17, 130, p.period[0].upper() + p.period[1:], 27, color=_AMBER)
    panel(_LEFT, summary_top, _RIGHT - _LEFT, summary_height)
    x, y = _LEFT + _PAD, summary_top
    if p.wins:
        text(x, y + _PAD, "Wins and losses" if en else "Победы и поражения", 25, color=_FG_MUTED, anchor="lt")
        score_face = _font("onest-700", 79)
        for value, color in [(p.wins, _UP), (" – ", _FG_MUTED), (p.losses, _DOWN)]:
            text(x, y + 96, value, 79, face="onest-700", color=color)
            x += score_face.getlength(value)
        bottom = y + summary_height - _PAD
        text(_LEFT + _PAD, bottom, p.result, 26, anchor="lb")
        x = 592
        draw.line((x - _PAD, y + _PAD, x - _PAD, bottom), fill=_BORDER_2, width=2)
        text(x, y + _PAD, "In matches" if en else "В матчах", 25, color=_FG_MUTED, anchor="lt")
        text(x, y + 83, p.matches, 32, face="inter-600", room=_RIGHT - x - _PAD)
        for i, queue in enumerate(reversed(p.queues)):
            text(x, bottom - 35 * i, queue, 25, anchor="lb")
        if p.hidden:
            text(_LEFT, highlights_y - 29, p.hidden, 25, color=_FG_MUTED, room=_RIGHT - _LEFT)
    else:
        text(x, y + _PAD, "No games were seen" if en else "Игр не видно", 42, face="onest-700", anchor="lt")
        text(x, y + summary_height - _PAD, p.hidden, 27, color=_FG_MUTED, anchor="lb")
    if p.quiet:
        text(_LEFT, highlights_y + 32, p.quiet, 30)
    for col, (rows, color, heading) in enumerate(groups):
        x = _LEFT + col * (width + gap)
        panel(x, highlights_y, width, heights[col])
        mark_x = x + _PAD
        text(mark_x, highlights_y + _PAD, heading, 32, face="onest-700", color=color, anchor="lt")
        y = highlights_y + 69
        for i, row in enumerate(rows):
            draw.line((mark_x, y, x + width - _PAD, y), fill=_BORDER_2)
            if not icon(row.image, mark_x, y + 33, _MARK):
                image.alpha_composite(_mark(color, row.trophy), (mark_x, y + 33 - _MARK // 2))
            tx = mark_x + _MARK + _MARK_GAP
            text(tx, y + 32, row.title, 26, face="inter-600", room=note_width)
            lines = notes[col][i]
            for k, line in enumerate(lines):
                text(tx, y + 80 + 31 * k, line, 24, color=_FG_MUTED, room=note_width, anchor="lb")
            y += 58 + 31 * len(lines)
    if p.heroes:
        text(_LEFT, heroes_y + 26, "Heroes" if en else "Герои", 34, face="onest-700")
        col_width = (_RIGHT - _LEFT - 32) // 2
        for i, hero in enumerate(p.heroes):
            x, y = _LEFT + i % 2 * (col_width + 32), heroes_y + 58 + i // 2 * 88
            draw.line((x, y, x + col_width, y), fill=_BORDER_2)
            tx = x + icon(hero.image, x, y + 43, 62)
            score_width = _font("inter-600", 30).getlength(hero.score)
            text(tx, y + 29, hero.name, 28, face="inter-600", room=x + col_width - tx - score_width - 20)
            text(tx, y + 63, hero.detail, 23, color=_FG_MUTED)
            text(x + col_width, y + 33, hero.score, 30, face="inter-600", anchor="rm")
    draw.line((_LEFT, footer_y, _RIGHT, footer_y), fill=_BORDER_2)
    footnote = (
        "Days are estimates: games appear when Blizzard publishes the totals."
        if en
        else "Дни приблизительны: игры становятся видны, когда Blizzard публикует итоги."
    )
    text(_LEFT, footer_y + 31, footnote, 23, color=_FG_MUTED)
    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, "PNG")
    return buffer.getvalue()
