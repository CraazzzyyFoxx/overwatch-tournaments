"""``tournament.flow_node`` reads for services that do not own the flow graph (balancer, draft), the release of a stage a
person took back, and the ``flow_node_schedule`` full-replace write."""

from __future__ import annotations

from collections.abc import Iterable

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository.base import BaseRepository

__all__ = ("FlowNodeRepository", "FlowNodeScheduleRepository")


class FlowNodeRepository(BaseRepository[models.FlowNode]):
    def __init__(self) -> None:
        super().__init__(models.FlowNode)

    async def get_for_share(self, session: AsyncSession, node_id: int) -> models.FlowNode | None:
        """The node row ``FOR SHARE``: held to the end of the transaction, it blocks a concurrent status transition
        (``FOR NO KEY UPDATE``) until the caller commits."""
        return await session.scalar(
            self.select()
            .where(self.model.id == node_id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )

    async def get_for_update(self, session: AsyncSession, node_id: int) -> models.FlowNode | None:
        """The node row ``FOR NO KEY UPDATE``, re-read: serializes the writes of one node with each other and with
        its status transitions."""
        return await session.scalar(
            self.select()
            .where(self.model.id == node_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )

    async def release_reopened_stage(self, session: AsyncSession, stage_id: int | None) -> None:
        """A match left the stage: the standings may complete it again although a person took it back. Every other change
        of a match is seen on the match itself (``FlowNodeService.sync_stage_completion``)."""
        await session.execute(
            sa.update(self.model)
            .where(self.model.stage_id == stage_id, self.model.reopened_at.is_not(None))
            .values(reopened_at=None)
        )


class FlowNodeScheduleRepository(BaseRepository[models.FlowNodeSchedule]):
    def __init__(self) -> None:
        super().__init__(models.FlowNodeSchedule)

    async def replace_for_node(
        self, session: AsyncSession, node_id: int, rows: Iterable[models.FlowNodeSchedule]
    ) -> None:
        """Drop the node's schedule rows and insert ``rows``; flushes, never commits."""
        await session.execute(sa.delete(self.model).where(self.model.node_id == node_id))
        await self.create_many(session, list(rows))
