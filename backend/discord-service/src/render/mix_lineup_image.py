"""The matchup picture a lineup card shows: a 1200x630 JPEG drawn here, from the stored lineup.

:func:`src.render.mix.lineup_picture` decides what the picture says; this module lays
it out in the look of the site's match picture: the next map's art cut by one
diagonal, each half washed in its team's colour and dissolving into a dark plate
where the text lies. The map is named in the top left corner, the game in the top
right one, the rosters stand along the bottom with the captain in bold.

Pictures come by URL: the map's art as the database holds it (``image_path``),
the game's role icons and its ladder's rank emblems, served by the site
(:mod:`src.render.mix`). The caller fetches them (``LineupPicture.image_urls``)
and hands the bytes to :func:`render_jpeg`; the post goes whatever failed to
load: without the map's art the halves are plain colour, a missing role icon
leaves the role's name in its place, a missing emblem is simply left out. The
font (Onest, the site's own) is a local copy in ``assets/lineup``, and Full flex
wears the shape of the bot's own emoji.

``LineupPicture.filename`` hashes everything the picture says: a card whose
picture would come out the same names the same file, so the projector can tell an
unchanged card from a changed one without drawing anything.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache

from PIL import Image, ImageChops, ImageDraw

from src.render.image_style import (
    _ASSETS,
    _LEAN,
    _between,
    _Color,
    _decode,
    _font,
    _hsl,
    _jpeg,
    _line,
    _Palette,
    _palette,
    _rows,
    _slant,
)
from src.role_art import tinted

__all__ = ("LineupPicture", "LineupRole", "LineupSeat", "LineupTeam", "render_jpeg")

_FLEX = _ASSETS.parent / "emoji" / "flex.png"

WIDTH, HEIGHT = 1200, 630
_MARGIN = 48
#: The line along the cut, a neutral between the two plates.
_INK = (12, 13, 18)
#: The site's two sides: teal, then amber.
_HUES = (186, 24)
#: How far a diagonal travels over the picture's height, and the width of the line along it.
_DX, _CUT = round(HEIGHT * _LEAN), 10

#: The plate covers the art this far down, for the two corners to lie on.
_HEADER = 215
#: The rosters end here, whatever their size; from six seats on they grow upwards, to ``_TEAMS_TOP`` at most.
_TEAMS_BOTTOM, _TEAMS_TOP = 596, 190
#: A team's name over its roster, and one seat.
_NAME_HEIGHT, _SEAT_HEIGHT = 88, 38
#: What a role written by name may take of its row; the rest is the player's.
_ROLE_NAME_WIDTH = 120
#: A role icon is opened at this size: the shape may be small within its margins.
_ROLE_ART = 256
#: The air between a cut and the rosters along it, when there are more than two.
_CUT_PAD = 10


@dataclass(frozen=True, slots=True)
class LineupRole:
    """What marks a seat's role: its icon, or its name while there is no icon to draw."""

    name: str
    #: The icon's URL, a shape filled with the team's colour; ``None`` when the game draws none.
    icon: str | None = None
    #: The game's own colour for the role (``#rrggbb``). The picture keeps to the team's.
    color: str | None = None
    #: A Full flex seat, whose icon is the bot's own.
    flex: bool = False


@dataclass(frozen=True, slots=True)
class LineupSeat:
    #: ``None`` in a one-role game: there is nothing to tell apart, and no column is kept for it.
    role: LineupRole | None
    name: str
    rating: int
    #: The rank badge's URL, ``None`` for none.
    division_icon: str | None
    captain: bool = False
    #: 1-based lane of a lane-balanced mix; a divider is drawn where it changes. ``None``: not laned.
    lane: int | None = None


@dataclass(frozen=True, slots=True)
class LineupTeam:
    name: str
    average: int | None
    seats: tuple[LineupSeat, ...]


@dataclass(frozen=True, slots=True)
class LineupPicture:
    kicker: str
    title: str
    #: The metrics under the title (``Разрыв по рангу 9``, ``Победа +25``).
    pills: tuple[str, ...]
    teams: tuple[LineupTeam, ...]
    #: ``None`` before anyone rolled a map.
    map_name: str | None
    gamemode: str | None
    map_image: str | None

    @property
    def filename(self) -> str:
        """``lineup-<digest>.jpg``: the same picture, the same name."""
        digest = hashlib.sha1(repr(self).encode(), usedforsecurity=False).hexdigest()[:12]
        return f"lineup-{digest}.jpg"

    @property
    def image_urls(self) -> set[str]:
        """Every picture this one is drawn with, by URL: what the caller fetches for :func:`render_jpeg`."""
        seats = [seat for team in self.teams for seat in team.seats]
        urls = {
            self.map_image,
            *(seat.division_icon for seat in seats),
            *(seat.role.icon for seat in seats if seat.role),
        }
        return {url for url in urls if url}


