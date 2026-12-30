"""Frozen-P3 feature oracle.

Capture ran this same callable with production imports resolved to frozen P3; the golden is never regenerated.
"""

from __future__ import annotations

import asyncio
import json
import math
from datetime import UTC, date, datetime
from decimal import Decimal
from enum import Enum
from pathlib import Path
from typing import Any
from uuid import uuid4

import numpy as np
import pandas as pd
import pytest
import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from shared import models
from src.services.analytics.read_queries import analytics_read_service
from src.services.analytics.service import analytics_service
from src.services.ml.inference.match_quality_runner import _match_scores
from tests.ow_analytics import exports as ow

compute_mvp_dominance = ow.compute_mvp_dominance
extract_encounter_features = ow.extract_encounter_features
extract_match_features = ow.extract_match_features
extract_round_residuals = ow.extract_round_residuals
load_player_signal_profile = ow.load_player_signal_profile

GOLDEN = Path(__file__).parent / "fixtures" / "stats_feature_parity.json"


def _value(value: Any) -> Any:
    if isinstance(value, Enum):
        return _value(value.value)
    if isinstance(value, (list, tuple)):
        return [_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _value(item) for key, item in value.items()}
    if value is None or value is pd.NA or value is pd.NaT:
        return None
    if isinstance(value, np.generic):
        return _value(value.item())
    if isinstance(value, float):
        if math.isnan(value):
            return None
        if not math.isfinite(value):
            raise ValueError("infinite feature values cannot be silently normalized")
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise ValueError("feature timestamps must be timezone-aware")
        return value.astimezone(UTC).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return value


def _axis(index: pd.Index) -> dict:
    result = {
        "class": type(index).__name__,
        "dtype": str(index.dtype),
        "names": _value(list(index.names)),
        "values": _value(index.tolist()),
    }
    if isinstance(index, pd.RangeIndex):
        result["range"] = [index.start, index.stop, index.step]
    if isinstance(index, pd.MultiIndex):
        result["levels"] = [_axis(level) for level in index.levels]
        result["codes"] = [code.tolist() for code in index.codes]
    return result


def _frame(frame: pd.DataFrame) -> dict:
    """Keep axes, column order, dtypes, nested histories and row/index pairing."""
    return {
        "columns": _value(frame.columns.tolist()),
        "column_axis": _axis(frame.columns),
        "dtypes": [str(dtype) for dtype in frame.dtypes],
        "index": _axis(frame.index),
        "rows": [_value(list(row)) for row in frame.itertuples(index=False, name=None)],
    }


async def collect_outputs(session: AsyncSession, ids: dict[str, int]) -> dict:
    """Collect the four families whose shape is still the frozen one."""
    tournaments = [ids[key] for key in ("tournament", "tournament_other", "tournament_hidden")]
    scopes = {
        "primary": {"workspace_id": ids["workspace"]},
        "secondary": {"workspace_id": ids["workspace_other"]},
        "combined": {"workspace_ids": [ids["workspace"], ids["workspace_other"]]},
    }
    outputs = {}
    outputs["encounter"] = {
        scope: _frame(await extract_encounter_features(session, tournaments, **kwargs))
        for scope, kwargs in scopes.items()
    }
    outputs["encounter"]["empty"] = _frame(await extract_encounter_features(session, [], workspace_id=ids["workspace"]))
    outputs["encounter"]["wrong_workspace"] = _frame(
        await extract_encounter_features(session, [ids["tournament"]], workspace_id=ids["workspace_other"])
    )
    outputs["round"] = {}
    outputs["dominance"] = {}
    outputs["profile"] = {}
    for case, tournament, workspace in (
        ("primary", "tournament", "workspace"),
        ("secondary", "tournament_other", "workspace_other"),
        ("hidden", "tournament_hidden", "workspace"),
    ):
        outputs["round"][case] = _frame(
            await extract_round_residuals(session, ids[tournament], workspace_id=ids[workspace])
        )
        outputs["dominance"][case] = _frame(await compute_mvp_dominance(session, ids[tournament]))
        outputs["profile"][case] = _frame(
            await load_player_signal_profile(session, ids[tournament], workspace_id=ids[workspace])
        )
    outputs["round"]["wrong_workspace"] = _frame(
        await extract_round_residuals(session, ids["tournament"], workspace_id=ids["workspace_other"])
    )
    outputs["profile"]["wrong_workspace"] = _frame(
        await load_player_signal_profile(session, ids["tournament"], workspace_id=ids["workspace_other"])
    )
    for family in ("encounter", "round", "dominance", "profile"):
        assert outputs[family]["primary"]["rows"], f"shared fixture does not exercise {family}"
    return outputs


