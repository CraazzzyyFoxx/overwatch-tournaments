"""One game as the bot shows it, read off its module (``shared.disciplines``).

Every surface asks a :class:`DisciplineLook` -- what the game and its roles are called, what marks a role or a rank,
which account a player links, whether its logs come through Discord -- and never compares the game's code. A new game
needs its module and its pictures, not a line here: ``tests/test_every_discipline.py`` walks the registry, and a game
nobody wrote, through every card, form and picture.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import PurePosixPath

from discord.utils import escape_markdown

from shared.core.social import PROVIDERS
from shared.disciplines import DisciplineSpec, RoleSpec, discipline
from shared.division_grid import ladder_grid
from shared.domain.roster_shape import FLEX_SLOT_CODE
from src.ui import EMOJI, emoji, shortcode

__all__ = ("NEUTRAL_TINT", "DisciplineLook")

#: Full flex is the core's own word and picture, the same in every game that has it.
_FLEX_NAMES = {"ru": "Флекс", "en": "Flex"}

#: What an icon with no colour of its own is painted: the originals are white, invisible on Discord's light theme.
NEUTRAL_TINT = "#8a949e"

#: Discord caps an emoji name at 32 characters, ``owt_`` included.
_NAME_LIMIT = 28
_UNSAFE = re.compile(r"[^a-z0-9]+")


def _emoji_name(*parts: str) -> str:
    """``parts`` as one emoji name. A name past Discord's limit is cut and told apart by a hash of the whole, so two
    long ones never share a picture."""
    name = _UNSAFE.sub("_", "_".join(parts).lower()).strip("_")
    if len(name) <= _NAME_LIMIT:
        return name
    digest = hashlib.sha1(name.encode(), usedforsecurity=False).hexdigest()[:6]
    return f"{name[: _NAME_LIMIT - 7]}_{digest}"


@dataclass(frozen=True, slots=True)
class DisciplineLook:
    spec: DisciplineSpec

    @classmethod
    def of(cls, code: str) -> DisciplineLook:
        """The look of ``code``; a code with no module is called by its code and has no roles, ranks or pictures."""
        return cls(discipline(code))

    @property
    def name(self) -> str:
        return self.spec.name

    @property
    def short_name(self) -> str:
        return self.spec.short_name or self.spec.name

    @property
    def icon(self) -> str:
        """The shortcode of the game's icon; a game with no module gets the plain gamepad."""
        name = f"game_{self.spec.code}"
        return emoji(name) if name in EMOJI else "🎮"

    @property
    def roles(self) -> tuple[RoleSpec, ...]:
        """The game's rated roles in its own order."""
        return self.spec.rated_dimension.roles if self.spec.dimensions else ()

    @property
    def picks_roles(self) -> bool:
        """Whether there is a role to choose: one role is no role, and nothing names, counts or marks it."""
        return len(self.roles) > 1

    @property
    def login(self) -> str | None:
        """The account beside Discord a player signs in with to join a mix; ``None`` when the game has none."""
        provider = PROVIDERS.get(self.spec.identity_provider or "")
        return provider.label if provider is not None and provider.supports_oauth else None

    @property
    def reads_discord_logs(self) -> bool:
        """Whether the game's module decodes a match-log file posted in a Discord channel."""
        return "discord" in self.spec.ingestors

    # --- roles -----------------------------------------------------------------

    def role_name(self, locale: str, code: str) -> str:
        """What players call ``code``; a code the game does not have reads as itself (unescaped)."""
        if code == FLEX_SLOT_CODE:
            return _FLEX_NAMES.get(locale, _FLEX_NAMES["en"])
        role = self._role(code)
        return role.names.get(locale, role.name) if role is not None else code

    def role_mark(self, locale: str, code: str) -> str:
        """``code`` where nothing else names it: its emoji -- its name until that is uploaded -- or, for a role with
        no icon, its name."""
        if code == FLEX_SLOT_CODE:
            return emoji(FLEX_SLOT_CODE)
        name = self.role_name(locale, code)
        role = self._role(code)
        if role is None or _picture(role) is None:
            return escape_markdown(name)
        return shortcode(self._role_emoji(role), name)

    def role_icon(self, code: str) -> str:
        """The emoji shown beside a role's name; ``""`` for a role with no icon."""
        role = self._role(code)
        return shortcode(self._role_emoji(role)) if role is not None and _picture(role) is not None else ""

    def role_picture(self, code: str) -> tuple[str, str | None] | None:
        """``(site-relative PNG, "#rrggbb" or None)`` of a role's icon: a shape to be filled with the colour."""
        role = self._role(code)
        path = _picture(role) if role is not None else None
        return (path, role.attrs.get("color")) if role is not None and path is not None else None

    def _role(self, code: str) -> RoleSpec | None:
        return next((role for role in self.roles if role.code == code), None)

    # --- ranks -----------------------------------------------------------------

    def badge(self, rank: int | None) -> str:
        """The badge shortcode of the tier ``rank`` lands in on the game's own ladder; ``""`` for no rank or a game
        without a ladder -- never a workspace grid's tier, which has no emoji."""
        picture = self.badge_picture(rank)
        return shortcode(self._badge_emoji(picture)) if picture is not None else ""

    def badge_picture(self, rank: int | None) -> str | None:
        """The site-relative emblem behind :meth:`badge`."""
        ladder = ladder_grid(self.spec.code)
        return ladder.resolve_division(rank).icon_url if ladder is not None and rank is not None else None

    # --- the uploads these shortcodes name -------------------------------------

    def pictures(self) -> Iterator[tuple[str, str, str | None]]:
        """``(emoji name, site-relative picture, tint)`` of every emoji this game brings: its roles' icons, filled
        with ``tint``, and its ladder's emblems, uploaded as they are."""
        for role in self.roles if self.picks_roles else ():
            if (icon := _picture(role)) is not None:
                yield self._role_emoji(role), icon, role.attrs.get("color") or NEUTRAL_TINT
        ladder = ladder_grid(self.spec.code)
        for tier in ladder.tiers if ladder is not None else ():
            yield self._badge_emoji(tier.icon_url), tier.icon_url, None

    def _role_emoji(self, role: RoleSpec) -> str:
        """``ow_tank``. Named by the game's short mark: a card's 4000 characters are counted with the names in."""
        return _emoji_name(self.short_name, role.code)

    def _badge_emoji(self, icon_url: str) -> str:
        """``div_ow_gold_3``: the emblem's file name, so ranks that share a picture share one emoji (Deadlock's Mystic
        1..6), with the game's mark, because two ladders share tier names."""
        return _emoji_name("div", self.short_name, PurePosixPath(icon_url).stem)


def _picture(role: RoleSpec) -> str | None:
    """A role's icon as a raster: Discord and Pillow read no SVG, so a module's ``tank.svg`` has a ``tank.png`` twin."""
    icon = role.attrs.get("icon")
    return re.sub(r"\.svg$", ".png", icon) if icon else None
