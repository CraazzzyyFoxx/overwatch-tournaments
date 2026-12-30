"""Fit the played sub-role weights against the sub-roles organizers set, and gate them on past tournaments.

Usage::

    cd backend/stats-service && uv run python fit_sub_role_weights.py --hero hero.csv --roster roster.csv [--write]

Offline: reads two CSV exports of read-only queries. They hold players' data and are never committed; extra columns are
ignored.

``hero.csv``: ``tournament_id, wm, hero, cls, sec``, a row per player, map and hero. ``stats.match_line`` with
``entity_id`` set, joined to ``stats.match`` and ``encounter.encounter`` (``tournament_id``) and ``catalog.entity``
(``hero`` is its slug, ``cls`` its ``attrs->>'class'``); ``wm`` is the workspace member, ``sec`` the value at the slot
of stat ``hero_time_played``.

``roster.csv``: ``tournament_id, wm, person, d, d_end, role, subrole``, a row per ``tournament.player`` with the codes
of its rated role and sub-role; ``person`` is ``workspace_member.player_id``, ``d``/``d_end`` the tournament's start and
end.

Per role a ridge-regularised logistic regression on the hero shares of the role's time tells the two sub-roles apart.
The walk-forward check fits it before each past tournament on the tournaments that had ended by then and classifies the
players from the play known by then; ``--write`` rewrites ``shared/disciplines/overwatch/sub_role_weights.py`` only when
every check passes.
"""

from __future__ import annotations

import argparse
import pathlib
from datetime import UTC, datetime

import numpy as np
import pandas as pd
from fit_impact_weights import ridge_logistic

from shared.disciplines.spec import SubRoleModel
from src.domain.sub_role import CONFIDENCE, MIN_SECONDS

PAIRS = {"damage": ("hitscan", "projectile"), "support": ("main_heal", "light_heal")}
RIDGE = 0.15
#: A tournament that put one sub-role on nearly everyone filled in a default, not an opinion.
DEFAULTED_MIN_LABELS = 20
DEFAULTED_SHARE = 0.80
#: A roster trains when its player spent this long on the role in that tournament.
MIN_ROSTER_SECONDS = 600.0
MIN_TRAIN_ROSTERS = 100
#: Below ten hours in the training rosters a hero's weight is noise.
MIN_HERO_SECONDS = 36_000.0
TEST_SINCE = pd.Timestamp("2022-06-01")
PLAY_WINDOW = pd.Timedelta(days=365)
MIN_NAMED_ACCURACY = 0.85
WEIGHTS_FILE = (
    pathlib.Path(__file__).resolve().parents[1] / "shared" / "disciplines" / "overwatch" / "sub_role_weights.py"
)


def trusted_labels(roster: pd.DataFrame) -> pd.DataFrame:
    """The roster rows whose sub-role is an organizer's opinion: one of the role's pair, in a tournament that did not
    give (nearly) everyone on the role the same one."""
    codes = [f"{role}_{slug}" for role, pair in PAIRS.items() for slug in pair]
    labels = roster[roster.subrole.isin(codes) & (roster.role == roster.subrole.str.split("_").str[0])]
    count = labels.groupby(["tournament_id", "role"]).subrole.transform("size")
    same = labels.groupby(["tournament_id", "role", "subrole"]).subrole.transform("size")
    top = (same / count).groupby([labels.tournament_id, labels.role]).transform("max")
    return labels[(count < DEFAULTED_MIN_LABELS) | (top < DEFAULTED_SHARE)]


def _role_labels(roster: pd.DataFrame, role: str) -> pd.DataFrame:
    """The role's trusted labels, ``y`` = 1 for the pair's second sub-role."""
    labels = trusted_labels(roster)
    labels = labels[labels.role == role]
    return labels.assign(y=(labels.subrole == f"{role}_{PAIRS[role][1]}").astype(int))


