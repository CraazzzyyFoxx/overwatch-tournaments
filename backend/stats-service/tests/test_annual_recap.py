import asyncio

import pytest

from src.domain.recap import build_recap
from src.domain.recap_awards import RULES
from src.services.recap_export import build_export


def season(*rows):
    return build_recap(2026, "2026-12-13", {1: "A", 2: "B"}, rows)


def match(eid, *, workspace=1, score=(2, 0), mix=None, first=(1, 0), other=2):
    sides = [[score[0], [first[0]], [[1, "Fox"], [3, "Owl"]]], [score[1], [first[1]], [[other, "Bee"]]]]
    return ["game", workspace, eid, None if mix else 100 + workspace, mix, "2026-03-01", "Ilios", sides, None]


def log(mid, tank, support, *, workspace=1, pid=1, value=100):
    return [
        "log",
        workspace,
        pid,
        f"Player {pid}",
        workspace + 100,
        mid,
        "2026-03-01",
        "Ilios",
        {"hero_time_played": tank + support, "damage_blocked": value},
        [["Sigma", "tank", tank, None], ["Ana", "support", support, None]],
        None,
        None,
    ]


def find(data, pid, scope="all"):
    group = next(group for group in data["scopes"] if group["id"] == scope)
    return next(player for player in group["players"] if player["id"] == str(pid))


@pytest.mark.parametrize(
    ("count", "expected"),
    [
        (1, "Мифическая"),
        (2, "Легендарная"),
        (5, "Легендарная"),
        (6, "Эпическая"),
        (15, "Эпическая"),
        (16, "Редкая"),
        (35, "Редкая"),
        (36, "Обычная"),
    ],
)
def test_rarity_inclusive(count, expected):
    rows = [["placement", 1, i, str(i), 1, 1 if i <= count else 6] for i in range(1, 101)]
    # Only the first player has the much rarer role title, leaving gold available for an award.
    data = season(*rows, log(1, 4000, 0, pid=1))
    awards = find(data, 1)["awards"]
    if count == 1:
        assert all(a["rarity"] == expected for a in awards) and awards
    else:
        assert next(a for a in awards if a["name"] == "Золотая медаль")["rarity"] == expected


def test_no_rounding_into_role_and_recalculate_across_communities():
    data = season(log(1, 600, 400), log(2, 601, 399, workspace=2))
    assert find(data, 1, "1")["role"] == "flex"
    assert find(data, 1, "2")["role"] == "tank"
    player = find(data, 1)
    assert player["role"] == "tank"
    assert player["stats"]["maps"] == 2
    assert player["heroes"][0] == {"name": "Sigma", "seconds": 1201}
    assert find(data, 1, "1")["stats"]["maps"] == 1


def test_rounds_do_not_leak_into_series_or_treat_draw_as_win():
    data = season(match(2, mix=8), match(1, score=(1, 1)), match(3, mix=9, workspace=2))
    player = find(data, 1)
    assert player["role"] == "none" and player["heroes"] == []
    stats = player["stats"]
    assert (stats["series"], stats["wins"], stats["draws"], stats["mixes"], stats["mix_wins"]) == (1, 0, 1, 2, 2)
    assert player["partner"] == {"id": "3", "name": "Owl", "count": 3, "wins": 2}
    assert find(data, 1, "2")["partner"]["count"] == 1
    assert find(data, 2, "2")["stats"]["tournaments"] == 0
    assert find(data, 2, "2")["title"]["name"]
    assert find(data, 2, "2")["facts"]


def test_logless_entrant_and_distinct_awards_per_story():
    rows = [["placement", 1, 99, "Solo", 10, None]]
    rows += [match(i, first=(0, 1)) for i in range(1, 13)]
    rows += [log(i, 600, 0, value=30000) for i in range(1, 21)]
    data = season(*rows)
    assert find(data, 99)["stats"]["tournaments"] == 1
    assert find(data, 99)["title"]["detail"]
    player = find(data, 1)
    assert player["stats"]["heroes"] == 1
    assert 1 <= len(player["awards"]) <= 5
    names = {rule.name: rule.group for rule in RULES}
    titles = {rule.title: rule.group for rule in RULES if rule.title}
    groups = [titles[player["title"]["name"]], *(names[a["name"]] for a in player["awards"])]
    assert len(set(groups)) == len(groups)
    assert all(a["recipients"] <= 4 for a in player["awards"])