# Only these outputs contain floating reductions; identities, scores, orientation,
# input/raw stats, feature order and missingness never receive approximate equality.
_REDUCTIONS = {
    "encounter": {"home_avg_rank", "away_avg_rank", "home_std_rank", "away_std_rank", "rank_gap"},
    "round": {"y_perf"},
    "dominance": {"mvp_dominance"},
    "profile": {"kd", "weapon_accuracy", "final_blows_p10", "mvp_dominance"},
}
# The profile history window is now the latest tournaments by start date, not an id range (ids are not chronological):
# it reaches tournaments the frozen id window missed, which stays its chronologically latest part.
_CHRONOLOGICAL_HISTORY = {"profile": {"raw_value_history", "local_residual_history", "local_zscore_history"}}
# The throw detector's residual now reads per-round ``impact_points`` (impact_v2) instead of ``performance_points``. The
# seed's two stats differ by a per-row constant the within-player z-score cancels, but not to the last bits.
_SWITCHED_INPUT_TOLERANCE = {"round": {"y_perf": 1e-9}}


def _assert_equal(actual: Any, expected: Any, path: tuple = ()) -> None:
    assert type(actual) is type(expected), path
    if isinstance(expected, dict):
        assert actual.keys() == expected.keys(), path
        if {"columns", "dtypes", "index", "rows"}.issubset(expected):
            if actual["columns"] != expected["columns"]:
                # pandas 3 keeps SELECT order where pandas 2 sorted frames built from RowMappings; models align by name.
                assert sorted(actual["columns"]) == sorted(expected["columns"]), path
                keep = [actual["columns"].index(column) for column in expected["columns"]]
                actual = {
                    **actual,
                    "columns": expected["columns"],
                    "column_axis": {**actual["column_axis"], "values": expected["columns"]},
                    "dtypes": [actual["dtypes"][i] for i in keep],
                    "rows": [[row[i] for i in keep] for row in actual["rows"]],
                }
            for key in expected.keys() - {"rows"}:
                _assert_equal(actual[key], expected[key], (*path, key))
            assert len(actual["rows"]) == len(expected["rows"]), path
            reductions = _REDUCTIONS.get(path[0], set())
            for row_number, (row, old_row) in enumerate(zip(actual["rows"], expected["rows"], strict=True)):
                assert len(row) == len(old_row) == len(expected["columns"]), path
                for column, value, old_value in zip(expected["columns"], row, old_row, strict=True):
                    cell = (*path, "rows", row_number, column)
                    if column in _CHRONOLOGICAL_HISTORY.get(path[0], ()):
                        assert type(value) is list and len(value) >= len(old_value), cell
                        _assert_equal(value[len(value) - len(old_value) :], old_value, cell)
                        continue
                    if column in reductions and type(value) is float and type(old_value) is float:
                        tolerance = _SWITCHED_INPUT_TOLERANCE.get(path[0], {}).get(column, 1e-12)
                        assert math.isclose(value, old_value, rel_tol=0.0, abs_tol=tolerance), cell
                    else:
                        _assert_equal(value, old_value, cell)
            return
        for key in expected:
            _assert_equal(actual[key], expected[key], (*path, key))
    elif isinstance(expected, list):
        assert len(actual) == len(expected), path
        for index, (value, old_value) in enumerate(zip(actual, expected, strict=True)):
            _assert_equal(value, old_value, (*path, index))
    elif ("dtype" in path or "dtypes" in path) and (actual, expected) == ("str", "object"):
        pass  # pandas 3 infers the str dtype for text the pandas 2 golden recorded as object; values still compare
    else:
        assert actual == expected, path


