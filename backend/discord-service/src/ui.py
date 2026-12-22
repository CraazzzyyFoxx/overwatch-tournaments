"""The look every Discord surface shares: one palette and the bot's emoji set.

A renderer writes an emoji as a shortcode, ``:owt_<name>:`` (:func:`emoji`),
and a button names one by ``<name>``. ``src.interactions.emoji`` swaps both for
the application emoji uploaded under ``owt_<name>`` -- or for the Unicode
fallback below when none is. The dev and prod bots are different applications
with different emoji ids, so no id ever leaves the bot; the name is the whole
contract.

A game's own emoji -- its roles and rank emblems -- are not listed here: their
names and pictures come from its module (:mod:`src.discipline_look`), which has
no Unicode for them. A shortcode that must not vanish until its picture is
uploaded carries the words to show instead (``:owt_ow_tank|Танк:``); any other
leaves nothing.
"""

from __future__ import annotations

import re

from shared.disciplines import DISCIPLINES

__all__ = (
    "AMBER",
    "BLUE",
    "EMOJI",
    "EMOJI_PREFIX",
    "GREEN",
    "RED",
    "SHORTCODE",
    "TEAL",
    "emoji",
    "shortcode",
)

GREEN = 0x10B981
RED = 0xF43F5E
AMBER = 0xF59E0B
BLUE = 0x3B82F6
#: The platform accent: every channel-wide mix post.
TEAL = 0x14B8A6

EMOJI_PREFIX = "owt_"

#: The bot's own emoji, with what a reader sees until one is uploaded (``assets/emoji/<name>.png``).
EMOJI: dict[str, str] = {
    # Full flex: a seat with no role, in any game that has it
    "flex": "🔄",
    # statuses
    "ok": "✅",
    "warn": "⚠️",
    "error": "⛔",
    "info": "ℹ️",
    "lock": "🔒",
    "clock": "⏳",
    "offline": "🔌",
    # a seat in a mix
    "pool": "🟢",
    "bench": "🪑",
    "starter": "⭐",
    "lobby_a": "🅰️",
    "lobby_b": "🅱️",
    # No letter emoji exists past B, so C..F fall back to regional indicators.
    "lobby_c": "🇨",
    "lobby_d": "🇩",
    "lobby_e": "🇪",
    "lobby_f": "🇫",
    # a mix
    "live": "🟢",
    "host": "👑",
    "cohost": "🎖️",
    "map": "🗺️",
    "players": "👥",
    "vs": "🆚",
    "trophy": "🏆",
    "points": "📈",
    # actions
    "join": "➕",
    "leave": "🚪",
    "edit": "✏️",
    "link": "🔗",
    "bell_off": "🔕",
    # a game's own icon, ``assets/emoji/game_<code>.png``
    **{f"game_{code}": "🎮" for code in DISCIPLINES},
}

#: A shortcode as it sits in card text: the emoji's name, then optionally the words shown until it is uploaded.
#: Discord caps an emoji name at 32 characters, ``owt_`` included.
SHORTCODE = re.compile(r":owt_([a-z0-9_]{1,28})(?:\|([^:|\n]+))?:")


def shortcode(name: str, until_uploaded: str = "") -> str:
    """``name`` as card text spells it, unchecked: for the names a game's module brings."""
    return f":{EMOJI_PREFIX}{name}{f'|{until_uploaded}' if until_uploaded else ''}:"


def emoji(name: str) -> str:
    """The shortcode for one of :data:`EMOJI`; a typo fails here, not as a blank in a channel."""
    if name not in EMOJI:
        raise KeyError(f"unknown Discord emoji {name!r}")
    return shortcode(name)