def test_improvement_requires_disjoint_samples_and_real_increase():
    rows = [log(i, 600, 0, value=1000 if i < 20 else 2000) for i in range(40)]
    facts = find(season(*reversed(rows)), 1)["facts"]
    assert any(fact["value"] == "+100%" for fact in facts)
    assert not any(fact["value"] == "+100%" for fact in find(season(*rows[:39]), 1)["facts"])


def test_improvement_is_not_claimed_across_a_role_switch():
    # The season role stays tank, but the late window is mostly support time: the rate rise is the switch.
    rows = [log(i, 600, 0, value=1000) for i in range(20)]
    rows += [log(i, 200, 400, value=2000) for i in range(20, 40)]
    player = find(season(*rows), 1)
    assert player["role"] == "tank"
    assert not any(fact["name"].endswith("прогресс") for fact in player["facts"])


def test_tied_peers_are_not_declared_exceptional():
    rows = [log(i, 600, 0, pid=pid) for pid in range(1, 13) for i in range(20)]
    tied = find(season(*rows), 1)
    assert not any(f["value"].startswith("Топ") for f in tied["facts"])
    rows[:20] = [log(i, 600, 0, value=1000) for i in range(20)]
    data = season(*rows, log(999, 600, 0, pid=1, workspace=2))
    assert any(f["value"].startswith("Топ") for f in find(data, 1, "1")["facts"])
    assert not any(f["value"].startswith("Топ") for f in find(data, 1, "2")["facts"])


def test_rarity_counts_qualified_players_not_display_slots():
    # Both qualify for gold. One takes it as a title; the other has a rarer title.
    rows = [["placement", 1, i, f"Player {i}", 1, 1 if i <= 2 else 6] for i in range(1, 40)]
    data = season(*rows, log(1, 4000, 0, pid=2), ["placement", 2, 40, "Guest", 2, 7])
    assert find(data, 1)["title"]["name"] == "Чемпион"
    award = next(a for a in find(data, 2)["awards"] if a["name"] == "Золотая медаль")
    assert award["recipients"] == 2 and award["rarity"] == "Легендарная"
    regional = next(a for a in find(data, 2, "1")["awards"] if a["name"] == "Золотая медаль")
    assert regional["recipients"] == 2 and regional["rarity"] == "Эпическая"


def test_undisclosed_workspace_is_never_folded_into_global():
    with pytest.raises(ValueError, match="public workspace"):
        season(match(1, workspace=3))


def test_award_and_title_do_not_repeat_as_highlights():
    p = find(season(["placement", 1, 1, "Winner", 1, 1], match(1, first=(0, 1))), 1)
    assert p["title"]["name"] == "Чемпион"
    assert not any(f["name"] == "На вершине" for f in p["facts"])


def test_streak_uses_play_time_not_creation_order_on_the_same_day():
    rows = [match(i, score=(0, 1) if i == 2 else (1, 0)) for i in [3, 1, 2]]
    for hour, row in enumerate(rows, start=10):
        row[5] = f"2026-03-01T{hour}:00:00"
    assert find(season(*reversed(rows)), 1)["title"]["name"] == "Быстрый старт"


def test_truncated_export_is_not_an_empty_year():
    async def records():
        yield ["year", 2026, "2026-12-13"]
        yield ["workspace", 1, "A"]

    with pytest.raises(ValueError, match="incomplete"):
        asyncio.run(build_export(records()))


def map_log(mid, pid, arena="Ilios", result=1, value=100, seconds=600):
    row = log(mid, seconds, 0, pid=pid, value=value)
    row[7] = arena
    row[-1] = result
    return row


def test_rival_needs_three_meetings_and_counts_wins():
    rows = [match(i, score=(2, 0) if i < 3 else (0, 2)) for i in range(1, 4)]
    assert find(season(*rows[:2]), 1)["rival"] is None
    assert find(season(*rows), 1)["rival"] == {"name": "Bee", "count": 3, "wins": 2}


