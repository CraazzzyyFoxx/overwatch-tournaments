"""How a typed query is read: one rule for the site search, the player pickers and the lists.

A query is compared in several *readings*, the literal one first, and both sides are reduced to one *shape*, so
«Тхао» finds "Txao". The SQL half, which applies the same shape to the stored names, is ``shared.services.search``.
"""

from __future__ import annotations

import re
import typing

__all__ = (
    "MAX_QUERY_LENGTH",
    "NICK_DROPPED",
    "SHAPE_FROM",
    "SHAPE_TO",
    "NickReading",
    "nick_parts",
    "nick_readings",
    "query_variants",
    "shape",
    "word_parts",
    "words",
)

#: A longer query is cut, and so are its words: each one costs every compared row a condition.
MAX_QUERY_LENGTH: typing.Final = 100
_MAX_WORDS: typing.Final = 10

#: Cyrillic letters drawn like Latin ones, and ``ё``, which is mostly typed as ``е``.
SHAPE_FROM: typing.Final = "ёавекмнорстух"
SHAPE_TO: typing.Final = "eabekmhopctyx"
#: What a nickname may be typed without.
NICK_DROPPED: typing.Final = " _.-"

_LATIN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`"
_CYRILLIC_KEYS = "йцукенгшщзхъфывапролджэячсмитьбюё"

_SHAPE = str.maketrans(SHAPE_FROM, SHAPE_TO)
_DROP = str.maketrans("", "", NICK_DROPPED)
_TO_LATIN_LAYOUT = str.maketrans(_CYRILLIC_KEYS, _LATIN_KEYS)
_TO_CYRILLIC_LAYOUT = str.maketrans(_LATIN_KEYS, _CYRILLIC_KEYS)
_BY_EAR = str.maketrans(
    dict(zip("абвгдеёзийклмнопрстуфхцыэ", "abvgdeeziyklmnoprstufhcye", strict=True))
    | {"ж": "zh", "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ь": "", "ю": "yu", "я": "ya"}
)


class NickReading(typing.NamedTuple):
    """A nickname to look for: its key, the start of its ``#tag`` when one was typed, and which variant it is of."""

    key: str
    tag: str | None
    variant: int


def shape(text: str) -> str:
    """``text`` as it is compared: lower case, look-alike letters of the two alphabets made one."""
    return text.lower().translate(_SHAPE)


def query_variants(query: str) -> list[str]:
    """The query as typed, in the other keyboard layout and, for Cyrillic, in Latin by ear; in shape, no repeats."""
    # Postgres takes no NUL in a text.
    typed = query.replace("\0", "").strip()[:MAX_QUERY_LENGTH].lower()
    variants = [typed]
    if re.search("[а-яё]", typed):
        variants += [typed.translate(_TO_LATIN_LAYOUT), typed.translate(_BY_EAR)]
    elif re.search("[a-z]", typed):
        variants.append(typed.translate(_TO_CYRILLIC_LAYOUT))
    return [variant for variant in dict.fromkeys(map(shape, variants)) if variant]


def nick_readings(query: str) -> list[NickReading]:
    """The nicknames the query may mean. ``Nick#2442`` and the address form ``Nick-2442`` name the tag as well."""
    readings: dict[tuple[str, str | None], int] = {}
    for variant, text in enumerate(query_variants(query)):
        name, hash_sign, tag = text.lstrip("#№").replace("№", "#").partition("#")
        typed: list[tuple[str, str | None]] = [(name, tag.translate(_DROP) if hash_sign else None)]
        if not hash_sign and (address := re.fullmatch(r"(.+)-(\d+)", name)):
            typed.append((address[1], address[2]))
        for nick, nick_tag in typed:
            if key := nick.translate(_DROP):
                readings.setdefault((key, nick_tag), variant)
    return [NickReading(key, tag, variant) for (key, tag), variant in readings.items()]


def words(phrase: str) -> list[str]:
    """The words of a query variant; every one of them has to be found."""
    return list(dict.fromkeys(word for word in re.split(r"[\s#№]+", phrase) if word))[:_MAX_WORDS]


def nick_parts(handle: str, key: str) -> list[str]:
    """``handle`` cut into pieces, every second of which is what ``key`` found; one piece when it found nothing."""
    return _cut(handle, [f"[{re.escape(NICK_DROPPED)}]*".join(map(re.escape, key))])


def word_parts(name: str, phrase: str) -> list[str]:
    """:func:`nick_parts` for the words of ``phrase``. A number is found by its start."""
    return _cut(name, [rf"(?<!\d){word}" if word.isdecimal() else re.escape(word) for word in words(phrase)])


def _cut(text: str, patterns: list[str]) -> list[str]:
    shaped = shape(text)
    if len(shaped) != len(text):
        # A letter whose lower case is longer shifts every position after it: rather no highlight than a wrong one.
        return [text]
    found = [match.span() for pattern in patterns if (match := re.search(pattern, shaped))]
    pieces, end = [], 0
    for start, stop in sorted(found, key=lambda span: (span[0], -span[1])):
        if start >= end:
            pieces += [text[end:start], text[start:stop]]
            end = stop
    return [*pieces, text[end:]]
