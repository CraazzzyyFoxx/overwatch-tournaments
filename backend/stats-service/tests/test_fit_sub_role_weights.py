import fit_sub_role_weights as fit
import pandas as pd

HITSCAN, PROJECTILE = "damage_hitscan", "damage_projectile"


def _roster(
    tournament_id: int, sub_roles: list[str], start: str = "2022-01-01", end: str = "2022-01-02"
) -> pd.DataFrame:
    people = range(1, len(sub_roles) + 1)
    return pd.DataFrame(
        {
            "tournament_id": tournament_id,
            "wm": people,
            "person": people,
            "d": pd.Timestamp(start),
            "d_end": pd.Timestamp(end),
            "role": "damage",
            "subrole": sub_roles,
        }
    )


def _hero(roster: pd.DataFrame) -> pd.DataFrame:
    """40 minutes per player and tournament, on the hero of their sub-role."""
    hero = roster.subrole.map({HITSCAN: "ashe", PROJECTILE: "genji"})
    return roster[["tournament_id", "wm"]].assign(hero=hero, cls="damage", sec=2400.0)


def test_a_defaulted_tournament_is_not_a_label():
    roster = pd.concat(
        [
            _roster(1, [HITSCAN] * 17 + [PROJECTILE] * 3),
            _roster(2, [HITSCAN] * 14 + [PROJECTILE] * 6),
            _roster(3, [HITSCAN] * 5),
        ]
    )
    assert set(fit.trusted_labels(roster).tournament_id) == {2, 3}


def test_the_walk_forward_never_reads_the_future():
    even = [HITSCAN, PROJECTILE] * 20
    roster = pd.concat(
        [
            _roster(1, even, "2022-01-01", "2022-01-02"),
            _roster(2, even, "2022-02-01", "2022-02-02"),
            _roster(3, even, "2022-03-01", "2022-03-02"),
            # Still being played when tournament 5 starts: nobody knows its result yet.
            _roster(4, even, "2022-05-20", "2022-07-10"),
            _roster(5, even, "2022-06-15", "2022-06-16"),
            _roster(6, even, "2022-08-01", "2022-08-02"),
        ],
        ignore_index=True,
    )
    hero = _hero(roster)
    before = fit.walk_forward(roster, hero, "damage")

    late = roster.tournament_id >= 4
    tampered_roster = roster.assign(
        subrole=roster.subrole.where(~late, roster.subrole.map({HITSCAN: PROJECTILE, PROJECTILE: HITSCAN}))
    )
    tampered_hero = hero.assign(
        hero=hero.hero.where(~late, hero.hero.map({"ashe": "genji", "genji": "ashe"})),
        sec=hero.sec.where(~late, 90000.0),
    )
    after = fit.walk_forward(tampered_roster, tampered_hero, "damage")

    first = before.tournament_id.min()
    assert first == 5
    known = before[before.tournament_id == first].set_index("person").p
    assert len(known) == 40 and known.notna().all()
    pd.testing.assert_series_equal(known, after[after.tournament_id == first].set_index("person").p)


def test_the_walk_forward_gives_a_rare_hero_no_weight():
    even = [HITSCAN, PROJECTILE] * 20
    roster = pd.concat(
        [_roster(n, even, f"2022-0{n}-01", f"2022-0{n}-02") for n in (1, 2, 3, 6)],
        ignore_index=True,
    )
    hero = _hero(roster)
    # Two players of opposite sub-roles, each alone on a hero with two hours behind it.
    hero.loc[hero.wm == 1, "hero"] = "rare-hitscan"
    hero.loc[hero.wm == 2, "hero"] = "rare-projectile"
    p = fit.walk_forward(roster, hero, "damage").set_index("person").p
    assert p[1] == p[2]
    assert p[3] < 0.25 and p[4] > 0.75


def test_the_checks_refuse_a_model_no_better_than_guessing():
    result = pd.DataFrame({"y": [1, 1, 1, 0], "p": [0.9, 0.9, 0.9, 0.9]})
    assert fit.checks(result) == {"beats_constant": False, "named_right": False}
