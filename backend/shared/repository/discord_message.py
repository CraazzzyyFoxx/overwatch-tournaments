"""The single state of what the bot said on the platform's behalf (``discord_message``).

Publishers ``claim`` a row in the transaction that decides to send; the bot,
the only process that hears Discord answer, moves it through ``mark_*``.
Everybody else reads by ``subject`` -- "every Discord message of mix 42" -- and
never by a Discord id.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.repository.base import BaseRepository

__all__ = ("DiscordMessageRepository",)

#: Rows that still stand for a message in Discord (or one about to be).
LIVE_STATUSES = ("pending", "posted")


class DiscordMessageRepository(BaseRepository[models.DiscordMessage]):
    def __init__(self) -> None:
        super().__init__(models.DiscordMessage)

    async def claim(
        self,
        session: AsyncSession,
        *,
        channel: str,
        target: str,
        subject: str,
        slot: str,
        kind: str,
        payload_json: dict | None = None,
        dedupe_key: str | None = None,
        notification_id: int | None = None,
        workspace_id: int | None = None,
    ) -> int | None:
        """Record a message about to be sent; its id, or ``None`` when it already was.

        Asking "am I the one who gets to send this?" and answering it in one
        statement is the point -- a SELECT-then-INSERT would let a redelivered
        event slip between the two. Without a ``dedupe_key`` there is nothing to
        conflict on and every call is a new message.
        """
        statement = (
            pg_insert(models.DiscordMessage.__table__)
            .values(
                channel=channel,
                target=target,
                subject=subject,
                slot=slot,
                kind=kind,
                payload_json=payload_json,
                dedupe_key=dedupe_key,
                notification_id=notification_id,
                workspace_id=workspace_id,
                status="pending",
            )
            # Named by columns rather than by the constraint: the same clause
            # then compiles on SQLite, which the delivery tests run on.
            .on_conflict_do_nothing(index_elements=["channel", "target", "dedupe_key"])
            .returning(models.DiscordMessage.__table__.c.id)
        )
        result = await session.execute(statement)
        return result.scalar_one_or_none()

    async def for_subject(
        self,
        session: AsyncSession,
        subject: str,
        *,
        slot: str | None = None,
        statuses: Sequence[str] | None = None,
    ) -> list[models.DiscordMessage]:
        """Messages about one platform object, oldest first."""
        query = self.select().where(self.model.subject == subject)
        if slot is not None:
            query = query.where(self.model.slot == slot)
        if statuses is not None:
            query = query.where(self.model.status.in_(tuple(statuses)))
        result = await session.execute(query.order_by(self.model.id))
        return list(result.scalars().all())

    async def live_for_workspace(
        self, session: AsyncSession, workspace_id: int, *, subject_prefix: str, slot: str
    ) -> list[models.DiscordMessage]:
        """A workspace's live messages in one slot of one subject kind (``mix:``), oldest first."""
        result = await session.execute(
            self.select()
            .where(
                self.model.workspace_id == workspace_id,
                self.model.subject.startswith(subject_prefix, autoescape=True),
                self.model.slot == slot,
                self.model.status.in_(LIVE_STATUSES),
            )
            .order_by(self.model.id)
        )
        return list(result.scalars().all())

    async def get_for_update(self, session: AsyncSession, row_id: int) -> models.DiscordMessage | None:
        """Row-locked, freshly read: serializes everyone re-rendering this message.

        ``populate_existing``: a row already in the session's identity map would
        otherwise come back with the state it was first loaded with.
        """
        return await session.scalar(
            self.select().where(self.model.id == row_id).with_for_update().execution_options(populate_existing=True)
        )

    async def next_invitation(
        self, session: AsyncSession, *, kind: str, now: datetime, waiting_since: datetime
    ) -> models.DiscordMessage | None:
        """The oldest unsent invitation of ``kind``; ``None`` while any other DM claimed, or postponed to a moment,
        after ``waiting_since`` is still to be sent, and while Discord has the bot wait: that is an ``updated_at`` still
        to come (:meth:`postpone`, :meth:`mark_failed`), on any row.

        ``shortcut:`` ``status`` has no index and the bot asks every few seconds; add a partial one on ``pending``
        when the table passes a few hundred thousand rows.
        """

        def is_invitation(row: type[models.DiscordMessage]) -> sa.ColumnElement[bool]:
            return sa.and_(row.kind == kind, row.dedupe_key.is_not(None))

        other = aliased(self.model)
        waiting = sa.exists().where(
            other.channel == "discord_dm",
            other.status == "pending",
            sa.not_(is_invitation(other)),
            sa.func.coalesce(other.updated_at, other.created_at) > waiting_since,
        )
        held = sa.exists().where(other.updated_at > now)
        return await session.scalar(
            self.select()
            .where(self.model.status == "pending", is_invitation(self.model), ~waiting, ~held)
            .order_by(self.model.id)
            .limit(1)
        )

    async def recent_for_targets(
        self,
        session: AsyncSession,
        *,
        channel: str,
        targets: Sequence[str],
        limit: int,
    ) -> list[models.DiscordMessage]:
        """The newest sends on one channel to any of these targets, newest first.

        ``targets`` empty means the account has nothing connected on that
        channel, which is an empty answer rather than an unfiltered one: an
        ``IN ()`` that degraded into "every delivery on the platform" would put
        strangers' sends in an operator's account inspector.
        """
        if not targets:
            return []
        result = await session.execute(
            self.select()
            .where(self.model.channel == channel, self.model.target.in_(tuple(targets)))
            .order_by(self.model.created_at.desc(), self.model.id.desc())
            .limit(limit),
        )
        return list(result.scalars().all())

    async def pending_for_target(
        self, session: AsyncSession, *, channel: str, target: str
    ) -> list[models.DiscordMessage]:
        """Everything still to be sent to this target."""
        result = await session.execute(
            self.select().where(
                self.model.channel == channel, self.model.target == target, self.model.status == "pending"
            )
        )
        return list(result.scalars().all())

    async def refusals(
        self, session: AsyncSession, *, channel: str, target: str, refusal: str, limit: int
    ) -> list[models.DiscordMessage]:
        """The newest sends to this target that failed with ``refusal`` since the last one delivered, newest first.

        Only a delivery or that refusal says whether they can be written to; any other failure says nothing.
        """
        to_target = sa.and_(self.model.channel == channel, self.model.target == target)
        delivered = sa.select(sa.func.max(self.model.id)).where(to_target, self.model.status == "posted")
        result = await session.execute(
            self.select()
            .where(
                to_target,
                self.model.status == "failed",
                self.model.error == refusal,
                self.model.id > sa.func.coalesce(delivered.scalar_subquery(), 0),
            )
            .order_by(self.model.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def _move(
        self,
        session: AsyncSession,
        row_id: int,
        *conditions: sa.ColumnElement[bool],
        from_statuses: Sequence[str],
        **values: object,
    ) -> bool:
        """Apply ``values`` to the row while it is still in one of ``from_statuses`` (and meets ``conditions``);
        whether it applied.

        Every transition is conditional on the status it leaves, in the
        database, because two processes act on one row: the publisher moves it
        to ``deleting`` while the bot may be mid-send, and a late ``failed``
        must never overwrite a ``posted`` or a ``deleted``. A transition that
        does not apply is reported, never raised -- the caller reads the row
        and acts on the state it actually found.
        """
        result = await session.execute(
            sa.update(self.model)
            .where(self.model.id == row_id, self.model.status.in_(tuple(from_statuses)), *conditions)
            .values({"updated_at": datetime.now(UTC), **values})
        )
        return result.rowcount > 0

    async def set_card(self, session: AsyncSession, row_id: int, card_json: dict) -> bool:
        """The bot's last render of a live message, for the next render to compare against."""
        return await self._move(session, row_id, from_statuses=LIVE_STATUSES, card_json=card_json)

    async def mark_posted(
        self, session: AsyncSession, row_id: int, *, discord_channel_id: int, discord_message_id: int
    ) -> bool:
        """Record where a sent message landed; ``False`` when the row has left ``pending``.

        A delete can reach the row while the bot is still inside
        ``channel.send``, moving it to ``deleting``. Overwriting that with
        ``posted`` would strand a message everyone believes is gone, so the
        update simply does not apply and the caller -- the only process holding
        the message -- deletes what it just sent.
        """
        return await self._move(
            session,
            row_id,
            from_statuses=("pending",),
            status="posted",
            discord_channel_id=discord_channel_id,
            message_id=discord_message_id,
            error=None,
        )

    async def postpone(
        self,
        session: AsyncSession,
        row_id: int,
        *,
        since: datetime | None,
        until: datetime,
        reason: str,
        refusals: int | None = None,
    ) -> bool:
        """Discord asked to wait: the message stays ``pending`` and is due at ``until``, kept in ``updated_at``.

        ``since`` is the ``updated_at`` this attempt read: of two attempts at once only the first one postpones.
        ``refusals`` counts them for a message no command carries the count of; ``card_json`` holds it until there is a
        card.
        """
        counted = {} if refusals is None else {"card_json": {"refusals": refusals}}
        return await self._move(
            session,
            row_id,
            self.model.updated_at.is_not_distinct_from(since),
            from_statuses=("pending",),
            error=reason[:500],
            updated_at=until,
            **counted,
        )

    async def mark_failed(
        self, session: AsyncSession, row_id: int, *, error: str, hold_until: datetime | None = None
    ) -> bool:
        """Discord refused the send; only a ``pending`` row can fail.

        ``hold_until``: Discord told the bot to wait that long, and invitations have to although this message is over.
        """
        return await self._move(
            session,
            row_id,
            from_statuses=("pending",),
            status="failed",
            error=error[:500],
            updated_at=hold_until or datetime.now(UTC),
        )

    async def mark_deleting(self, session: AsyncSession, row_id: int) -> bool:
        """A delete is queued for a message that exists or is about to."""
        return await self._move(session, row_id, from_statuses=LIVE_STATUSES, status="deleting")

    async def mark_deleted(self, session: AsyncSession, row_id: int) -> bool:
        """Gone from Discord, found already gone, closed before it was sent, or refused and taken off the list."""
        return await self._move(
            session, row_id, from_statuses=("pending", "posted", "deleting", "failed"), status="deleted"
        )
