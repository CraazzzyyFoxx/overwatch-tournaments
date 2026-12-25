"""A map only the named heroes are played on: which maps of a series those are, and what its round opens with."""

from types import SimpleNamespace

from shared.domain import pick_ban_rules as pbr

POOL = [1, 2, 3, 4]
FIRST_MAP = {"type": "map_index", "params": {"op": "==", "value": 1}}
FROM_BO3 = {"type": "best_of", "params": {"op": ">=", "value": 3}}


def ban(step_id: str, *, actors: str = "first", lifetime: int = 1) -> dict:
    return {"id": step_id, "action": "ban", "actors": actors, "lifetime": lifetime}


def rules(*phases: dict) -> pbr.Ruleset:
    return pbr.parse_ruleset({"version": 2, "phases": [{"id": f"p{index}", **one} for index, one in enumerate(phases)]})


def opened(ruleset: pbr.Ruleset, number: int, **history) -> pbr.OpenedRound:
    return pbr.open_round(
        ruleset,
        kind="hero",
        mode="pool",
        round=number,
        best_of=3,
        items=POOL,
        groups={},
        participants=(1, 2),
        opener=1,
        **history,
    )


def test_the_limited_maps_follow_the_series_length():
    ruleset = rules(
        {"when": {"AND": [FIRST_MAP, FROM_BO3]}, "playable": [3, 9]},
        {"when": FIRST_MAP, "steps": [ban("a")]},
        {"steps": [ban("b")], "playable": [1, 2]},
    )
    assert pbr.limited_maps(ruleset, best_of=1) == []
    assert pbr.limited_maps(ruleset, best_of=2) == [pbr.LimitedMap(round=2, item_ids=[1, 2], bans=True)]
    assert pbr.limited_maps(ruleset, best_of=3) == [
        pbr.LimitedMap(round=1, item_ids=[3, 9], bans=False),
        pbr.LimitedMap(round=2, item_ids=[1, 2], bans=True),
        pbr.LimitedMap(round=3, item_ids=[1, 2], bans=True),
    ]


def test_a_map_nobody_bans_on_offers_its_heroes_whoever_the_pool_lets_be_banned():
    first = opened(rules({"playable": [3, 9]}), 1)
    assert (first.candidates, first.steps) == ([3, 9], [])


def test_a_ban_on_a_limited_map_takes_only_its_heroes():
    first = opened(rules({"steps": [ban("a")], "playable": [3, 9]}), 1)
    assert (first.candidates, len(first.steps)) == ([3], 1)


def test_bans_on_a_map_whose_heroes_the_pool_leaves_out_still_have_someone_to_take():
    first = opened(rules({"steps": [ban("a")], "playable": [8, 9]}), 1)
    assert (first.candidates, len(first.steps)) == ([8, 9], 1)


def test_an_earlier_ban_still_in_force_leaves_a_limited_map():
    ruleset = rules({"when": FIRST_MAP, "steps": [ban("a", lifetime=2)]}, {"playable": [3, 4]})
    steps = opened(ruleset, 1).steps
    submission = SimpleNamespace(
        step_index=0,
        encounter_team_id=1,
        team_member_id=None,
        attempt=1,
        items_json=[{"item_id": 3}],
        state=pbr.REVEALED,
    )
    second = opened(ruleset, 2, steps=steps, submissions=[submission])
    assert (second.candidates, [carried.item_id for carried in second.carried]) == ([4], [3])
    # The captains pick the second map before its round opens, and already read which heroes it leaves them.
    maps = pbr.limited_maps(ruleset, best_of=3, steps=steps, submissions=[submission])
    assert [(limited.round, limited.item_ids) for limited in maps] == [(2, [4]), (3, [3, 4])]


def test_a_ban_made_on_a_limited_map_leaves_its_heroes():
    ruleset = rules({"when": FIRST_MAP, "steps": [ban("a")], "playable": [3, 4]})
    submission = SimpleNamespace(
        step_index=0,
        encounter_team_id=1,
        team_member_id=None,
        attempt=1,
        items_json=[{"item_id": 3}],
        state=pbr.REVEALED,
    )
    (first,) = pbr.limited_maps(ruleset, best_of=3, steps=opened(ruleset, 1).steps, submissions=[submission])
    assert first.item_ids == [4]
