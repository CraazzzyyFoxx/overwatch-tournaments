"""The image describes the API's observed day, not the sum of its hero rows."""

import io
import struct
import zlib
from dataclasses import replace
from pathlib import Path

import pytest
from PIL import Image

from shared.schemas.rank_collection import PlayDaysResponse
from src.render.image_style import _decode, _luminance, _palette
from src.render.session import day_picture, number
from src.render.session_image import render_jpeg

FIXTURES = Path(__file__).parent / "fixtures" / "play_days"
SITE = "https://owt.craazzzyyfoxx.me"


def answer(key):
    return PlayDaysResponse.model_validate_json((FIXTURES / f"play-days.{key}.json").read_bytes())


def test_score_and_highlights_follow_the_day_and_the_matching_queue():
    day = answer("2026-11-20")
    ru = day_picture(day, "ru", SITE)
    en = day_picture(day, "en", SITE)
    assert (ru.wins, ru.losses, ru.result) == ("7", "6", "54% побед · 1 ничья")
    assert "Genji: смертей на 29% меньше" == ru.good[2].title
    assert "5,1 за 10 минут, обычно 7,3" == ru.good[2].detail
    assert en.good[2].detail == "5.1 per 10 minutes, usually 7.3"
    assert "Emerald 2" in ru.good[0].detail
    assert f"{SITE}/divisions/emerald-2.png" in ru.image_urls
    assert (ru.good[2].image in ru.image_urls) and len(ru.heroes) == 6
    assert ru.filename != en.filename
    assert (number(6365.64, "ru"), number(6365.64, "en")) == ("6 366", "6,366")


def test_no_judgement_of_small_or_spread_days():
    day = answer("2026-12-06")
    assert day_picture(day, "ru", SITE).quiet == "Ровный день: ничего не выбилось из обычного."
    day.selected.games = 2
    assert "Too few" in day_picture(day, "en", SITE).quiet
    day.selected.spread = True
    day.selected.games = 11
    assert not day_picture(day, "ru", SITE).quiet
    spread = day_picture(answer("2026-12-19"), "ru", SITE)
    assert "за несколько дней" in spread.period and "15 декабря" in spread.period
    assert "6v6" in spread.hidden and "Blizzard" in spread.hidden
    assert spread.good[0].title == "Личный рекорд"
    record = day_picture(answer("2026-12-04"), "ru", SITE).good[0]
    assert record.title == "Рекорды сезона" and "убийств за игру: 56" in record.detail


def test_rank_only_preserves_the_move_without_claiming_any_game_or_score():
    day = answer("rank-only")
    pic = day_picture(day, "ru", SITE)
    assert not pic.wins and not pic.losses and not pic.matches and not pic.quiet and not pic.heroes
    assert "Игр не видно" in pic.alt and "0–0" not in pic.alt
    assert pic.hidden == "Blizzard показывает в профиле только рейтинг 6v6."
    assert pic.bad[0].image in pic.image_urls and "Emerald 5" in pic.bad[0].detail
    day.selected.ruleset = None
    assert "no competitive games" in day_picture(day, "en", SITE).alt


def test_a_season_boundary_does_not_count_as_another_queue():
    day = answer("2026-11-20")
    ranked = day.selected.queues[0]
    day.selected.queues.append(ranked.model_copy(update={"season": 24, "won": 2, "lost": 0, "games": 2, "tied": 0}))
    ranked.won -= 2
    ranked.games -= 2
    assert day_picture(day, "en", SITE).queues == ("Competitive: 5–1", "Quick play: 2–5")


def test_a_missing_day_never_has_a_picture():
    day = answer("latest")
    day.selected = None
    assert day_picture(day, "ru", SITE) is None


@pytest.mark.parametrize("fixture", sorted(FIXTURES.glob("*.json")), ids=lambda path: path.stem)
def test_every_observed_day_renders_at_discord_scale(fixture):
    picture = day_picture(PlayDaysResponse.model_validate_json(fixture.read_bytes()), "ru", SITE)
    jpeg = render_jpeg(picture, {})
    with Image.open(io.BytesIO(jpeg)) as image:
        heights = {
            "2026-11-20": 1066,
            "2026-12-04": 1110,
            "2026-12-06": 650,
            "2026-12-19": 1040,
            "2026-12-20": 790,
            "latest": 862,
            "rank-only": 437,
        }
        assert (image.format, image.size) == ("JPEG", (1200, heights[fixture.stem.split(".")[-1]]))
        image.verify()