@pytest.fixture
def native_analytics_reader(stats_parity_database):
    """A genuine non-owner reader role, granted only the native schemas."""
    url, ids = stats_parity_database
    engine = sa.create_engine(url)
    role = f"p4_analytics_{uuid4().hex}"
    try:
        with engine.begin() as conn:
            conn.execute(sa.text(f'CREATE ROLE "{role}" NOLOGIN NOSUPERUSER NOINHERIT'))
            conn.execute(
                sa.text(f'GRANT USAGE ON SCHEMA public, tournament, encounter, stats, catalog, analytics TO "{role}"')
            )
            conn.execute(
                sa.text(
                    "GRANT SELECT ON ALL TABLES IN SCHEMA public, tournament, encounter, stats, catalog, analytics "
                    f'TO "{role}"'
                )
            )
        yield url, ids, role
    finally:
        with engine.begin() as conn:
            conn.execute(sa.text(f'DROP OWNED BY "{role}"'))
            conn.execute(sa.text(f'DROP ROLE "{role}"'))
        engine.dispose()


def test_stats_feature_parity(native_analytics_reader) -> None:
    asyncio.run(_stats_feature_parity(native_analytics_reader))


async def _stats_feature_parity(native_analytics_reader) -> None:
    url, ids, role = native_analytics_reader
    engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
    try:
        async with AsyncSession(engine) as session:
            await session.execute(sa.text(f'SET LOCAL ROLE "{role}"'))
            actual = await collect_outputs(session, ids)
    finally:
        await engine.dispose()
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    _assert_equal(actual, expected)


def test_native_scores_roster_attribution_and_analytics_reads(stats_parity_database) -> None:
    asyncio.run(_native_scores_roster_attribution_and_analytics_reads(stats_parity_database))


async def _native_scores_roster_attribution_and_analytics_reads(stats_parity_database) -> None:
    url, ids = stats_parity_database
    engine = create_async_engine(make_url(url).set(drivername="postgresql+asyncpg"))
    try:
        async with AsyncSession(engine) as session:
            # Observed roles must not replace the registration inputs used by trained models.
            await session.execute(
                sa.update(models.StatsMatchPlayer)
                .where(
                    models.StatsMatchPlayer.workspace_member_id == ids["member"],
                )
                .values(observed_role_id=ids["role_support"])
            )
            frame = await extract_match_features(session, [ids["tournament"]], workspace_id=ids["workspace"])
            player = frame.loc[frame["player_id"] == ids["roster_player"]]
            assert player["role"].eq("damage").all()
            assert player["rank"].eq(3500).all()
            assert set(frame["user_id"]) == {ids["player"], ids["player_away"], ids["player_removed"]}
            assert ids["player_event_only"] not in set(frame["user_id"])
            scores = await _match_scores(session, ids["tournament"], discipline="overwatch")
            assert list(zip(scores["home_score"], scores["away_score"], strict=True)) == [
                (2, 1),
                (3, 4),
                (1, 0),
                (1, 2),
                (1, 2),
                (1, 2),
                (1, 2),
            ]
            assert str(scores["home_score"].dtype) == str(scores["away_score"].dtype) == "int64"
            rows = await analytics_service.get_analytics(session, workspace_id=ids["workspace"], discipline="overwatch")
            row = next(row for row in rows if row["player_id"] == ids["roster_player"])
            assert row["user_id"] == ids["player"] and row["rank"] == 3500 and row["role"] == "damage"
            assert math.isclose(row["impact_points"], 24.00078333333333, rel_tol=0, abs_tol=1e-12)
            assert not any(row["tournament_id"] == ids["tournament_other"] for row in rows)
            # Postgres sums bigint counts to numeric; Decimal broke ``compute_points_shifts`` (Decimal / float).
            assert all(type(r["wins"]) is int and type(r["losses"]) is int for r in rows)
            await session.execute(
                sa.insert(models.AnalyticsPlayerAnomaly).values(
                    tournament_id=ids["tournament"],
                    player_id=ids["roster_player"],
                    kind="smurf",
                    score=0.9,
                    confidence=0.8,
                    reasons=["native"],
                    source_encounter_id=None,
                )
            )
            anomalies = await analytics_read_service.get_match_quality_anomalies(session, ids["tournament"], 0)
            assert len(anomalies) == 1
            encounter_id, values = anomalies[0]
            assert encounter_id == ids["encounter"]
            assert values[0]["player_id"] == ids["roster_player"]
            assert values[0]["score"] == 0.9 and values[0]["reasons"] == ["native"]
    finally:
        await engine.dispose()
