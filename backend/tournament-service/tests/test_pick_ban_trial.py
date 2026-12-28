"""A match played in memory: the rule shapes tournaments really run on, recorded answers, and every dead end.

No database: the rows are transient and the engine is the live room's own.
"""

from __future__ import annotations

import asyncio
import json
from collections import Counter
from contextlib import asynccontextmanager
from random import Random
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from shared.core.enums import FirstBanRotation, MapVetoMode, PickBanKind
from shared.core.errors import BaseAPIException
from shared.domain import pick_ban_rules as pbr
from src.rpc import _helpers, pick_ban_admin
from src.services.encounter import pick_ban_trial
from src.services.encounter.pick_ban_config import ConfigSpec, SlotSpec, draft_config
from src.services.encounter.pick_ban_trial import plan_problems, play_trial
from tests._rpc_fakes import CapturingBroker, make_identity

MODES = ("control", "escort", "hybrid", "push", "flashpoint", "clash")
#: Five maps of each mode, then an Overwatch-sized hero pool.
MAPS = {number + 1: MODES[number // 5] for number in range(30)}
HEROES = {101 + number: cls for number, cls in enumerate(("Tank",) * 13 + ("Damage",) * 22 + ("Support",) * 18)}
GROUPS: dict[int, str | None] = {**MAPS, **HEROES}
ROSTER = {"tank": 1, "damage": 2, "support": 2}

MAP, HERO = PickBanKind.MAP, PickBanKind.HERO
POOL, SLOTS, PROGRESSIVE = MapVetoMode.POOL, MapVetoMode.SLOTS, MapVetoMode.PROGRESSIVE

NO_RETURN = {"NOT": {"type": "banned_by", "params": {"by": "any", "scope": "series"}}}
NEW_MODE = {"NOT": {"type": "group_picked_by", "params": {"by": "any", "scope": "series"}}}
OWN_ONCE = {"NOT": {"type": "banned_by", "params": {"by": "self", "scope": "series"}}}
FIRST_MAP = {"type": "map_index", "params": {"op": "==", "value": 1}}

#: Three candidates per map, no map twice.
TABLE = [[1, 6, 11], [2, 16, 21], [3, 7, 26], [8, 12, 17], [4, 13, 22]]


def phase(
    *steps: dict, when: dict | None = None, pool_filter: dict | None = None, generator: str | None = None
) -> dict:
    return {"when": when or {}, "pool_filter": pool_filter or {}, "generator": generator, "steps": list(steps)}


def step(action: str, actors: str, **fields: Any) -> dict:
    return {"action": action, "actors": actors, **({"lifetime": 1} if action == "ban" else {}), **fields}


def ruleset(*phases: dict, timer: int | None = 60) -> dict:
    """The phases with their ids filled in."""
    return {
        "version": 2,
        "timer_seconds": timer,
        "phases": [
            {
                "id": f"p{index}",
                **body,
                "steps": [{"id": f"p{index}s{number}", **row} for number, row in enumerate(body["steps"])],
            }
            for index, body in enumerate(phases)
        ],
    }


def config(
    kind: PickBanKind,
    mode: MapVetoMode,
    rules: dict,
    *,
    items: Any = (),
    table: Any = (),
    rotation: FirstBanRotation = FirstBanRotation.FIXED,
    **scope: Any,
):
    return draft_config(
        ConfigSpec(
            kind=kind,
            mode=mode,
            ruleset=rules,
            first_ban_rotation=rotation,
            item_ids=list(items),
            slots=[SlotSpec(candidates=list(cell)) for cell in table],
            **scope,
        ),
        known=GROUPS,
    )


def slots(best_of: int, *, table: Any = TABLE, pool_filter: dict | None = None, **fields: Any):
    return config(
        MAP,
        SLOTS,
        ruleset(phase(generator="slot_veto", pool_filter=pool_filter)),
        table=table[:best_of],
        **fields,
    )


def loser_picks(items: Any = MAPS, first: tuple[dict, ...] = (step("pick", "first"),), **fields: Any):
    return config(
        MAP,
        PROGRESSIVE,
        ruleset(phase(*first, when=FIRST_MAP), phase(step("pick", "loser_prev"), pool_filter=NEW_MODE)),
        items=items,
        **fields,
    )


def flat(items: Any = (1, 6, 11, 16, 21, 26, 2), **fields: Any):
    return config(MAP, POOL, ruleset(phase(generator="bracket")), items=items, **fields)


def hero_bans(**fields: Any):
    bans = [step("ban", actors, eligible=OWN_ONCE) for actors in ("first", "second")]
    return config(HERO, POOL, ruleset(phase(*bans)), items=HEROES, **{"rotation": FirstBanRotation.ALTERNATE, **fields})


ANTI_ONE_TRICK = config(
    HERO,
    POOL,
    {preset.id: preset for preset in pbr.presets_for("overwatch")}["hero_anti_one_trick"].ruleset.to_json(),
    items=HEROES,
)
CLOSED = {"mode": POOL, "rules": {"version": 2, "phases": []}}
CLOSED_HEROES = config(HERO, **CLOSED)


def at(best_of: int, **scope: Any) -> dict:
    return {"stage_id": 1, "round": 1, "third_place": False, "best_of": best_of, **scope}


def trial(*configs: Any, best_of: int = 3, **options: Any) -> dict:
    result = play_trial(
        configs,
        at(best_of),
        **{
            "winners": (),
            "seed": 7,
            "moves": None,
            "discipline": "overwatch",
            "groups": GROUPS,
            "roster": ROSTER,
            **options,
        },
    )
    json.dumps(result)
    return result


def problems(*configs: Any, best_of: int = 3, **options: Any) -> list[tuple[str, int | None, int | None]]:
    found = plan_problems(configs, [at(best_of)], discipline="overwatch", groups=GROUPS, **options)
    return [(problem["code"], problem["map"], problem["have"]) for problem in found]


def played(state: dict) -> list[int]:
    return [game["map_id"] for game in state["games"]]


def openers(state: dict) -> dict[int, int]:
    """``{round: who takes its first step}``."""
    first: dict[int, int] = {}
    for row in state["sequence"]:
        first.setdefault(row["round"], row["actors"][0])
    return first


def through(state: dict, last: int) -> dict:
    """What a room's log and board say about maps 1..``last``."""
    steps = {row["index"] for row in state["sequence"] if row["round"] is None or row["round"] <= last}
    return {
        "submissions": [row for row in state["submissions"] if row["step_index"] in steps],
        "pool": [
            {key: value for key, value in entry.items() if key != "id"}
            for entry in state["pool"]
            if entry["status"] != "available" and (entry["round"] is None or entry["round"] <= last)
        ],
    }


# ── the shapes tournaments run on, played out ────────────────────────────────


def test_slots_play_a_map_per_slot_and_the_winner_bans_first():
    state = trial(slots(3, rotation=FirstBanRotation.RESULT_WINNER_FIRST), winners=[2, 1])
    maps = state["map"]
    assert all(map_id in cell for map_id, cell in zip(played(maps), TABLE, strict=False))
    assert openers(maps) == {1: 1, 2: 2, 3: 1}
    assert maps["is_complete"] and maps["session"]["status"] == "completed"
    assert (state["dead_end"], maps["viewer_team_id"], maps["readiness"]) == (None, None, {"1": True, "2": True})
    assert maps["series"] == {
        "ended": True,
        "games": 3,
        "totals": {"1": 2.0, "2": 1.0},
        "wins": {"1": 2, "2": 1},
        "placements": {"1": 1, "2": 2},
    }
    assert [[line["score"] for line in game["results"]] for game in maps["games"]] == [[0, 1], [1, 0], [1, 0]]
    assert {game["state"] for game in maps["games"]} == {"confirmed"}


def test_there_is_no_clock_dispute_or_undo():
    state = trial(slots(3), moves=[])["map"]
    assert state["current_step"]["timer_seconds"] == 60
    assert (state["step_deadline"], state["session"]["started_at"]) == (None, None)
    assert state["dispute"] == {"available": False, "step_index": None, "attempts_used": 0, "max": 0}
    assert state["undo"]["item_ids"] == []


def test_slots_without_returns_never_offer_a_banned_map_again():
    table = [[1, 2, 6], [1, 2, 11, 16], [1, 2, 21, 26]]
    maps = trial(slots(3, table=table, pool_filter=NO_RETURN))["map"]
    gone: set[int] = set()
    for number in (1, 2, 3):
        entries = [entry for entry in maps["pool"] if entry["round"] == number]
        assert not gone & {entry["item_id"] for entry in entries}
        gone |= {entry["item_id"] for entry in entries if entry["status"] == "banned"}
    assert gone


def test_the_loser_picks_every_next_map_of_a_new_mode():
    maps = trial(loser_picks(), best_of=5, winners=[1, 1, 2, 2, 1])["map"]
    assert openers(maps) == {1: 1, 2: 2, 3: 2, 4: 1, 5: 1}
    assert len({MAPS[map_id] for map_id in played(maps)}) == 5


@pytest.mark.parametrize(
    ("best_of", "actions"),
    [
        (2, ["ban", "ban", "pick", "pick"]),
        (3, ["ban", "ban", "pick", "pick", "decider"]),
        (5, ["ban", "ban", "pick", "pick", "pick", "pick", "decider"]),
    ],
)
def test_a_flat_list_names_every_map_up_front(best_of: int, actions: list[str]):
    state = trial(flat(), hero_bans(), best_of=best_of, moves=[])
    assert [row["action"] for row in state["map"]["sequence"]] == actions
    assert state["hero"]["reason"] == "waiting_map"

    maps = trial(flat(), hero_bans(), best_of=best_of)["map"]
    assert len(set(played(maps))) == best_of
    assert {entry["round"] for entry in maps["pool"]} == {None}


def test_an_even_series_plays_every_map_and_an_odd_one_ends_when_it_is_won():
    assert len(trial(flat(), best_of=4, winners=[1, 1, 1, 1])["map"]["games"]) == 4
    swept = trial(slots(5), hero_bans(), best_of=5, winners=[1, 1, 1])
    assert [game["position"] for game in swept["map"]["games"]] == [1, 2, 3]
    assert max(openers(swept["hero"])) == 3
    assert swept["map"]["series"]["ended"] is True


def test_hero_bans_alternate_who_starts_and_no_team_repeats_its_own():
    heroes = trial(slots(5), hero_bans(), best_of=5)["hero"]
    assert openers(heroes) == {1: 1, 2: 2, 3: 1, 4: 2, 5: 1}
    for team in (1, 2):
        own = [row["items"][0]["item_id"] for row in heroes["submissions"] if row["encounter_team_id"] == team]
        assert len(own) == len(set(own)) == 5


def test_anti_one_trick_bans_name_the_opponents_and_carry_over():
    heroes = trial(slots(3), ANTI_ONE_TRICK)["hero"]
    rosters = {team: {player["player_id"]: player for player in players} for team, players in heroes["targets"].items()}
    assert [player["display"]["name"] for player in rosters["1"].values()] == [
        "Tank 1",
        "Damage 1",
        "Damage 2",
        "Support 1",
        "Support 2",
    ]
    assert {player["division"] for player in rosters["1"].values()} == {None}
    assert not rosters["1"].keys() & rosters["2"].keys()
    targeted = [row for row in heroes["submissions"] if len(row["items"]) == 5]
    assert len(targeted) == 4
    for row in targeted:
        opponents = rosters[str(3 - row["encounter_team_id"])]
        assert {item["target_player_id"] for item in row["items"]} == opponents.keys()
        for item in row["items"]:
            assert HEROES[item["item_id"]].lower() == opponents[item["target_player_id"]]["role"]["role"]
    carried = [entry for entry in heroes["pool"] if entry["round"] == 3 and entry["carried_from_round"] is not None]
    assert carried and {entry["carried_from_round"] for entry in carried} == {2}


def test_without_a_roster_shape_there_are_five_players_without_a_role():
    players = trial(slots(3), ANTI_ONE_TRICK, roster=None)["hero"]["targets"]["2"]
    assert [(player["display"]["name"], player["role"]) for player in players] == [
        (f"Player {number}", None) for number in range(1, 6)
    ]


def test_a_hero_only_room_bans_before_every_game():
    state = trial(hero_bans(), best_of=3, winners=[1, 2, 1])
    assert (state["map"]["session"], state["map"]["reason"]) == (None, "not_configured")
    assert played(state["map"]) == [None, None, None]
    assert sorted(openers(state["hero"])) == [1, 2, 3]


def test_a_map_only_room_and_a_closed_kind():
    state = trial(slots(3), CLOSED_HEROES)
    assert (state["hero"]["session"], state["hero"]["reason"]) == (None, "not_configured")
    closed = trial(config(MAP, **CLOSED), hero_bans())
    assert closed["map"]["reason"] == "not_configured"
    assert closed["map"]["series"]["games"] == len(closed["map"]["games"])
    assert closed["hero"]["is_complete"] is True


def test_a_map_on_named_heroes_goes_without_bans_and_the_next_ones_ban():
    bans = phase(step("ban", "first"), step("ban", "second"))
    heroes = config(HERO, POOL, ruleset(phase(when=FIRST_MAP) | {"playable": [101, 114]}, bans), items=HEROES)
    limited = [{"round": 1, "item_ids": [101, 114], "bans": False}]
    before = trial(loser_picks(), heroes, moves=[])["hero"]
    assert (before["session"], before["reason"], before["playable"]) == (None, "waiting_map", limited)

    state = trial(loser_picks(), heroes, winners=[1, 2, 1])
    assert (len(played(state["map"])), sorted(openers(state["hero"]))) == (3, [2, 3])
    assert state["hero"]["playable"] == limited


def test_a_lol_series_hands_out_sides_before_each_game():
    rules = pbr.presets_for("lol")[0]
    heroes = config(HERO, POOL, rules.ruleset.to_json(), items=HEROES, rotation=FirstBanRotation.RESULT_LOSER_FIRST)
    state = trial(heroes, best_of=3, winners=[1, 2, 1], discipline="lol", roster=None)
    assert openers(state["hero"]) == {1: 1, 2: 2, 3: 1}
    sides = state["hero"]["starting_sides"]
    assert [row["position"] for row in sides] == [1, 2, 3]
    assert all(set(row["sides"].values()) == {"blue", "red"} for row in sides)

    picked = trial(
        heroes,
        moves=[{"type": "act", "kind": "hero", "team": 1, "item_id": 1}],
        discipline="lol",
        roster=None,
    )
    assert picked["hero"]["starting_sides"] == [{"game_id": 1, "position": 1, "sides": {"1": "red", "2": "blue"}}]


def test_steps_named_by_side_are_bound_once_the_side_is_picked():
    heroes = config(
        HERO,
        POOL,
        ruleset(phase(step("side_pick", "first"), step("ban", "side:red"), step("ban", "side:blue"))),
        items=HEROES,
    )
    state = trial(
        heroes,
        moves=[{"type": "act", "kind": "hero", "team": 1, "item_id": 0}],
        discipline="lol",
        roster=None,
    )["hero"]
    assert [row["actors"] for row in state["sequence"]] == [[1], [2], [1]]
    assert state["viewer_team_id"] == 2


# ── repeatability ────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "configs",
    [
        (slots(5, rotation=FirstBanRotation.RESULT_WINNER_FIRST), hero_bans()),
        (loser_picks(), ANTI_ONE_TRICK),
        (flat(), hero_bans(rotation=FirstBanRotation.RESULT_LOSER_CHOICE)),
    ],
    ids=["slots", "loser_picks", "flat"],
)
def test_changing_a_winner_leaves_every_map_up_to_it_alone(configs):
    before = trial(*configs, best_of=5, winners=[1, 2, 1, 2, 1])
    after = trial(*configs, best_of=5, winners=[1, 2, 2, 1, 1])
    for kind in ("map", "hero"):
        assert through(before[kind], 3) == through(after[kind], 3)
    assert any(through(before[kind], 5) != through(after[kind], 5) for kind in ("map", "hero"))


def test_a_seed_is_one_match_and_another_seed_is_another():
    configs = (slots(3), hero_bans())
    assert trial(*configs, seed=1) == trial(*configs, seed=1)
    assert trial(*configs, seed=1) != trial(*configs, seed=2)


def record(*configs: Any, best_of: int = 3) -> list[dict]:
    """Play a match by hand, each answer the first thing the screen offers."""
    moves: list[dict] = []
    winner = 2
    for _ in range(400):
        state = trial(*configs, best_of=best_of, moves=moves)
        assert state["dead_end"] is None
        room = next((state[kind] for kind in ("map", "hero") if state[kind]["viewer_can_act"]), None)
        choosing = next(
            (kind for kind in ("map", "hero") if (state[kind]["session"] or {}).get("awaiting_choice")), None
        )
        if room is not None:
            kind, team, current = room["session"]["kind"], room["viewer_team_id"], room["current_step"]
            assert room["draft_issues"]
            if current["blind"]:
                taken: list[dict] = []
                for player, items in (room["eligible"]["by_target"] or {None: room["eligible"]["item_ids"]}).items():
                    wanted = current["count"] if player is None else 1
                    fresh = [item for item in items if item not in {row["item_id"] for row in taken}][:wanted]
                    taken += [{"item_id": item, "target_player_id": player and int(player)} for item in fresh]
                moves.append({"type": "submit", "kind": kind, "team": team, "items": taken, "lock": True})
            else:
                item = room["eligible"]["item_ids"][0]
                moves.append({"type": "act", "kind": kind, "team": team, "item_id": item})
        elif choosing is not None:
            moves.append({"type": "elect_opener", "kind": choosing, "first_team": 1})
        elif not state["map"]["series"]["ended"]:
            moves.append({"type": "result", "winner": winner})
            winner = 3 - winner
        else:
            return moves
    raise AssertionError("the match never ends")


@pytest.mark.parametrize(
    "configs",
    [
        (slots(3, rotation=FirstBanRotation.RESULT_LOSER_CHOICE), hero_bans()),
        (loser_picks(), ANTI_ONE_TRICK),
        (flat(),),
    ],
    ids=["slots", "loser_picks", "flat"],
)
def test_recorded_answers_replay_to_the_same_match(configs):
    moves = record(*configs)
    assert trial(*configs, moves=moves) == trial(*configs, moves=moves)
    assert trial(*configs, moves=moves)["map"]["series"]["games"] == 3
    for cut in range(len(moves)):
        assert trial(*configs, moves=moves[:cut])["dead_end"] is None


# ── answers by hand ──────────────────────────────────────────────────────────


def act(team: int, item_id: int, kind: str = "map") -> dict:
    return {"type": "act", "kind": kind, "team": team, "item_id": item_id}


def test_the_match_stops_at_each_answer_a_captain_owes():
    maps = slots(3)
    assert trial(maps, moves=[])["map"]["viewer_team_id"] == 1
    state = trial(maps, hero_bans(), moves=[act(1, 1)])
    assert (state["map"]["viewer_team_id"], state["map"]["acting_team_ids"]) == (2, [2])
    # The survivor is the map, and its hero bans open.
    state = trial(maps, hero_bans(), moves=[act(1, 1), act(2, 6)])
    assert played(state["map"]) == [11]
    assert state["map"]["games"][0]["state"] == "awaiting_result"
    assert (state["hero"]["viewer_team_id"], state["hero"]["viewer_can_act"]) == (1, True)
    state = trial(maps, moves=[act(1, 1), act(2, 6), {"type": "result", "winner": 2}])
    assert (state["map"]["current_round"], state["map"]["series"]["wins"]) == (2, {"1": 0, "2": 1})


def test_hero_bans_open_once_the_first_map_of_a_list_is_named():
    # As live: the list goes on, and the hero room is already there. The list is still the one to answer first.
    moves = [act(1, 1), act(2, 6), act(1, 11)]
    before = trial(flat(), hero_bans(), moves=moves[:2])
    assert (before["hero"]["session"], before["hero"]["reason"]) == (None, "waiting_map")
    state = trial(flat(), hero_bans(), moves=moves)
    assert (state["map"]["viewer_team_id"], state["map"]["is_complete"]) == (2, False)
    assert (state["hero"]["current_round"], state["hero"]["acting_team_ids"]) == (1, [1])
    # A hero ban may come before the list is over; the next map's wait for this one's result.
    state = trial(flat(), hero_bans(), moves=[*moves, act(1, 101, "hero"), act(2, 16), act(2, 102, "hero")])
    assert (state["hero"]["is_complete"], state["map"]["is_complete"]) == (True, True)
    assert sorted(openers(state["hero"])) == [1]


def test_a_blind_step_shows_each_team_its_own_draft_only():
    heroes = config(HERO, POOL, ruleset(phase(step("ban", "both", count=2, blind=True))), items=HEROES)

    def draft(team: int, *items: int, lock: bool) -> dict:
        rows = [{"item_id": item, "target_player_id": None} for item in items]
        return {"type": "submit", "kind": "hero", "team": team, "items": rows, "lock": lock}

    state = trial(heroes, moves=[draft(1, 101, lock=False)])["hero"]
    assert (state["viewer_team_id"], state["draft_issues"]) == (1, ["not_enough_items"])
    assert [row["state"] for row in state["submissions"]] == ["draft"]

    state = trial(heroes, moves=[draft(1, 101, 102, lock=True)])["hero"]
    assert (state["viewer_team_id"], state["submissions"]) == (2, [])
    assert state["step_progress"]["1"] == {"locked": True, "filled": 2}

    state = trial(heroes, moves=[draft(1, 101, 102, lock=True), draft(2, 101, 103, lock=True)])["hero"]
    assert Counter(entry["status"] for entry in state["pool"])["banned"] == 3


def test_the_loser_is_asked_who_opens_the_next_map():
    maps = slots(3, rotation=FirstBanRotation.RESULT_LOSER_CHOICE)
    moves = [act(1, 1), act(2, 6), {"type": "result", "winner": 1}]
    state = trial(maps, moves=moves)["map"]
    assert (state["session"]["awaiting_choice"], state["session"]["pending_chooser_team_id"]) == (True, 2)
    assert state["viewer_team_id"] == 2
    state = trial(maps, moves=[*moves, {"type": "elect_opener", "kind": "map", "first_team": 1}])["map"]
    assert (state["session"]["awaiting_choice"], openers(state)[2]) == (False, 1)
    # Played out, the loser opens.
    assert openers(trial(maps, winners=[1, 2, 1])["map"]) == {1: 1, 2: 2, 3: 1}


@pytest.mark.parametrize(
    ("moves", "detail"),
    [
        ([act(2, 1)], "It's Team 1's turn, not Team 2's"),
        ([act(1, 2)], "item_not_available"),
        ([act(1, 101, kind="hero")], "Pick-ban session is not initialized"),
        ([{"type": "submit", "kind": "map", "team": 1, "items": [], "lock": True}], "one item at a time"),
        ([{"type": "elect_opener", "kind": "map", "first_team": 1}], "No round is awaiting an opener choice"),
        ([{"type": "result", "winner": 1}], "its pick-ban is still going"),
        ([act(1, 1), act(2, 6), act(1, 11)], "Pick-ban sequence is already complete"),
        ([act(1, 1), act(2, 6), {"type": "result", "winner": 1}, {"type": "result", "winner": 1}], "already decided"),
    ],
)
def test_an_illegal_move_is_a_422(moves: list[dict], detail: str):
    with pytest.raises(BaseAPIException) as refused:
        trial(slots(1), hero_bans() if moves[0].get("kind") == "hero" else CLOSED_HEROES, best_of=1, moves=moves)
    assert refused.value.status_code == 422
    assert detail in str(refused.value.detail)


@pytest.mark.parametrize("kind", ["map", "hero"])
def test_a_captain_completes_an_open_step_item_by_item(kind: str):
    # The first ban is off the board at once, and is still theirs: neither a mistake nor the end of the turn.
    bans = [step("ban", actors, count=2) for actors in ("first", "second")]
    if kind == "map":
        rules, items = config(MAP, POOL, ruleset(phase(*bans, step("pick", "first"))), items=[1, 2, 3, 4, 5]), [1, 2, 3]
    else:
        rules, items = config(HERO, POOL, ruleset(phase(*bans)), items=HEROES), [101, 102, 103]
    first = trial(rules, best_of=1, moves=[act(1, items[0], kind)])
    assert first["dead_end"] is None
    assert (first[kind]["viewer_team_id"], first[kind]["draft_issues"]) == (1, ["not_enough_items"])
    assert items[0] not in first[kind]["eligible"]["item_ids"]
    second = trial(rules, best_of=1, moves=[act(1, items[0], kind), act(1, items[1], kind)])
    assert (second["dead_end"], second[kind]["viewer_team_id"]) == (None, 2)
    # A ban the other side has made stays out of reach.
    with pytest.raises(BaseAPIException):
        trial(rules, best_of=1, moves=[act(1, items[0], kind), act(1, items[1], kind), act(2, items[0], kind)])


def test_an_open_hero_step_nobody_can_answer_does_not_hold_the_match():
    heroes = config(HERO, POOL, ruleset(phase(step("ban", "first"), step("ban", "second"))), items=[101])
    state = trial(heroes, moves=[act(1, 101, kind="hero")])
    assert (state["dead_end"], state["hero"]["is_complete"], state["hero"]["viewer_team_id"]) == (None, True, None)


# ── problems ─────────────────────────────────────────────────────────────────


def test_rules_that_play_have_no_problems():
    for configs, best_of in (
        ((slots(5),), 5),
        ((slots(3, pool_filter=NO_RETURN),), 3),
        ((loser_picks(),), 5),
        ((flat(), hero_bans()), 5),
        ((hero_bans(),), 5),
        ((config(MAP, **CLOSED),), 3),
        ((config(MAP, **CLOSED), hero_bans()), 3),
    ):
        assert problems(*configs, best_of=best_of) == []


def test_a_round_nothing_reaches_is_not_configured():
    assert problems() == [("not_configured", None, None)]
    elsewhere = slots(3, stage_id=2)
    assert problems(elsewhere) == [("not_configured", None, None)]
    heroes_without_a_pool = config(HERO, POOL, ruleset(phase(step("ban", "first"))))
    assert problems(heroes_without_a_pool) == [("not_configured", None, None)]


def test_every_empty_map_of_the_table_is_named():
    assert problems(slots(3, table=[[1, 2], [3], []])) == [("maps_missing", 2, 1), ("maps_missing", 3, 0)]
    assert problems(slots(3), best_of=5) == [("maps_missing", 4, 0), ("maps_missing", 5, 0)]
    template = slots(3, table=[])
    assert problems(template) == [("maps_missing", number, 0) for number in (1, 2, 3)]
    # The match is played up to the empty map.
    state = trial(slots(3, table=[[1, 2], [3], []]), hero_bans())
    assert (state["dead_end"]["code"], state["dead_end"]["map"], state["dead_end"]["have"]) == ("maps_missing", 2, 1)
    assert len(state["map"]["games"]) == 1 and sorted(openers(state["hero"])) == [1]


def test_a_thin_hero_slot_keeps_the_room_shut_like_a_map_one():
    bans = ruleset(phase(step("ban", "first")))
    heroes = config(HERO, SLOTS, bans, table=[[101, 102], [103], [104, 105]])
    found = plan_problems([slots(3), heroes], [at(3)], discipline="overwatch", groups=GROUPS)
    assert [(row["code"], row["kind"], row["map"], row["have"]) for row in found] == [("maps_missing", "hero", 2, 1)]
    dead_end = trial(slots(3), heroes)["dead_end"]
    assert (dead_end["code"], dead_end["kind"], dead_end["map"], dead_end["have"]) == ("maps_missing", "hero", 2, 1)
    # A template opens no hero room, so nothing is missing.
    assert problems(slots(3), config(HERO, SLOTS, bans)) == []


def test_a_series_past_the_table_names_a_bounded_number_of_maps():
    assert len(problems(slots(3), best_of=1_000_000)) == pick_ban_trial.LISTED_MAPS - 3


def test_a_pool_shorter_than_the_series_is_short():
    assert problems(flat([1, 6])) == [("maps_short", 3, 2)]
    assert problems(flat([])) == [("maps_short", 1, 0)]
    # Six maps: two banned for good, three played, one left for map 4 and none for map 5.
    bans = [step("ban", actors, lifetime=None) for actors in ("first", "second")]
    by_map = loser_picks([1, 6, 11, 16, 21, 26], first=(*bans, step("pick", "first")))
    assert problems(by_map, best_of=5) == [("maps_short", 5, 6)]
    assert trial(flat([1, 6]), winners=[1, 2])["dead_end"]["map"] == 3
    assert trial(flat([1, 6]), winners=[1, 1])["dead_end"] is None


def test_fewer_modes_than_maps_when_no_mode_repeats():
    three_modes = [number for number, mode in MAPS.items() if mode in ("control", "push", "clash")]
    assert problems(loser_picks(three_modes), best_of=5) == [("modes_short", 4, 3)]
    assert problems(loser_picks(three_modes), best_of=3) == []
    # Only the modes the rules allow count.
    allowed = {"type": "item_group", "params": {"groups": ["control", "flashpoint", "push"]}}
    narrowed = config(
        MAP,
        PROGRESSIVE,
        ruleset(
            phase(step("pick", "first"), when=FIRST_MAP, pool_filter=allowed),
            phase(step("pick", "loser_prev"), pool_filter={"AND": [allowed, NEW_MODE]}),
        ),
        items=MAPS,
    )
    assert problems(narrowed, best_of=5) == [("modes_short", 4, 3)]
    dead_end = trial(narrowed, best_of=5, winners=[1, 2, 1, 2])["dead_end"]
    assert (dead_end["code"], dead_end["map"]) == ("modes_short", 4)


def test_the_worst_bans_are_found_even_when_a_random_match_survives():
    # Maps 2 and 3 leave a choice unless exactly 6 and 11 are banned on map 1: one play in three.
    table = [[1, 6, 11], [1, 16, 21], [6, 11, 26]]
    maps = slots(3, table=table, pool_filter=NO_RETURN)
    assert problems(maps) == [("maps_banned_out", 3, 1)]
    assert {trial(maps, seed=seed)["dead_end"] is None for seed in range(20)} == {True, False}
    # With returns the same table always plays.
    assert problems(slots(3, table=table)) == []


def test_the_bans_of_one_slot_can_set_up_a_later_one():
    # Ban 2 on map 1, then 3 and 4 on map 2: map 3 still plays, map 4 is left with 7 alone.
    maps = slots(4, table=[[1, 2], [1, 3, 4], [2, 5, 6], [3, 4, 7]], pool_filter=NO_RETURN)
    assert problems(maps, best_of=4) == [("maps_banned_out", 4, 1)]


def _brute_force(table: list[list[int]], needed: int) -> list[tuple[str, int, int]]:
    """The earliest dead end over every survivor of every slot, by a rule of its own: a map needs ``needed`` left."""
    worst: list[tuple[int, int]] = []

    def play(number: int, banned: frozenset[int]) -> None:
        if number > len(table):
            return
        left = [item for item in table[number - 1] if item not in banned]
        if len(left) < needed:
            worst.append((number, len(left)))
            return
        for survivor in left:
            play(number + 1, banned | {item for item in left if item != survivor})

    play(1, frozenset())
    if not worst:
        return []
    number, have = min(worst)
    return [("maps_banned_out" if have < 2 else "no_maps_left", number, have)]


#: The slot veto spelled out by hand for three candidates: two left are not enough.
BY_HAND = phase(step("ban", "first"), step("ban", "second"), step("decider", "system"), pool_filter=NO_RETURN)


@pytest.mark.parametrize(
    ("rules", "needed", "sizes"),
    [(phase(generator="slot_veto", pool_filter=NO_RETURN), 2, (2, 3, 3, 4)), (BY_HAND, 3, (3,))],
    ids=["generated", "by_hand"],
)
def test_no_dead_end_of_a_small_table_is_missed_or_invented(rules: dict, needed: int, sizes: tuple[int, ...]):
    rng = Random(11)
    found = Counter()
    for _ in range(250):
        pool = rng.sample(sorted(MAPS), rng.randint(5, 26))
        table = [rng.sample(pool, rng.choice(sizes)) for _ in range(rng.randint(2, 5))]
        expected = _brute_force(table, needed)
        assert problems(config(MAP, SLOTS, ruleset(rules), table=table), best_of=len(table)) == expected, table
        found[bool(expected)] += 1
    assert min(found[True], found[False]) > 20


def test_a_ban_that_outlives_its_slot_is_followed_too():
    bans = [step("ban", actors, lifetime=2) for actors in ("first", "second")]
    rows = config(MAP, SLOTS, ruleset(phase(*bans, step("pick", "first"))), table=[[1, 2, 3], [4, 5, 6], [1, 2, 7]])
    assert problems(rows) == []
    rows = config(MAP, SLOTS, ruleset(phase(*bans, step("pick", "first"))), table=[[1, 2, 3], [1, 2, 7], [4, 5, 6]])
    assert problems(rows) == [("maps_banned_out", 2, 1)]


def test_a_table_too_large_to_search_falls_back_to_targeted_plays(monkeypatch):
    monkeypatch.setattr(pick_ban_trial, "SEARCH_WORK", 5)
    table = [[1, 6, 11], [1, 16, 21], [6, 11, 26]]
    assert problems(slots(3, table=table, pool_filter=NO_RETURN)) == [("maps_banned_out", 3, 1)]


def test_past_the_plan_budget_only_what_shows_at_a_glance_is_reported(monkeypatch):
    monkeypatch.setattr(pick_ban_trial, "PLAN_WORK", 0)
    assert problems(slots(3, table=[[1, 2], [3], [4, 5]])) == [("maps_missing", 2, 1)]
    assert problems(flat([1, 6])) == [("maps_short", 3, 2)]
    # Two bans for good and three maps: a list of four is one short.
    bans = [step("ban", actors, lifetime=None) for actors in ("first", "second")]
    assert problems(loser_picks([1, 6, 11, 16], first=(*bans, step("pick", "first")))) == [("maps_short", 3, 4)]
    assert problems(slots(3, table=[[1, 6], [1, 6], [1, 6]], pool_filter=NO_RETURN)) == []


def test_many_rounds_with_a_long_first_veto_do_not_leave_the_last_one_unchecked():
    def veto_first(number: int, items: Any):
        rules = ruleset(
            phase(when=FIRST_MAP, generator="slot_veto"), phase(step("pick", "loser_prev"), pool_filter=NEW_MODE)
        )
        return config(MAP, PROGRESSIVE, rules, items=items, stage_id=1, round=number)

    # The last list has four modes for five maps.
    rows = [veto_first(number, MAPS) for number in range(1, 21)] + [veto_first(21, range(1, 21))]
    found = plan_problems(rows, [at(5, round=number) for number in range(1, 22)], discipline="overwatch", groups=GROUPS)
    assert [(problem["round"], problem["code"], problem["map"]) for problem in found] == [(21, "modes_short", 5)]


def test_bans_that_wipe_out_a_mode_leave_nothing_to_pick():
    # Three modes for three maps, but one of them is a single map somebody can ban for good.
    bans = [step("ban", actors, lifetime=None) for actors in ("first", "second")]
    maps = loser_picks([1, 2, 3, 6, 7, 8, 11], first=(*bans, step("pick", "first")))
    assert problems(maps) == [("no_maps_left", 3, 0)]


def test_hand_built_rules_that_name_too_few_maps():
    one_map = config(MAP, POOL, ruleset(phase(step("ban", "first"), step("pick", "second"))), items=range(1, 8))
    assert problems(one_map) == [("no_maps_left", 2, 5)]
    # No phase says what happens on map 2.
    first_only = config(MAP, PROGRESSIVE, ruleset(phase(step("pick", "first"), when=FIRST_MAP)), items=range(1, 8))
    assert problems(first_only) == [("no_maps_left", 2, 6)]


def test_rules_the_engine_refuses_are_a_problem_and_sit_out():
    broken = config(HERO, POOL, ruleset(phase(step("ban", "first", count=0))), items=HEROES)
    found = plan_problems([slots(3), broken], [at(3)], discipline="overwatch", groups=GROUPS)
    assert [(problem["code"], problem["kind"], problem["map"]) for problem in found] == [
        ("ruleset_invalid", "hero", None)
    ]
    state = trial(slots(3), broken)
    assert (state["hero"]["reason"], state["map"]["is_complete"], state["dead_end"]) == ("not_configured", True, None)
    # A row without a pool may have no phase, and no other excuse.
    outdated = config(MAP, POOL, {"version": 1, "phases": []})
    assert problems(outdated) == [("ruleset_invalid", None, None)]
    assert trial(outdated)["map"]["reason"] == "not_configured"
    assert problems(config(MAP, POOL, {"version": 2, "phases": []}, items=MAPS)) == [("ruleset_invalid", None, None)]
    # Not even the shape of a ruleset.
    assert problems(config(MAP, POOL, {"phases": "none"}, items=MAPS)) == [("ruleset_invalid", None, None)]
    unknown_mode = config(
        MAP,
        POOL,
        ruleset(phase(generator="bracket", pool_filter={"type": "item_group", "params": {"groups": ["payload"]}})),
        items=MAPS,
    )
    assert problems(unknown_mode, vocabulary={MAP: MODES}) == [("ruleset_invalid", None, None)]


def test_each_round_answers_for_the_row_that_governs_it():
    rows = [
        slots(3),
        slots(5, stage_id=1, round=2),
        config(MAP, **CLOSED, stage_id=1, round=3),
        slots(1, table=[[1]], stage_id=1, round=3, third_place=True),
    ]
    rounds = [
        at(3),
        at(5),
        at(5, round=2),
        at(5, round=3),
        at(1, round=3, third_place=True),
    ]
    found = plan_problems(rows, rounds, discipline="overwatch", groups=GROUPS)
    assert [(row["code"], row["round"], row["third_place"], row["map"]) for row in found] == [
        ("maps_missing", 1, False, 4),
        ("maps_missing", 1, False, 5),
        ("maps_missing", 3, True, 1),
    ]


# ── the RPC ──────────────────────────────────────────────────────────────────

SUBJECT = "rpc.tournament.admin_pick_ban_rules_preview"


def _preview(body: dict, *, permission: str = "update") -> dict:
    broker = CapturingBroker()
    pick_ban_admin.register(broker, SimpleNamespace(exception=lambda *a, **k: None))
    identity = make_identity(
        workspaces=[
            {
                "workspace_id": 1,
                "rbac_roles": [],
                "rbac_permissions": [{"resource": "match", "action": permission}],
            }
        ]
    )

    async def groups(_session, kind, item_ids, _discipline):
        catalog = MAPS if kind == MAP else HEROES
        return {item_id: catalog[item_id] for item_id in item_ids if item_id in catalog}

    @asynccontextmanager
    async def session():
        # Any query, write, lock or commit on it is an error.
        yield AsyncMock(spec=["close", "rollback"])

    config_service = pick_ban_admin.pick_ban_config
    with (
        patch.object(_helpers.db, "async_session_maker", session),
        patch.object(pick_ban_admin.auth, "get_tournament_workspace_id", AsyncMock(return_value=1)),
        patch.object(config_service, "tournament_discipline", AsyncMock(return_value="overwatch")),
        patch.object(config_service, "group_vocabulary", AsyncMock(return_value=[*MODES, "tank", "damage", "support"])),
        patch.object(config_service, "roster_slot_counts", AsyncMock(return_value=ROSTER)),
        patch.object(pick_ban_admin.pick_ban_session, "load_item_groups", groups),
    ):
        return asyncio.run(broker.handlers[SUBJECT]({"identity": identity, "id": 7, "payload": body}, None))


def _heavy_rules() -> dict:
    """The most one map may ask of the engine."""
    return {
        "kind": "hero",
        "mode": "pool",
        "ruleset": ruleset(phase(*[step("ban", "both", count=20, blind=True)] * 59)),
        "item_ids": list(HEROES),
    }


_HEAVY_POOL = {"kind": "map", "mode": "pool", "ruleset": ruleset(phase(generator="bracket")), "item_ids": [1] * 2000}


def _body(**overrides: Any) -> dict:
    return {
        "configs": [
            {
                "kind": "map",
                "mode": "slots",
                "ruleset": ruleset(phase(generator="slot_veto")),
                "slots": [{"candidates": cell} for cell in TABLE[:3]],
            },
            # 999 is no map: a mode item restricts logs, and the room does not offer it.
            {
                "kind": "map",
                "mode": "pool",
                "ruleset": ruleset(phase(generator="bracket")),
                "item_ids": [1, 2, 999],
                "stage_id": 2,
            },
        ],
        "rounds": [at(3), at(3, stage_id=2)],
        "trial": {"round": at(3), "winners": [], "seed": 3, "moves": [act(1, 1)]},
        **overrides,
    }


def test_the_preview_answers_problems_and_the_match():
    envelope = _preview(_body())
    assert envelope["ok"], envelope
    assert envelope["data"]["problems"] == [
        {
            "code": "maps_short",
            "kind": "map",
            "stage_id": 2,
            "round": 1,
            "third_place": False,
            "map": 3,
            "have": 2,
        }
    ]
    assert envelope["data"]["trial"]["map"]["viewer_team_id"] == 2
    assert _preview(_body(trial=None))["data"]["trial"] is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"rounds": [at(0)]},
        {"rounds": [at(3)] * 201},
        {"configs": [_heavy_rules()] * 100},
        {"configs": [_HEAVY_POOL] * 21},
        {"configs": [_HEAVY_POOL | {"item_ids": []}] * 501},
        {"trial": {"round": at(1_000_000), "seed": 1, "moves": None}, "configs": [_heavy_rules()]},
        {"trial": {"round": at(3), "seed": 1, "moves": [act(1, 1)] * 401}},
        {"trial": {"round": at(3), "seed": 1, "moves": [act(2, 1)]}},
        {"trial": {"round": at(3), "seed": 1, "moves": [act(3, 1)]}},
    ],
    ids=["best_of", "rounds", "load", "items", "configs", "trial", "moves", "wrong_team", "no_such_team"],
)
def test_the_preview_refuses_what_it_cannot_play(overrides: dict):
    envelope = _preview(_body(**overrides))
    assert (envelope["ok"], envelope["error"]["code"]) == (False, "unprocessable")


