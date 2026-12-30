"""Fit and check the chance that a rank is set too low (``shared/disciplines/overwatch/underrated_weights.py``).

Usage::

    cd backend/analytics-service && uv run python fit_underrated_weights.py [--write]

Read-only: one ``READ ONLY`` transaction with a statement timeout. The outcome of a player's tournament is a raise of
``RAISE`` or more at their next one in the same community and role, beyond the median change of the players who came
back. A ridge logistic regression over ``FEATURES`` and the organizer's answer is fitted on every known outcome; the
checks score each tournament with a fit of only what was known when it started. ``--write`` rewrites the weights file
only when every check passes. Run it by hand when it reports that a refit is due, and after a change of the impact or
strength formula.
"""

from __future__ import annotations

import argparse
import asyncio
import pathlib
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from shared.disciplines.overwatch.analytics.models.underrated import FEATURES, underrated_features
from shared.disciplines.overwatch.underrated import KIND
from shared.disciplines.overwatch.underrated_weights import ANSWER, FITTED_AT, INTERCEPT, OUTCOMES, WEIGHTS

RAISE, NEW_SCALE, MIN_TRAIN_RAISES, MIN_OUTCOMES, REFIT_OUTCOMES = 200, 500, 30, 6000, 300
#: The answer's weight before any answered player has an outcome.
ANSWER_PRIOR = 2.0
#: Strength has a standard deviation of 1.0, the trained score it replaced 0.2.
MIN_STRENGTH_SD = 0.5
MIN_SHIPPED_OUTCOMES = 100
STATEMENT_TIMEOUT = "120s"
WEIGHTS_FILE = (
    pathlib.Path(__file__).resolve().parents[1] / "shared" / "disciplines" / "overwatch" / "underrated_weights.py"
)


@dataclass(frozen=True)
class Fit:
    intercept: float
    #: feature -> (log-odds per standard deviation, mean, standard deviation)
    weights: dict[str, tuple[float, float, float]]
    answer: float
    outcomes: int


SHIPPED = Fit(INTERCEPT, WEIGHTS, ANSWER, OUTCOMES)


def outcomes(rows: pd.DataFrame) -> pd.DataFrame:
    """Adds ``next_at`` and ``move``: the change to the next rank in the same community and role. A tournament opens a
    new rank scale when the median change of the people coming back into it is ``NEW_SCALE`` or more; across scales there
    is no move. Nor is there one into a tournament that starts with this one or before it ends: that rank was set without
    this result."""
    rows = rows.sort_values(["started_at", "ended_at", "tournament_id", "player_id"])
    person = rows.groupby(["workspace_id", "user_id", "role"])
    came_back = (rows["rank"] - person["rank"].shift(1)).groupby(rows["tournament_id"]).median()
    order = rows.drop_duplicates("tournament_id")
    opens = order["tournament_id"].map(came_back).abs() >= NEW_SCALE
    scale = opens.groupby(order["workspace_id"]).cumsum().set_axis(order["tournament_id"])
    same = person["tournament_id"].shift(-1).map(scale) == rows["tournament_id"].map(scale)
    next_at = person["started_at"].shift(-1)
    after = (next_at > rows["started_at"]) & (next_at >= rows["ended_at"])
    return rows.assign(next_at=next_at, move=(person["rank"].shift(-1) - rows["rank"]).where(same & after))


def with_answers(rows: pd.DataFrame, given: Iterable[tuple[int, str, datetime]]) -> pd.DataFrame:
    """Adds ``answer``: +1 "raise the rank", -1 "the rank is right", 0 for none. ``given`` is player id, verdict and time;
    an answer given after the next tournament started may repeat the outcome and does not count."""
    answers = {player: (1.0 if verdict == "confirmed" else -1.0, at) for player, verdict, at in given}
    return rows.assign(
        answer=[
            answers[player][0] if player in answers and answers[player][1] < next_at else 0.0
            for player, next_at in zip(rows["player_id"], rows["next_at"], strict=True)
        ]
    )


def raised(rows: pd.DataFrame) -> pd.Series:
    """1 where the move beats the median of its tournament **over the rows given** by ``RAISE``."""
    return (rows["move"] - rows.groupby("tournament_id")["move"].transform("median") >= RAISE).astype(float)


