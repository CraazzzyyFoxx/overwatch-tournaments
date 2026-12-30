"""One tick of the live odds: every live tournament whose standings moved on gets one run.

It reads state, not events: results that land during a run, or while the worker restarts, are one more generation on the
next tick.
"""

from __future__ import annotations

import logging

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
                    # Stored for this generation, so a broken tournament waits for its next result instead of failing
                    # every tick, and holds up nobody else.
                    logger.exception("Odds of tournament %d failed", tournament_id)
                    await session.rollback()
                    await live_odds_service.store(session, tournament_id, generation, "failed")
