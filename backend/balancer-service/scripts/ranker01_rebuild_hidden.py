"""Rebuild every workspace's hidden mix-ranker book after the open scale lost its ceiling (``ranker01``).

Above ``rating_avg`` the ranker's open scale now carries on as the sigmoid's tangent instead of flattening
towards ``rating_max``, and a newcomer is seeded through the inverse of that scale. A hidden rating stored
under the old scale therefore no longer matches the open rank it was seeded from. This replays each
workspace's recorded mix rounds -- the same fold as the admin's *Recalculate hidden ratings* -- once, right
after the deploy: until it runs, a round of a player above ``rating_avg`` is rated on a stale hidden rating.
Open ranks are not touched.

Safe while mixes run: each workspace's rebuild holds the hidden book's table in EXCLUSIVE mode, so a round
being recorded waits for it and lands on the rebuilt book instead of being overwritten by a replay that
read the history before it. Recordings in other workspaces wait the few seconds a rebuild takes.

Idempotent: a rebuild is a pure fold over the match history, so a second run writes the same book.

Usage, from ``backend/balancer-service/`` with the service's environment::

    uv run python scripts/ranker01_rebuild_hidden.py --dry-run
    uv run python scripts/ranker01_rebuild_hidden.py
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

SERVICE_ROOT = Path(__file__).resolve().parents[1]
for candidate in (str(SERVICE_ROOT.parent), str(SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

import sqlalchemy as sa  # noqa: E402
from loguru import logger  # noqa: E402

from shared import models  # noqa: E402
from src.core.db import async_session_maker  # noqa: E402
from src.services.mix_ranker import mix_ranker_service  # noqa: E402


async def rebuild_all(*, dry_run: bool) -> int:
    """Rebuild every workspace holding a hidden book, one transaction each; how many. A dry run rolls back."""
    async with async_session_maker() as session:
        workspace_ids = (
            await session.scalars(
                sa.select(models.MemberHiddenRating.workspace_id)
                .distinct()
                .order_by(models.MemberHiddenRating.workspace_id)
            )
        ).all()
    for workspace_id in workspace_ids:
        async with async_session_maker() as session:
            _ = await session.execute(sa.text("LOCK TABLE balancer.member_hidden_rating IN EXCLUSIVE MODE"))
            matches, ratings = await mix_ranker_service.rebuild(session, workspace_id)
            if dry_run:
                await session.rollback()
            else:
                await session.commit()
        logger.info(f"workspace {workspace_id}: {ratings} hidden ratings from {matches} matches")
    logger.info(f"{'dry run: ' if dry_run else ''}{len(workspace_ids)} workspaces rebuilt")
    return len(workspace_ids)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="Rebuild each book and roll it back.")
    asyncio.run(rebuild_all(dry_run=parser.parse_args().dry_run))


if __name__ == "__main__":
    main()