def fit_logistic(z: np.ndarray, y: np.ndarray, answers: np.ndarray, answer_prior: float) -> np.ndarray:
    """Intercept, one weight per column of ``z``, the answer's weight. Ridge 1 towards 0, for the answer towards its
    prior."""
    x = np.column_stack([np.ones(len(z)), z, answers])
    centre = np.zeros(x.shape[1])
    centre[-1] = answer_prior
    pull = np.ones(x.shape[1])
    pull[0] = 0.0

    def loss(w: np.ndarray) -> tuple[float, np.ndarray]:
        s, off = x @ w, pull * (w - centre)
        value = np.sum(np.logaddexp(0.0, s) - y * s) + 0.5 * off @ (w - centre)
        return float(value), x.T @ (_sigmoid(s) - y) + off

    return minimize(loss, centre, jac=True, method="BFGS").x


def _sigmoid(s: np.ndarray) -> np.ndarray:
    return np.exp(-np.logaddexp(0.0, -s))


def known(rows: pd.DataFrame, cut: pd.Timestamp | None) -> pd.DataFrame:
    """The rows whose outcome was known at ``cut``; ``None``: every row with one."""
    rows = rows[rows["move"].notna()]
    return rows if cut is None else rows[(rows["started_at"] < cut) & (rows["next_at"] < cut)]


def train(rows: pd.DataFrame, cut: pd.Timestamp | None) -> Fit:
    rows = known(rows, cut)
    x = rows[list(FEATURES)]
    # A feature that is the same for everyone (the rank scale before 2025) gets no weight, whatever it is divided by.
    mean, sd = x.mean(), x.std().replace(0.0, 1.0)
    w = fit_logistic(((x - mean) / sd).to_numpy(), raised(rows).to_numpy(), rows["answer"].to_numpy(), ANSWER_PRIOR)
    weights = {f: (float(w[i]), float(mean[f]), float(sd[f])) for i, f in enumerate(FEATURES, start=1)}
    return Fit(float(w[0]), weights, float(w[-1]), len(rows))


def predict(fit: Fit, rows: pd.DataFrame, answers: pd.Series | float = 0.0) -> np.ndarray:
    """The stored estimate, or the one shown after ``answers``."""
    pull = sum(weight * (rows[f] - mean) / sd for f, (weight, mean, sd) in fit.weights.items())
    return _sigmoid((fit.intercept + pull + fit.answer * answers).to_numpy())


def walk_forward(rows: pd.DataFrame) -> pd.DataFrame:
    """The players a mark can be given to, with their outcome ``y``, the ``estimate`` of a fit on what was known when
    their tournament started, the same after the organizer's answer (``answered_estimate``), and ``base``, the share
    raised in that training set."""
    out = []
    for _, field in rows.groupby("tournament_id", sort=False):
        cut = field["started_at"].iloc[0]
        y = raised(known(rows, cut))
        field = field[field["move"].notna()]
        field = field.assign(y=raised(field))
        field = field[field["logged"]]
        if y.sum() < MIN_TRAIN_RAISES or field.empty:
            continue
        fit = train(rows, cut)
        out.append(
            field.assign(
                estimate=predict(fit, field), answered_estimate=predict(fit, field, field["answer"]), base=y.mean()
            )
        )
    return pd.concat(out)


def log_loss(y: pd.Series, p: pd.Series | np.ndarray) -> float:
    return float(-np.mean(np.where(y.astype(bool), np.log(p), np.log1p(-p))))


def since_fit(rows: pd.DataFrame) -> pd.DataFrame:
    """The outcomes the shipped file was fitted without: the next tournament had not started (``_load``)."""
    return rows[rows["move"].notna() & (rows["next_at"] >= pd.Timestamp(FITTED_AT))]


def checks(rows: pd.DataFrame, walked: pd.DataFrame, fit: Fit) -> dict[str, bool]:
    recent = walked[walked["started_at"] >= walked["started_at"].max() - pd.DateOffset(years=2)]
    fresh = since_fit(walked)
    weight = {f: values[0] for f, values in fit.weights.items()}
    return {
        "data": fit.outcomes >= MIN_OUTCOMES and float(rows.loc[rows["logged"], "strength"].std()) > MIN_STRENGTH_SD,
        "constant": all(log_loss(o["y"], o["estimate"]) < log_loss(o["y"], o["base"]) for o in (walked, recent)),
        # The reasons shown under an estimate name these directions, and "Raise the rank" must raise it.
        "signs": min(weight["map_balance"], weight["first"], weight["strength"], fit.answer) > 0.0 > weight["rank_pct"],
        "shipped": len(fresh) < MIN_SHIPPED_OUTCOMES
        or log_loss(fresh["y"], fresh["estimate"]) <= log_loss(fresh["y"], predict(SHIPPED, fresh)),
    }


