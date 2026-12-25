"""How a typed query is read: layouts, alphabets, BattleTags and the highlighted part."""

from __future__ import annotations

import pytest

from shared.domain.search_text import (
    MAX_QUERY_LENGTH,
    NickReading,
    nick_parts,
    nick_readings,
    query_variants,
    shape,
    word_parts,
    words,
)


@pytest.mark.parametrize(
    ("query", "name"),
    [
        ("ыфскув", "Sacred"),  # Latin typed on the Russian layout
        ("vfrc", "Макс"),  # Cyrillic typed on the English one
        ("никон", "Nikon"),  # by ear
        ("тхао", "Txao"),  # look-alike letters
        ("ЁЖИК", "ежик"),
    ],
)
def test_some_reading_of_the_query_is_the_name(query: str, name: str) -> None:
    assert shape(name) in query_variants(query)


def test_the_query_as_typed_is_read_first_and_once() -> None:
    assert query_variants("  Макс ")[0] == shape("макс")
    assert query_variants("2442") == ["2442"]
    assert query_variants("   ") == []


def test_a_hostile_query_stays_cheap_and_bindable() -> None:
    assert all(len(variant) <= MAX_QUERY_LENGTH for variant in query_variants("a " * 5000))
    assert words("a " * 50) == ["a"]
    assert len(words(" ".join("abcdefghijklmnopqrstuvwxyz"))) == 10
    assert query_variants("a\0b") == query_variants("ab")


@pytest.mark.parametrize("query", ["Sacred_Sine#2442", "sacred sine # 2442", "SacredSine№2442", "#SacredSine#2442"])
def test_a_battletag_names_the_nick_and_its_tag(query: str) -> None:
    assert nick_readings(query)[0] == NickReading("sacredsine", "2442", 0)


def test_the_address_form_of_a_battletag_is_read_both_ways() -> None:
    readings = nick_readings("Baobab-67")
    assert NickReading("baobab67", None, 0) in readings
    assert NickReading("baobab", "67", 0) in readings


def test_punctuation_alone_names_nobody() -> None:
    assert nick_readings("%") == [NickReading("%", None, 0)]  # a letter like any other, never a wildcard
    assert nick_readings(" _-. ") == []


def test_every_second_piece_of_a_nick_is_what_was_found_as_it_is_written_there() -> None:
    assert nick_parts("Sacred_Sine#2442", "sacreds") == ["", "Sacred_S", "ine#2442"]
    assert nick_parts("Хлороформ", "xлop") == ["", "Хлор", "оформ"]
    assert nick_parts("litnik", "nik") == ["lit", "nik", ""]
    assert nick_parts("litnik", "sacred") == ["litnik"]
    # The lower case of this letter is two characters: no highlight rather than a shifted one.
    assert nick_parts("İstanbul", "bul") == ["İstanbul"]


def test_words_are_found_one_by_one_and_a_number_from_its_first_digit() -> None:
    assert word_parts("Funny Cup #14", "14 funny") == ["", "Funny", " Cup #", "14", ""]
    assert word_parts("Cup 214 #14", "14") == ["Cup 214 #", "14", ""]
    assert word_parts("Турнир Тхао #5. Анти-вантрик", shape("тхао 5")) == [
        "Турнир ",
        "Тхао",
        " #",
        "5",
        ". Анти-вантрик",
    ]
    # One word inside another is one piece.
    assert word_parts("Funny", "fun funny") == ["", "Funny", ""]
    assert word_parts("GNCAUTUMN2026", "gandon") == ["GNCAUTUMN2026"]