def _roster_seconds(hero: pd.DataFrame, role: str) -> pd.DataFrame:
    """Seconds per ``(tournament_id, wm)`` and hero of the role."""
    play = hero[hero.cls == role]
    return play.groupby(["tournament_id", "wm", "hero"]).sec.sum().unstack(fill_value=0.0)


def _shares(seconds: pd.DataFrame, heroes: pd.Index) -> np.ndarray:
    """Hero shares of the role's whole time: a hero outside ``heroes`` keeps its share and adds nothing."""
    total = seconds.sum(axis=1).replace(0.0, np.nan)
    return seconds.reindex(columns=heroes, fill_value=0.0).div(total, axis=0).fillna(0.0).to_numpy()


def _fit(seconds: pd.DataFrame, heroes: pd.Index, y: pd.Series) -> tuple[float, np.ndarray]:
    """``(intercept, weights)``; positive is the pair's second sub-role."""
    x = np.column_stack([np.ones(len(seconds)), _shares(seconds, heroes)])
    w = ridge_logistic(x, y.to_numpy(float), np.zeros(x.shape[1]), RIDGE)
    return float(w[0]), w[1:]


def _training(labels: pd.DataFrame, seconds: pd.DataFrame) -> tuple[pd.DataFrame, pd.Series]:
    """The labelled rosters with enough play on the role: their seconds and labels, row for row."""
    y = labels.set_index(["tournament_id", "wm"]).y
    seen = seconds.loc[seconds.index.intersection(y.index)]
    seen = seen[seen.sum(axis=1) >= MIN_ROSTER_SECONDS]
    return seen, y.loc[seen.index]


def walk_forward(roster: pd.DataFrame, hero: pd.DataFrame, role: str) -> pd.DataFrame:
    """``tournament_id, person, y, p`` per labelled seat; ``p`` is NaN with less than ``MIN_SECONDS`` of play.

    Each tournament is read with what was known before it: weights from labels, and play from maps, of tournaments that
    had ended when it started.
    """
    dates = roster.groupby("tournament_id").agg(start=("d", "min"), end=("d_end", "max"))
    labels = _role_labels(roster, role).merge(dates, left_on="tournament_id", right_index=True)
    seconds = _roster_seconds(hero, role)
    play = (
        hero[hero.cls == role]
        .merge(roster[["wm", "person"]].drop_duplicates("wm"), on="wm")
        .merge(dates, left_on="tournament_id", right_index=True)
    )
    out = []
    for _, test in labels[labels.start >= TEST_SINCE].groupby("tournament_id"):
        cut = test.start.iloc[0]
        train, y = _training(labels[labels.end < cut], seconds)
        if len(train) < MIN_TRAIN_ROSTERS:
            continue
        heroes = train.columns[train.sum() > 0]
        intercept, weights = _fit(train, heroes, y)
        past = play[(play.end < cut) & (play.start >= cut - PLAY_WINDOW) & play.person.isin(test.person)]
        mine = past.groupby(["person", "hero"]).sec.sum().unstack(fill_value=0.0)
        mine = mine[mine.sum(axis=1) >= MIN_SECONDS]
        p = pd.Series(1.0 / (1.0 + np.exp(-(intercept + _shares(mine, heroes) @ weights))), index=mine.index)
        out.append(test[["tournament_id", "person", "y"]].assign(p=test.person.map(p)))
    return pd.concat(out, ignore_index=True)


def final_model(roster: pd.DataFrame, hero: pd.DataFrame, role: str) -> tuple[SubRoleModel, int]:
    """The weights to ship, from every trusted label, and the number of rosters behind them."""
    train, y = _training(_role_labels(roster, role), _roster_seconds(hero, role))
    heroes = train.columns[train.sum() >= MIN_HERO_SECONDS]
    intercept, weights = _fit(train, heroes, y)
    table = {slug: round(float(weight), 3) for slug, weight in zip(heroes, weights, strict=True)}
    return SubRoleModel(*PAIRS[role], round(intercept, 3), table), len(train)