def test_the_heaviest_rules_a_save_takes_can_be_previewed_at_any_real_length():
    envelope = _preview(
        _body(configs=[_heavy_rules()], rounds=[at(11)], trial={"round": at(11), "seed": 1, "moves": None})
    )
    assert envelope["ok"], envelope
    assert (envelope["data"]["problems"], envelope["data"]["trial"]["dead_end"]) == ([], None)
    assert len(envelope["data"]["trial"]["hero"]["sequence"]) == 11 * 59


def test_a_hero_is_no_map_whatever_the_other_pools_name():
    rows = [
        {"kind": "map", "mode": "pool", "ruleset": ruleset(phase(generator="bracket")), "item_ids": [1, 6, 101]},
        {"kind": "hero", "mode": "pool", "ruleset": ruleset(phase(step("ban", "first"))), "item_ids": [101, 102, 1]},
    ]
    data = _preview(_body(configs=rows, rounds=[at(3)], trial={"round": at(3), "seed": 1, "moves": []}))["data"]
    assert [(row["code"], row["map"], row["have"]) for row in data["problems"]] == [("maps_short", 3, 2)]
    assert {entry["item_id"] for entry in data["trial"]["map"]["pool"]} == {1, 6}


def test_a_save_and_a_preview_share_the_limits_of_a_draft():
    for model, rest in (
        (pick_ban_admin.PickBanRulesSave, {"revision": "x"}),
        (pick_ban_admin.PickBanRulesPreviewInput, {"rounds": []}),
    ):
        assert len(model.model_validate({"configs": [_heavy_rules()] * 80, **rest}).configs) == 80
        for configs in ([_heavy_rules()] * 200, [_HEAVY_POOL] * 21, [_HEAVY_POOL | {"item_ids": []}] * 501):
            with pytest.raises(ValidationError):
                model.model_validate({"configs": configs, **rest})


def test_the_preview_needs_the_permission_to_save():
    envelope = _preview(_body(), permission="read")
    assert (envelope["ok"], envelope["error"]["code"]) == (False, "forbidden")
