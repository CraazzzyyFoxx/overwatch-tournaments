"""One tick of the live odds: every live tournament whose standings moved on gets one run.

It reads state, not events: results that land during a run, or while the worker restarts, are one more generation on the
next tick.
"""

from __future__ import annotations

import logging

from sqlalchemy.ext.asyncio import AsyncSession

from shared.observability import observe_scheduled_job
from src.core import db
from src.services.live_odds import live_odds_service

logger = logging.getLogger(__name__)

__all__ = ("refresh_live_odds",)


async def refresh_live_odds() -> None:
    async with observe_scheduled_job("analytics_live_odds"):
        async with db.async_session_maker() as session:
            stale = await live_odds_service.stale(session)
        for tournament_id, workspace_id, generation in stale:
            async with db.async_session_maker() as session:
                try:
                    await live_odds_service.refresh(session, tournament_id, workspace_id, generation)
                except Exception:
                    logger.exception("Odds of tournament %d failed", tournament_id)
                    await _store_failure(session, tournament_id, generation)


async def _store_failure(session: AsyncSession, tournament_id: int, generation: int) -> None:
    """So a broken tournament waits for its next result instead of failing every tick. One whose failure cannot be stored
    (it was deleted meanwhile) holds up nobody else either."""
    try:
        await session.rollback()
        await live_odds_service.store(session, tournament_id, generation, "failed")
    except Exception:
        logger.exception("The failed odds of tournament %d could not be stored", tournament_id)