def _scores(result: pd.DataFrame) -> tuple[float, float, float, float]:
    """Over the seats with enough play: always guessing the commoner class, accuracy, share named, accuracy when named."""
    known = result[result.p.notna()]
    right = (known.p > 0.5) == (known.y == 1)
    named = np.maximum(known.p, 1.0 - known.p) >= CONFIDENCE
    ones = known.y.mean()
    return float(max(ones, 1.0 - ones)), float(right.mean()), float(named.mean()), float(right[named].mean())


def checks(result: pd.DataFrame) -> dict[str, bool]:
    constant, accuracy, _named, named_accuracy = _scores(result)
    return {"beats_constant": accuracy > constant, "named_right": named_accuracy >= MIN_NAMED_ACCURACY}


def render(models: dict[str, SubRoleModel], report: str) -> str:
    lines = [
        '"""Fitted sub-role weights — generated by ``backend/stats-service/fit_sub_role_weights.py``; do not edit by hand.',
        "",
        f"Fitted {datetime.now(UTC):%Y-%m-%d}. Walk-forward over past tournaments:",
        report,
        '"""',
        "",
        "from typing import Final",
        "",
        "from shared.disciplines.spec import SubRoleModel",
        "",
        "SUB_ROLE_MODELS: Final[dict[str, SubRoleModel]] = {",
    ]
    for role, model in models.items():
        lines += [f'    "{role}": SubRoleModel(', f'        "{model.first}",', f'        "{model.second}",']
        lines += [f"        {model.intercept!r},", "        {"]
        lines += [f'            "{slug}": {weight!r},' for slug, weight in model.weights.items()]
        lines += ["        },", "    ),"]
    lines.append("}")
    return "\n".join(lines) + "\n"


def _load(hero_path: pathlib.Path, roster_path: pathlib.Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    """``(roster, hero)``; a hero line without a hero or a time counts for nothing."""
    roster = pd.read_csv(
        roster_path,
        usecols=["tournament_id", "wm", "person", "d", "d_end", "role", "subrole"],
        parse_dates=["d", "d_end"],
    ).drop_duplicates(["tournament_id", "wm"])
    hero = pd.read_csv(hero_path, usecols=["tournament_id", "wm", "hero", "cls", "sec"])
    return roster, hero.assign(sec=pd.to_numeric(hero.sec, errors="coerce")).dropna(subset=["hero", "sec"])


def _main(hero_path: pathlib.Path, roster_path: pathlib.Path, write: bool) -> None:
    roster, hero = _load(hero_path, roster_path)
    models: dict[str, SubRoleModel] = {}
    report, passed = [], True
    for role in PAIRS:
        result = walk_forward(roster, hero, role)
        constant, accuracy, named, named_accuracy = _scores(result)
        verdict = checks(result)
        passed = passed and all(verdict.values())
        models[role], rosters = final_model(roster, hero, role)
        report.append(
            f"{role} on {rosters} rosters: {accuracy:.3f} right on {result.p.notna().sum()} of {len(result)} seats "
            f"(always the commoner {constant:.3f}), {named_accuracy:.3f} on the {named:.0%} named;"
        )
        print(report[-1], verdict)
        print(models[role])
    if write:
        if not passed:
            raise SystemExit("Acceptance checks failed: weights not written")
        WEIGHTS_FILE.write_text(render(models, "\n".join(report).removesuffix(";") + "."), encoding="utf-8")
        print(f"wrote {WEIGHTS_FILE}")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fit and gate the played sub-role weights (offline).")
    parser.add_argument("--hero", type=pathlib.Path, required=True, help="Hero time export (see the module docstring).")
    parser.add_argument("--roster", type=pathlib.Path, required=True, help="Roster export (see the module docstring).")
    parser.add_argument(
        "--write",
        action="store_true",
        help="Rewrite shared/disciplines/overwatch/sub_role_weights.py if every check passes.",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = _parse_args()
    _main(args.hero, args.roster, args.write)