def test_best_arena_uses_confirmed_results_and_hides_a_shared_best():
    rows = [map_log(i, 1, "Busan") for i in range(3)]
    rows += [map_log(10 + i, 1, "Ilios", result) for i, result in enumerate([1, 1, 0])]
    rows.append(map_log(20, 1, "Ilios", None))
    rows.append(map_log(21, 1, "Oasis", -1))
    assert find(season(*rows), 1)["bestArena"] == {"name": "Busan", "wins": 3, "played": 3}
    tied = [map_log(i, 1, arena) for i, arena in enumerate(["Busan"] * 3 + ["Ilios"] * 3)]
    assert find(season(*tied), 1)["bestArena"] is None
    assert find(season(*rows[3:]), 1)["bestArena"] == {"name": "Ilios", "wins": 2, "played": 3}


def test_best_match_links_the_stats_match_and_needs_a_peer_group():
    rows = [map_log(1000 * pid + i, pid) for pid in range(1, 13) for i in range(20)]
    rows.append(map_log(999, 1, "Busan", value=900))
    player = find(season(*rows), 1)
    assert player["bestMatch"]["id"] == "999"
    assert player["bestMatch"]["arena"] == "Busan"
    assert player["bestMatch"]["metric"] == "Заблокированный урон"
    assert player["comparison"] == {
        "metric": "Заблокированный урон",
        "role": "танки",
        "player": 138.1,
        "average": 100,
        "peers": 11,
    }
    assert find(season(*rows[:5], rows[-1]), 1)["bestMatch"] is None
    assert find(season(*rows), 2)["comparison"] is None


def test_community_counts_records_and_ties():
    rows = [match(1), match(2, mix=8), match(3, mix=8, workspace=2)]
    rows += [map_log(pid * 10, pid, value=500 if pid >= 4 else 100) for pid in range(1, 6)]
    rows.append(["final", 1, 77, 101, "Cup", "2026-03-01", [["Foxes", 3], ["Bees", 1]], 1, 1])
    rows.append(["final", 1, 78, 102, "Draw Cup", "2026-04-01", [["Foxes", 2], ["Bees", 2]], 1, 1])
    scope = next(s for s in season(*rows)["scopes"] if s["id"] == "all")["community"]
    assert (scope["tournaments"], scope["mixes"], scope["maps"]) == (1, 1, 5)
    assert scope["final"] == {"id": "77", "name": "Cup", "score": "3:1", "home": "Foxes", "away": "Bees"}
    assert {"name": "Заблокированный урон за карту", "player": "Player 4, Player 5", "value": "500"} in scope["records"]
    assert scope["arena"] == {"name": "Ilios", "count": 5}
    assert scope["hero"]["name"] == "Sigma"
    # Workspace 2's mix round counts for "all"; a series and a mix round are counted apart.
    assert (scope["series"], scope["rounds"], scope["seconds"]) == (1, 2, 3000)
    assert scope["topHeroes"][0] == {"name": "Sigma", "seconds": 3000}
    assert scope["topArenas"] == [{"name": "Ilios", "count": 5}]
    assert scope["combat"]["damage_blocked"] == 3 * 100 + 2 * 500


def test_community_hides_unshared_firsts():
    rows = [map_log(1, 1, "Busan"), map_log(2, 2, "Ilios")]
    community = season(*rows)["scopes"][0]["community"]
    assert community["arena"] is None and community["records"] == [] and community["final"] is None


def test_community_prefers_a_longer_deciding_series_over_a_later_sweep():
    data = season(
        match(1),
        ["final", 1, 21, 101, "Winter", "2026-02-01", [["A", 3], ["B", 2]], 1, 1],
        ["final", 1, 22, 102, "Spring", "2026-04-01", [["A", 1], ["C", 2]], 1, 1],
        ["final", 1, 23, 103, "Summer", "2026-06-01", [["B", 3], ["C", 0]], 1, 1],
    )
    assert data["scopes"][0]["community"]["final"]["name"] == "Winter"


def test_unconfirmed_decider_does_not_promote_an_earlier_playoff():
    data = season(
        match(1),
        ["final", 1, 11, 101, "Cup", "2026-02-01", [["A", 3], ["B", 2]], 1, 2],
        ["final", 1, 12, 101, "Cup", "", [], 2, 1],
    )
    assert data["scopes"][0]["community"]["final"] is None