def test_the_plate_takes_the_hue_of_the_most_played_heros_portrait():
    picture = day_picture(answer("2026-12-20"), "ru", SITE)
    portrait = io.BytesIO()
    Image.new("RGBA", (64, 64), (20, 60, 220, 255)).save(portrait, "PNG")

    def plate(first: bytes):
        # The second hero's portrait is the blue one: it counts only when the first has none to show.
        images = {picture.heroes[0].image: first, picture.heroes[1].image: portrait.getvalue()}
        with Image.open(io.BytesIO(render_jpeg(picture, images))) as image:
            return image.getpixel((5, 5))

    red = io.BytesIO()
    Image.new("RGBA", (64, 64), (220, 30, 20, 255)).save(red, "PNG")
    r, _, b = plate(red.getvalue())
    assert r > b
    r, _, b = plate(b"not an image")
    assert b > r


def test_a_hero_of_two_queues_gets_one_strip_and_keeps_the_lead():
    picture = day_picture(answer("2026-12-20"), "ru", SITE)
    first, second = picture.heroes[:2]
    red, blue = io.BytesIO(), io.BytesIO()
    Image.new("RGBA", (64, 64), (220, 30, 20, 255)).save(red, "PNG")
    Image.new("RGBA", (64, 64), (20, 60, 220, 255)).save(blue, "PNG")
    images = {first.image: red.getvalue(), second.image: blue.getvalue()}
    with Image.open(io.BytesIO(render_jpeg(replace(picture, heroes=(first, second, first)), images))) as image:
        # Two strips: the first hero's on the left, the second's up to the right edge.
        left, right = image.getpixel((800, 200)), image.getpixel((1150, 200))
    assert left[0] > left[2] and right[2] > right[0]


def test_text_reads_on_a_plate_of_any_hue():
    for hue in range(360):
        colors = _palette(hue)
        for text in (colors.title, colors.body, colors.soft):
            assert (_luminance(text) + 0.05) / (_luminance(colors.plate) + 0.05) >= 4.5, hue


def test_the_picture_grows_with_the_heroes():
    picture = day_picture(answer("2026-12-20"), "en", SITE)

    def height(count: int) -> int:
        heroes = tuple(replace(picture.heroes[0], name=f"Hero {i}") for i in range(count))
        with Image.open(io.BytesIO(render_jpeg(replace(picture, heroes=heroes), {}))) as image:
            return image.height

    assert height(1) == height(3) < height(4) < height(12)


def _png(width: int, height: int) -> bytes:
    """A PNG whose header claims ``width`` by ``height``: refusing it takes no more than the header."""
    header = b"IHDR" + struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    body = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + header + struct.pack(">I", zlib.crc32(header))
    data = b"IDAT" + zlib.compress(b"\0")
    return body + struct.pack(">I", len(data) - 4) + data + struct.pack(">I", zlib.crc32(data))


def _webp(width: int, height: int) -> bytes:
    """The same for a WebP: an extended header alone."""
    sizes = (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    return b"RIFF" + struct.pack("<I", 22) + b"WEBPVP8X" + struct.pack("<I", 10) + b"\0" * 4 + sizes


@pytest.mark.parametrize("source", [_png(6000, 6000), _png(30000, 30000), _webp(3500, 3500), _webp(16000, 16000)])
def test_a_portrait_too_large_to_open_is_left_out(source, monkeypatch):
    """The bot has 256 MiB: one careless upload must cost its portrait, not the process."""
    picture = day_picture(answer("2026-12-20"), "ru", SITE)
    monkeypatch.setattr(Image.Image, "load", lambda _: pytest.fail("decoded"))
    monkeypatch.setattr("PIL.WebPImagePlugin.WebPImageFile._open", lambda _: pytest.fail("opened"))
    assert _decode({"u": source}, "u", 76, 76) is None
    monkeypatch.undo()
    assert render_jpeg(picture, dict.fromkeys(picture.image_urls, source)) == render_jpeg(picture, {})


@pytest.mark.parametrize("format", ["PNG", "WEBP", "JPEG"])
@pytest.mark.parametrize("size", [(1500, 1000), (90, 200), (40, 30)])
def test_a_portrait_is_kept_no_larger_than_it_is_drawn(size, format):
    source = Image.new("RGB", size, (200, 40, 30))
    source.paste((30, 60, 210), (0, size[1] // 2, *size))
    data = io.BytesIO()
    source.save(data, format)

    art = _decode({"u": data.getvalue()}, "u", 76, 76)

    # Covers the square it is for, and is never blown up.
    assert art.mode == "RGBA" and min(art.size) == min(76, *size)
    assert abs(art.width / art.height - size[0] / size[1]) < 0.03
    # The whole picture, upright, whichever way it was scaled.
    top, bottom = art.getpixel((art.width // 2, 1)), art.getpixel((art.width // 2, art.height - 2))
    assert top[0] > 180 > 80 > top[2] and bottom[2] > 180 > 80 > bottom[0]
