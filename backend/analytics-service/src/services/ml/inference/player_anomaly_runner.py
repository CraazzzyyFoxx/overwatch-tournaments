"""Unified player-signal inference runner.

Writes tournament-level and encounter-level anomaly signals into
``analytics.player_anomaly``. Match Quality keeps a denormalised copy only for
legacy consumers; this table is the source of truth.
"""

from __future__ import annotations

import logging
import typing

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.services.workspace_scope import get_tournament_workspace_id
from src.core.analytics_exports import tournament_module

logger = logging.getLogger(__name__)

__all__ = ("run_player_anomalies_for_tournament",)


def _normalise_flag(
    flag: dict[str, typing.Any],
) -> dict[str, typing.Any] | None:
    player_id = flag.get("player_id")
    kind = flag.get("kind")
    if player_id is None or kind is None:
        return None

    reasons = flag.get("reasons")
    evidence = flag.get("evidence")
    return {
        "player_id": int(player_id),
        "kind": str(kind),
        "score": float(flag.get("score") or 0.0),
        "confidence": float(flag.get("confidence") or 0.0),
        "reasons": [str(reason) for reason in reasons] if isinstance(reasons, list) else [],
        "evidence": evidence if isinstance(evidence, dict) else None,
        "source_encounter_id": (int(flag["encounter_id"]) if flag.get("encounter_id") is not None else None),
    }


async def run_player_anomalies_for_tournament(
    session: AsyncSession,
    tournament_id: int,
    *,
    workspace_id: int | None = None,
) -> int:
    """Compute and persist the unified player anomaly set for a tournament.

    A tournament whose discipline declares no analytics module is left as it is: nothing is computed and no
    existing anomaly row is cleared. So is one that is not in ``workspace_id``.
    """
    owned = await tournament_module(session, tournament_id)
    if owned is None:
        logger.info("Tournament %d has no analytics module; no player anomalies to compute", tournament_id)
        return 0
    if workspace_id is not None and workspace_id != await get_tournament_workspace_id(session, tournament_id):
        logger.warning(
            "Tournament %d is not in workspace %d; its flags are left as they are", tournament_id, workspace_id
        )
        return 0
    exports = owned[1]
    profile = await exports.load_player_signal_profile(
        session,
        tournament_id,
        workspace_id=workspace_id,
    )
    flags = exports.estimate_underrated(await exports.load_underrated_rows(session, [tournament_id]))
    if not profile.empty:
        flags.extend(exports.detect_trolls(profile))
        flags.extend(exports.detect_sandbags(profile))

    round_residuals = await exports.extract_round_residuals(
        session,
        tournament_id,
        workspace_id=workspace_id,
    )
    if not round_residuals.empty:
        flags.extend(exports.detect_throws(round_residuals))

    rows: list[dict[str, typing.Any]] = []
    seen: set[tuple[int, str, int | None]] = set()
    for flag in flags:
        normalised = _normalise_flag(flag)
        if normalised is None:
            continue
        key = (
            normalised["player_id"],
            normalised["kind"],
            normalised["source_encounter_id"],
        )
        if key in seen:
            continue
        seen.add(key)
        rows.append(
            {
                "tournament_id": tournament_id,
                **normalised,
            }
        )

    await session.execute(
        sa.delete(models.AnalyticsPlayerAnomaly).where(models.AnalyticsPlayerAnomaly.tournament_id == tournament_id)
    )
    if rows:
        await session.execute(sa.insert(models.AnalyticsPlayerAnomaly), rows)
    await session.commit()
    logger.info(
        "Player anomaly runner wrote %d rows for tournament_id=%d",
        len(rows),
        tournament_id,
    )
    return len(rows)
