"""A rank counts in the current season only, and only once its placement matches are finished.

``fixtures/rivalstracker_profiles.json`` holds recorded RivalsTracker profiles without names and UIDs.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from shared.disciplines.marvel_rivals.season import SEASON_CACHE_KEY, current_season, select_entry
from shared.tests.test_marvel_rivals_quota import _Http, _Redis

PROFILES = json.loads((Path(__file__).parent / "fixtures" / "rivalstracker_profiles.json").read_text())
STATS = "GET /heroes/stats"


def _picked(profile: str, season: int) -> tuple[int, int] | None:
    entry = select_entry(PROFILES[profile]["player"]["info"]["rank_game_season"], season)
    return None if entry is None else (entry.rank_game_id, entry.level)


@pytest.mark.parametrize(
    ("profile", "season", "expected"),
    [
        ("open", 23, (23, 18)),
        # Two platforms with a finished placement: the console rank was updated last.
        ("several_platforms", 23, (23, 21)),
        # Six games into placement the game already files an estimate, and Silver III before the first game.
        ("placing", 23, None),
        ("placeholders", 23, None),
        # Last season's rank is not a current rank.
        ("open", 24, None),
        # The player is already ranked in a season RivalsTracker has not switched to.
        ("open", 22, (23, 18)),
    ],
)
def test_only_a_finished_placement_of_the_current_season_is_a_rank(profile, season, expected):
    assert _picked(profile, season) == expected


def test_last_seasons_rank_stands_until_rivalstracker_switches():
    seasons = PROFILES["open"]["player"]["info"]["rank_game_season"]
    unplaced = {**json.loads(seasons["2001023"]), "rank_game_id": 24, "update_time": 1799500000}
    started = {**seasons, "1001024": json.dumps(unplaced)}
    assert select_entry(started, 23).rank_game_id == 23
    assert select_entry(started, 24) is None


def test_the_season_number_is_cached():
    redis = _Redis()
    http = _Http({STATS: (200, {"season": 23, "heroes": []}, None)})
    assert [asyncio.run(current_season(http, redis=redis, limit=10)) for _ in range(2)] == [23, 23]
    assert http.calls == [STATS]
    assert redis.expiry[SEASON_CACHE_KEY] == 21_600


@pytest.mark.parametrize(
    ("status", "body"), [(503, {}), (429, {}), (200, {}), (200, []), (200, {"season": None}), (200, {"season": "last"})]
)
def test_an_unknown_season_is_none_and_is_asked_again(status, body):
    redis = _Redis()
    http = _Http({STATS: (status, body, None)})
    assert asyncio.run(current_season(http, redis=redis, limit=10)) is None
    assert SEASON_CACHE_KEY not in redis.values
