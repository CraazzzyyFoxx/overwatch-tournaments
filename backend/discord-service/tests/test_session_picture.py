"""The image describes the API's observed day, not the sum of its hero rows."""

import io
from pathlib import Path

import pytest
from PIL import Image

from shared.schemas.rank_collection import PlayDaysResponse
from src.render.session import day_picture, number
from src.render.session_image import render_png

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
    png = render_png(picture, {})
    with Image.open(io.BytesIO(png)) as image:
        heights = {
            "2026-11-20": 1123,
            "2026-12-04": 1154,
            "2026-12-06": 742,
            "2026-12-19": 1223,
            "2026-12-20": 939,
            "latest": 904,
            "rank-only": 567,
        }
        assert (image.format, image.size) == ("PNG", (1200, heights[fixture.stem.split(".")[-1]]))
        image.verify()