@dataclass(frozen=True, slots=True)
class _Column:
    """Where one roster stands."""

    #: Its left edge at ``_TEAMS_BOTTOM``.
    x: int
    width: int
    #: One of three or more: its rows follow the cuts, and a role without an icon is down to three letters.
    narrow: bool

    def left(self, y: int) -> int:
        return self.x + (round((_TEAMS_BOTTOM - y) * _LEAN) if self.narrow else 0)

    def role(self, role: LineupRole) -> str:
        return role.name[:3] if self.narrow else role.name


def _columns(count: int, top: int) -> tuple[list[int], list[_Column]]:
    """The cuts between ``count`` teams, by their middles, and the rosters' columns."""
    if count == 1:
        return [], [_Column(_MARGIN, WIDTH - 2 * _MARGIN, False)]
    if count == 2:
        cut = WIDTH // 2
        return [cut], [_Column(_MARGIN, cut - 160, False), _Column(cut + 76, WIDTH - _MARGIN - cut - 76, False)]
    # Upright columns would lose the whole lean of the cuts; leaning ones share all the width there is.
    gap = _CUT + 2 * _CUT_PAD
    lean = round((_TEAMS_BOTTOM - top) * _LEAN)
    width = (WIDTH - 2 * _MARGIN - lean - gap * (count - 1)) // count
    columns = [_Column(_MARGIN + index * (width + gap), width, True) for index in range(count)]
    rise = round((_TEAMS_BOTTOM - HEIGHT / 2) * _LEAN)
    return [column.x - gap // 2 + rise for column in columns[1:]], columns


@cache
def _flex_shape() -> Image.Image:
    with Image.open(_FLEX) as source:
        return source.convert("RGBA")


def _soft_light(base: float, tint: float) -> float:
    """W3C compositing's ``soft-light``, both channels 0 to 1."""
    if tint <= 0.5:
        return base - (1 - 2 * tint) * base * (1 - base)
    lifted = ((16 * base - 12) * base + 4) * base if base <= 0.25 else math.sqrt(base)
    return base + (2 * tint - 1) * (lifted - base)


@cache
def _wash(color: _Color) -> list[int]:
    """The lookup table that washes art with ``color``: soft light, then a 28% coat."""
    return [
        round(255 * (0.72 * _soft_light(value / 255, channel / 255) + 0.28 * channel / 255))
        for channel in color
        for value in range(256)
    ]


def _veil(width: int, lift: int) -> Image.Image:
    """Where the plate covers the art: under the header, and from the middle down to the rosters."""

    def covered(y: int) -> float:
        top = (
            0.96 - 0.16 * _between(y, 0, _HEADER / 2)
            if y < _HEADER / 2
            else 0.8 * (1 - _between(y, _HEADER / 2, _HEADER))
        )
        return 1 - (1 - top) * (1 - 0.96 * _between(y, 120 - lift, 430 - lift))

    return _rows((width, HEIGHT), covered)


def _side(art: Image.Image | None, width: int, focus: float, p: _Palette, lift: int) -> Image.Image:
    """One team's part of the picture: its piece of the art (``focus``: 0 left, 1 right) in its colour."""
    if art is None:
        side = Image.new("RGB", (width, HEIGHT), _hsl(p.hue, 70, 32))
    else:
        left = round((art.width - width) * focus)
        top = (art.height - HEIGHT) // 2
        side = art.crop((left, top, left + width, top + HEIGHT)).point(_wash(_hsl(p.hue, 90, 50)))
    side.paste(p.plate, (0, 0, width, HEIGHT), _veil(width, lift))
    return side


def _scaled(art: Image.Image | None, width: int) -> Image.Image | None:
    """The art at the smallest size that covers one side."""
    if art is None:
        return None
    scale = max(width / art.width, HEIGHT / art.height)
    size = (max(width, round(art.width * scale)), max(HEIGHT, round(art.height * scale)))
    return art.convert("RGB").resize(size, Image.Resampling.LANCZOS, reducing_gap=2.0)


def _corner(
    draw: ImageDraw.ImageDraw,
    lines: tuple[str | None, ...],
    heading: int,
    x: int,
    anchor: str,
    room: int,
    p: _Palette,
) -> None:
    """A heading and the smaller lines under it, in one of the top corners."""
    y = 30.0
    for i, text in enumerate(filter(None, lines)):
        size, height, face, color = (
            (24, 24 * 1.3, "onest-600", p.body) if i else (heading, heading * 1.05, "onest-900", p.title)
        )
        _line(draw, (x, y + height / 2), text, size, color, room=room, face=face, anchor=anchor)
        y += height


def _team(
    image: Image.Image,
    draw: ImageDraw.ImageDraw,
    team: LineupTeam,
    column: _Column,
    top: int,
    step: int,
    p: _Palette,
    images: Mapping[str, bytes],
    shapes: Mapping[LineupRole, Image.Image | None],
) -> None:
    middle = top + 42
    _line(draw, (column.left(middle), middle), team.name, 66, p.title, room=column.width, face="onest-900")
    size = min(25, step - 8, column.width // 12)
    icon_size, badge_size = min(24, step - 8, size), min(32, step - 4, size + 7)
    role_size, gap = min(17, size - 4), min(12, size // 2)
    soft = "#{:02x}{:02x}{:02x}".format(*p.soft)
    glyphs = {
        role: tinted(shape, soft, icon_size) if shape is not None else None
        for role, shape in shapes.items()
        if any(seat.role == role for seat in team.seats)
    }
    role_width = _role_column(glyphs, icon_size, role_size, gap, column)
    for index, seat in enumerate(team.seats):
        row = top + _NAME_HEIGHT + step * index
        middle = row + step // 2
        left = column.left(middle)
        right = left + column.width
        if index and team.seats[index - 1].lane != seat.lane:
            draw.line((left, row, right, row), fill=p.soft, width=2)
        if seat.role is not None:
            glyph = glyphs[seat.role]
            if glyph is not None:
                image.paste(glyph, (left, middle - icon_size // 2), glyph)
            else:
                _line(draw, (left, middle), column.role(seat.role), role_size, p.soft, room=_ROLE_NAME_WIDTH)
        badge_x = left + role_width
        badge = _decode(images, seat.division_icon, badge_size, badge_size)
        if badge is not None:
            badge.thumbnail((badge_size, badge_size), Image.Resampling.LANCZOS)
            image.paste(badge, (badge_x + (badge_size - badge.width) // 2, middle - badge.height // 2), badge)
        rating = _line(draw, (right, middle), str(seat.rating), size - 3, p.soft, room=120, anchor="rm")
        name_x = badge_x + badge_size + gap
        face = "onest-700" if seat.captain else "onest-400"
        _line(draw, (name_x, middle), seat.name, size, p.body, room=right - rating - size * 2 // 3 - name_x, face=face)


def _role_column(
    glyphs: Mapping[LineupRole, Image.Image | None], icon_size: int, role_size: int, gap: int, column: _Column
) -> int:
    """How wide the role column is, its gap included: the widest mark drawn in it, nothing in a one-role game."""
    font = _font("onest-600", role_size)
    widths = [
        icon_size if glyph is not None else min(_ROLE_NAME_WIDTH, round(font.getlength(column.role(role))))
        for role, glyph in glyphs.items()
    ]
    return max(widths) + gap if widths else 0


def render_jpeg(picture: LineupPicture, images: Mapping[str, bytes]) -> bytes:
    """``picture`` drawn as a JPEG; ``images`` are its ``image_urls`` as the caller fetched them, by URL."""
    teams = picture.teams or (LineupTeam(name="—", average=None, seats=()),)
    count = len(teams)
    # Both rosters share a grid; one of five seats or fewer starts where a roster of five does.
    rows = max(5, *(len(team.seats) for team in teams))
    step = min(_SEAT_HEIGHT, (_TEAMS_BOTTOM - _TEAMS_TOP - _NAME_HEIGHT) // rows)
    top = _TEAMS_BOTTOM - rows * step - _NAME_HEIGHT
    lift = _TEAMS_BOTTOM - 5 * _SEAT_HEIGHT - _NAME_HEIGHT - top

    if picture.map_name:
        metrics = ", ".join(pill if i == 0 else pill[:1].lower() + pill[1:] for i, pill in enumerate(picture.pills))
        first, second = (picture.map_name, picture.gamemode), (picture.title, picture.kicker, metrics)
    else:
        # Nobody rolled a map yet: the game takes its corner, the metrics the other.
        first, second = (picture.title, picture.kicker), picture.pills

    palettes = [_palette(_HUES[index % 2]) for index in range(count)]
    cuts, columns = _columns(count, top)
    edges = [-_DX, *cuts, WIDTH + _DX]
    spans = [(max(0, edges[i] - _DX // 2), min(WIDTH, edges[i + 1] + _DX // 2)) for i in range(count)]
    image = Image.new("RGB", (WIDTH, HEIGHT))
    widest = max(end - start for start, end in spans)
    art = _scaled(_decode(images, picture.map_image, widest, HEIGHT), widest)
    for index, ((start, end), p) in enumerate(zip(spans, palettes, strict=True)):
        side = _side(art, end - start, index / (count - 1) if count > 1 else 0.5, p, lift)
        image.paste(side, (start, 0), _slant(end - start, HEIGHT, right=False) if index else None)
    line = _slant(_CUT + _DX, HEIGHT)
    if count > 2:
        # The two corners reach over the outer cuts: the lines begin under them.
        line = ImageChops.multiply(line, _rows(line.size, lambda y: _between(y, 130, 200)))
    for cut in cuts:
        image.paste(_INK, (cut - (_DX + _CUT) // 2, 0), line)

    draw = ImageDraw.Draw(image)
    _corner(draw, first, 58, _MARGIN, "lm", 520, palettes[0])
    _corner(draw, second, 36, WIDTH - _MARGIN, "rm", 452, palettes[-1])
    shapes = {
        role: _flex_shape() if role.flex else _decode(images, role.icon, _ROLE_ART, _ROLE_ART)
        for role in {seat.role for team in teams for seat in team.seats}
        if role
    }
    for team, column, p in zip(teams, columns, palettes, strict=True):
        _team(image, draw, team, column, top, step, p, images, shapes)

    return _jpeg(image)