def render(fit: Fit, *, fitted_at: datetime) -> str:
    lines = [
        '"""Weights of the chance that a rank is set too low, written by ``analytics-service/fit_underrated_weights.py``; '
        'do not edit by hand."""',
        "",
        "from typing import Final",
        "",
        f'FITTED_AT: Final = "{fitted_at.isoformat(timespec="seconds")}"',
        f"OUTCOMES: Final = {fit.outcomes}",
        f"INTERCEPT: Final = {round(fit.intercept, 4)!r}",
        "#: feature -> (log-odds per standard deviation, mean, standard deviation)",
        "WEIGHTS: Final[dict[str, tuple[float, float, float]]] = {",
        *(f'    "{f}": ({", ".join(repr(round(v, 4)) for v in values)}),' for f, values in fit.weights.items()),
        "}",
        '#: What an organizer\'s answer adds ("raise") or takes ("the rank is right"), in log-odds.',
        f"ANSWER: Final = {round(fit.answer, 4)!r}",
    ]
    return "\n".join(lines) + "\n"


async def _load(fitted_at: datetime) -> pd.DataFrame:
    """The rows of the tournaments started before ``fitted_at``: the ranks of a later one may still change, and its
    outcomes belong to the next fit."""
    import sqlalchemy as sa

    from shared import models
    from shared.disciplines.overwatch.analytics import load_underrated_rows
    from src.core import db

    feedback = models.AnalyticsAnomalyFeedback
    async with db.async_session_maker() as session:
        await session.execute(sa.text("SET TRANSACTION READ ONLY"))
        await session.execute(sa.text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT}'"))
        rows = await load_underrated_rows(session)
        rows = rows[rows["started_at"] < fitted_at]
        given = await session.execute(
            sa.select(
                feedback.player_id, feedback.verdict, sa.func.coalesce(feedback.updated_at, feedback.created_at)
            ).where(feedback.kind == KIND)
        )
        answers = given.all()
    return with_answers(outcomes(underrated_features(rows)), answers)


async def _main(write: bool) -> None:
    fitted_at = datetime.now(UTC).replace(microsecond=0)
    rows = await _load(fitted_at)
    fit, walked = train(rows, None), walk_forward(rows)
    passed = checks(rows, walked, fit)
    print(
        f"outcomes {fit.outcomes}, raised {int(raised(known(rows, None)).sum())}, answers {int(rows['answer'].astype(bool).sum())}"
    )
    print(
        f"walk-forward log loss {log_loss(walked['y'], walked['estimate']):.4f}, "
        f"constant {log_loss(walked['y'], walked['base']):.4f}, over {len(walked)} players"
    )
    answered = walked[walked["answer"].astype(bool)]
    if not answered.empty:
        print(
            f"players with an answer: log loss {log_loss(answered['y'], answered['answered_estimate']):.4f} after it, "
            f"{log_loss(answered['y'], answered['estimate']):.4f} before, over {len(answered)}"
        )
    print(f"intercept {fit.intercept:+.4f}, answer {fit.answer:+.4f}")
    for feature, (weight, mean, sd) in fit.weights.items():
        print(f"  {feature:12s} weight {weight:+.4f} mean {mean:+.4f} sd {sd:.4f}")
    fresh = len(since_fit(rows))
    print(f"{fresh} new outcomes since {FITTED_AT}" + (": refit is due" if fresh >= REFIT_OUTCOMES else ""))
    print("checks", passed)
    if write:
        if not all(passed.values()):
            raise SystemExit("Checks failed: weights not written")
        WEIGHTS_FILE.write_text(render(fit, fitted_at=fitted_at), encoding="utf-8")
        print(f"wrote {WEIGHTS_FILE}")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fit and check the low-rank estimate (read-only).")
    parser.add_argument(
        "--write",
        action="store_true",
        help="Rewrite shared/disciplines/overwatch/underrated_weights.py if every check passes.",
    )
    return parser.parse_args()


if __name__ == "__main__":
    asyncio.run(_main(_parse_args().write))
