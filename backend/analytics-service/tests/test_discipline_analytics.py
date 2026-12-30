"""The discipline analytics seam: lazy registry export, the typed contract and the module-owned column construction."""

from __future__ import annotations

import dataclasses
import inspect
import subprocess
import sys
import typing
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from shared.disciplines import DISCIPLINES, discipline
from shared.disciplines.analytics import AnalyticsExports
from shared.domain.analytics import align_features
from src.core.analytics_exports import UnsupportedAnalytics, analytics_exports, assert_unique_algorithm_names
from tests.ow_analytics import exports


def test_registry_import_loads_no_analytics_dependency() -> None:
    """Importing the registry (what every other service does) must not pull pandas, estimators or ``src``."""
    code = (
        "import sys\n"
        "import shared.disciplines as d\n"
        "assert d.discipline('overwatch').analytics is not None\n"
        "heavy = [m for m in ('pandas', 'numpy', 'sklearn', 'xgboost', 'openskill', 'src') if m in sys.modules]\n"
        "assert not heavy, heavy\n"
        "assert 'shared.disciplines.overwatch.analytics' not in sys.modules\n"
        "d.discipline('overwatch').analytics()\n"
        "assert 'shared.disciplines.overwatch.analytics' in sys.modules\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr


def test_the_exports_object_is_the_package_module_itself() -> None:
    assert discipline("overwatch").analytics() is exports
    assert inspect.ismodule(exports) and exports.__name__ == "shared.disciplines.overwatch.analytics"


def test_a_game_without_analytics_is_unsupported_never_overwatch() -> None:
    assert DISCIPLINES["lol"].analytics is None
    with pytest.raises(UnsupportedAnalytics):
        analytics_exports("lol")
    with pytest.raises(UnsupportedAnalytics):
        analytics_exports("a-code-nobody-wrote")
    assert analytics_exports("overwatch") is exports


def test_analytics_algorithm_names_are_unique_across_disciplines() -> None:
    """A second module reusing a declared algorithm name would share its registry rows and role-less artifacts."""
    assert_unique_algorithm_names(DISCIPLINES.values())
    twin = dataclasses.replace(DISCIPLINES["lol"], code="twin", analytics=lambda: exports)
    with pytest.raises(ValueError, match="declared by both 'overwatch' and 'twin'"):
        assert_unique_algorithm_names([*DISCIPLINES.values(), twin])


def _declared_members() -> dict[str, typing.Any]:
    """Methods by name, plus the plain attributes (annotation-only) the contract lists."""
    members = {name: member for name, member in vars(AnalyticsExports).items() if inspect.isfunction(member)}
    members.update(dict.fromkeys(AnalyticsExports.__annotations__))
    return members


def test_every_contract_callable_is_a_real_export_with_the_declared_parameters() -> None:
    """The type-only contract cannot drift from the definitions it describes."""
    checked = 0
    for name, member in _declared_members().items():
        assert hasattr(exports, name), name
        if not inspect.isfunction(member):
            continue
        actual = getattr(exports, name)
        assert inspect.iscoroutinefunction(actual) == inspect.iscoroutinefunction(member), name
        declared = list(inspect.signature(member).parameters.values())[1:]  # drop ``self``
        real = list(inspect.signature(actual).parameters.values())
        assert [(p.name, p.kind) for p in declared] == [(p.name, p.kind) for p in real], name
        for want, have in zip(declared, real, strict=True):
            if want.default is not inspect.Parameter.empty and want.default is not Ellipsis:
                assert want.default == have.default, (name, want.name)
        checked += 1
    assert checked >= 30


def test_model_declarations_keep_the_registered_names_and_versions() -> None:
    assert {kind: (m.algorithm_name, m.model_version) for kind, m in exports.MODELS.items()} == {
        "performance": ("Performance ML v2", "3.0.0"),
        "shift": ("OpenSkill + ML", "2.0.0"),
        "standings": ("Standings MC v2", "2.2.0"),
        "match_quality": ("Match Quality v1", "1.0.0"),
    }
    assert exports.INFERENCE_KINDS == ("performance", "player_anomalies", "shift", "standings", "match_quality")
    from src.services.ml import FEATURE_VERSION

    assert FEATURE_VERSION == "v1.7"


def test_align_features_preserves_the_index_adds_nan_and_drops_extras() -> None:
    frame = pd.DataFrame({"b": [1.0, 2.0], "extra": [9, 9]}, index=[7, 5])
    aligned = align_features(frame, ["a", "b"])
    assert list(aligned.index) == [7, 5] and list(aligned.columns) == ["a", "b"]
    assert aligned["a"].isna().all() and aligned["b"].tolist() == [1.0, 2.0]


def _rated(*roles_and_mu: tuple[str, float | None]) -> tuple[list[SimpleNamespace], dict[str, SimpleNamespace]]:
    players, ratings = [], {}
    for index, (role, mu) in enumerate(roles_and_mu):
        player = SimpleNamespace(role=role, key=f"p{index}")
        players.append(player)
        if mu is not None:
            ratings[player.key] = SimpleNamespace(mu=mu)
    return players, ratings


def test_team_strength_summary_keeps_nan_roles_population_std_and_roster_weighting() -> None:
    players, ratings = _rated(("tank", 20.0), ("damage", 24.0), ("damage", 30.0), ("support", None), ("support", 26.0))
    unrated = [SimpleNamespace(role="tank", key="unrated")]
    teams = [
        SimpleNamespace(id=1, players=players),
        SimpleNamespace(id=2, players=unrated),
        SimpleNamespace(id=3, players=_rated(("support", 25.0))[0]),
    ]
    only_support = {"p0": SimpleNamespace(mu=25.0)}

    frame = exports.summarize_team_strength(teams[:1], ratings, rating_key=lambda player: player.key)
    row = frame.iloc[0]
    assert list(frame.columns) == [
        "team_id", "avg_mu", "max_mu", "min_mu", "std_mu", "tank_mu", "damage_mu", "support_mu",
    ]  # fmt: skip
    assert (
        row["team_id"] == 1 and row["avg_mu"] == pytest.approx(25.0) and row["max_mu"] == 30.0 and row["min_mu"] == 20.0
    )
    assert row["std_mu"] == pytest.approx(float(np.std([20.0, 24.0, 30.0, 26.0])))  # ddof=0
    assert row["tank_mu"] == 20.0 and row["damage_mu"] == pytest.approx(27.0) and row["support_mu"] == 26.0

    lone = exports.summarize_team_strength([teams[2]], only_support, rating_key=lambda player: "p0")
    assert lone.iloc[0]["std_mu"] == 0.0 and np.isnan(lone.iloc[0]["tank_mu"]) and np.isnan(lone.iloc[0]["damage_mu"])

    assert exports.summarize_team_strength([teams[1]], ratings, rating_key=lambda player: player.key).empty
    nothing = exports.summarize_team_strength([], {}, rating_key=lambda player: player.key)
    assert nothing.empty and list(nothing.columns) == list(frame.columns)
