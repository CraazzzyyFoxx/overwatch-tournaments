"""What the Marvel Rivals module declares (decisions 3, 4, 9)."""

from __future__ import annotations

from shared.disciplines import DISCIPLINES, rated_role_codes

SPEC = DISCIPLINES["marvel_rivals"]
ROLES = ("vanguard", "duelist", "strategist")


def test_marvel_rivals_declares_its_base_vocabulary() -> None:
    assert (SPEC.code, SPEC.name, SPEC.short_name, SPEC.icon) == (
        "marvel_rivals",
        "Marvel Rivals",
        "MR",
        "assets/marvel_rivals/icon.png",
    )
    assert SPEC.kinds == {"character": "Hero", "map": "Map", "mode": "Mode"}
    assert SPEC.character_classes == ROLES
    assert (SPEC.sides, SPEC.character_uniqueness, SPEC.flex) == ((), "team", True)
    assert SPEC.identity_provider == "marvel_rivals"
    assert SPEC.balancer_role_settings == {}


def test_one_rated_single_dimension_of_three_roles_with_their_icons() -> None:
    role = SPEC.rated_dimension
    assert (role.code, role.name, role.selection_mode) == ("player_role", "Role", "single")
    assert rated_role_codes("marvel_rivals") == ROLES
    assert [r.name for r in role.roles] == ["Vanguard", "Duelist", "Strategist"]
    assert [dict(r.attrs) for r in role.roles] == [{"icon": f"/disciplines/marvel_rivals/roles/{c}.png"} for c in ROLES]


def test_role_queue_2_2_2_is_the_default_and_open_6v6_drops_roles() -> None:
    queue, open_ = SPEC.team_format_presets
    assert SPEC.preset() is queue
    assert (queue.code, queue.starter_min, queue.starter_max) == ("role_queue_6v6", 6, 6)
    assert [(d.dimension, d.mode) for d in queue.dimensions] == [("player_role", "enforced")]
    assert [(r.role, r.hard_min, r.hard_max) for r in queue.rules] == [(c, 2, 2) for c in ROLES]
    assert (open_.code, open_.starter_min, open_.starter_max, open_.rules) == ("open_6v6", 6, 6, ())
    assert [(d.dimension, d.mode) for d in open_.dimensions] == [("player_role", "off")]
