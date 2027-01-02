"""Inbox reads for the app worker: the membership set, then the repository.

The repository owns the audience predicate but deliberately takes
``workspace_ids`` as a parameter (see its module docstring). Resolving that set
is this module's whole job, and it is a union of two different notions of
"belongs to this workspace":

* the **roster** -- ``workspace_member.player_id -> players.user.auth_user_id``,
  the players a workspace balances from; and
* the **RBAC role holders** -- accounts holding a role scoped to the workspace,
  the predicate ``shared/services/workspace_roster.py:workspace_member_user_ids``
  answers.

Both halves are required and neither implies the other: a player with no role
would miss their own workspace's announcements, and a host who never played
would miss the ones they are responsible for. ``workspace_member_user_ids`` is
not called here because its question is the inverse of this one -- it answers
"which of these *users* belong to workspace X", so reusing it would mean one
query per candidate workspace. The RBAC half below is its ``holds_workspace_role``
exists-clause, turned around into a single UNION with the roster half.

The superuser bypass that function applies is deliberately *not* mirrored: an
inbox is personal, not an admin surface, and expanding it to every workspace
on the platform would bury a superuser's own notifications under every
workspace announcement ever published.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from cashews import cache

from shared import models
from shared.core.errors import ApiExc, ApiHTTPException, Refusal
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.repository.notification import (
    DEFAULT_PAGE_LIMIT,
    InvalidCursorError,
    NotificationPreferenceRepository,
    NotificationRepository,
)
from shared.repository.notification_recipients import NotificationRecipientRepository
from shared.services import discord_messages
from shared.services.notification_dms import dm_skips, dm_target
from shared.services.notifications import (
    INVITE_WORKSPACES_KEY,
    STAFF_PERMISSION,
    STAFF_WORKSPACES_KEY,
    effective_discord_dm,
    wants_workspace,
)
from shared.services.subscriptions.strategies import load_provider_user_ids
from src import schemas

__all__ = (
    "ADMIN_RECENT_DELIVERIES",
    "WORKSPACE_IDS_CACHE_KEY",
    "WORKSPACE_IDS_CACHE_TTL",
    "active_announcements",
    "admin_update_user_preferences",
    "admin_user_notifications",
    "check_discord_dm",
    "delete",
    "discord_dm",
    "inbox_page",
    "mark_read",
    "preferences",
    "update_preferences",
    "workspace_ids_for",
)

logger = logging.getLogger(__name__)

repository = NotificationRepository()
preference_repository = NotificationPreferenceRepository()
recipient_repository = NotificationRecipientRepository()

#: How many of this account's Discord messages the admin inspector shows. Ten is
#: a glance at "did anything go out lately", not an audit trail -- the
#: ``discord_message`` table itself is.
ADMIN_RECENT_DELIVERIES = 10

#: How soon the bot may be asked to write again to somebody who refused it.
DISCORD_DM_CHECK_COOLDOWN = timedelta(seconds=30)

#: How far back a check looks for a refused message still worth sending.
DISCORD_DM_REFUSALS_READ = 20

# 60 s: the set changes when somebody joins a workspace or is granted a role,
# and a minute of staleness on "which announcements do I see" is invisible,
# while the two queries run on every inbox open, every mark-read and every
# badge refetch of every connected client.
WORKSPACE_IDS_CACHE_TTL = 60
WORKSPACE_IDS_CACHE_KEY = "backend:notifications:workspace_ids:{auth_user_id}"


async def _query_workspace_ids(session: Any, auth_user_id: int) -> tuple[int, ...]:
    """Roster ∪ RBAC role holders, as one UNION -- see the module docstring."""
    roster = (
        sa.select(models.WorkspaceMember.workspace_id)
        .join(models.User, models.User.id == models.WorkspaceMember.player_id)
        .where(
            models.User.auth_user_id == auth_user_id,
            models.WorkspaceMember.removed_at.is_(None),
            models.WorkspaceMember.observed_only.is_(False),
        )
    )
    rbac = (
        sa.select(models.Role.workspace_id)
        .join(models.user_roles, models.user_roles.c.role_id == models.Role.id)
        .where(
            models.user_roles.c.user_id == auth_user_id,
            models.Role.workspace_id.is_not(None),
        )
    )
    result = await session.execute(sa.union(roster, rbac))
    return tuple(sorted(row[0] for row in result.all() if row[0] is not None))


async def workspace_ids_for(session: Any, *, auth_user_id: int) -> tuple[int, ...]:
    """The workspaces whose announcements this identity may see, cached 60 s.

    A Redis outage degrades this to two extra queries per read, never to an
    error and never to an empty set: returning ``()`` on a cache miss would
    silently hide every workspace announcement from everybody.
    """
    key = WORKSPACE_IDS_CACHE_KEY.format(auth_user_id=auth_user_id)
    try:
        cached = await cache.get(key)
    except Exception:  # noqa: BLE001 - cache backend down: fall through to the query
        logger.warning("notification workspace-id cache unreadable; recomputing", exc_info=True)
        cached = None
    if cached is not None:
        return tuple(cached)

    workspace_ids = await _query_workspace_ids(session, auth_user_id)
    try:
        await cache.set(key, list(workspace_ids), expire=WORKSPACE_IDS_CACHE_TTL)
    except Exception:  # noqa: BLE001 - the answer is already computed; caching is best-effort
        logger.warning("notification workspace-id cache unwritable", exc_info=True)
    return workspace_ids


async def inbox_page(
    session: Any,
    *,
    auth_user_id: int,
    cursor: str | None = None,
    limit: int = DEFAULT_PAGE_LIMIT,
) -> schemas.NotificationInboxRead:
    workspace_ids = await workspace_ids_for(session, auth_user_id=auth_user_id)
    try:
        page = await repository.page(
            session,
            auth_user_id=auth_user_id,
            workspace_ids=workspace_ids,
            cursor=cursor,
            limit=limit,
        )
    except InvalidCursorError as exc:
        # A client error, and it has to *say so*: silently restarting at page
        # one loops a caller that keeps following the cursor it is handed.
        raise HTTPException(status_code=422, detail="Invalid notification page cursor") from exc

    unread_count = await repository.unread_count(session, auth_user_id=auth_user_id, workspace_ids=workspace_ids)
    return schemas.NotificationInboxRead(
        items=[schemas.NotificationItem.model_validate(row) for row in page.items],
        unread_count=unread_count,
        next_cursor=page.next_cursor,
    )


async def mark_read(
    session: Any,
    *,
    auth_user_id: int,
    notification_ids: Sequence[int] | None = None,
) -> schemas.NotificationMarkReadResult:
    """Insert read marks, then report the badge count the client should show.

    ``notification_ids=None`` marks the whole visible inbox. Ids the caller may
    not see are dropped inside the repository's SELECT, so a foreign id is
    indistinguishable from one that never existed.
    """
    workspace_ids = await workspace_ids_for(session, auth_user_id=auth_user_id)
    marked = await repository.mark_read(
        session,
        auth_user_id=auth_user_id,
        workspace_ids=workspace_ids,
        notification_ids=notification_ids,
    )
    await session.commit()
    unread_count = await repository.unread_count(session, auth_user_id=auth_user_id, workspace_ids=workspace_ids)
    return schemas.NotificationMarkReadResult(marked=marked, unread_count=unread_count)


async def delete(
    session: Any,
    *,
    auth_user_id: int,
    notification_ids: Sequence[int] | None = None,
    only_read: bool = False,
) -> schemas.NotificationDeleteResult:
    """Drop rows from this caller's inbox, then report the refreshed badge.

    A deletion is per viewer -- the ``notification`` row survives, because one
    announcement sits in every inbox and the journal is append-only. Ids the
    caller may not see are dropped inside the repository's SELECT, so a foreign
    id is indistinguishable from one that never existed.
    """
    workspace_ids = await workspace_ids_for(session, auth_user_id=auth_user_id)
    deleted = await repository.delete(
        session,
        auth_user_id=auth_user_id,
        workspace_ids=workspace_ids,
        notification_ids=notification_ids,
        only_read=only_read,
    )
    await session.commit()
    unread_count = await repository.unread_count(session, auth_user_id=auth_user_id, workspace_ids=workspace_ids)
    return schemas.NotificationDeleteResult(deleted=deleted, unread_count=unread_count)


async def active_announcements(session: Any, *, auth_user_id: int | None = None) -> list[schemas.NotificationItem]:
    """Platform-wide announcements for the banner; dismissed ones drop out.

    Anonymous callers reach ``active_global`` with no identity at all: no
    membership lookup, no workspace rows, nothing host-dependent -- which is
    what makes the gateway's shared anonymous response cache safe.
    """
    rows = await repository.active_global(session, auth_user_id=auth_user_id)
    return [schemas.NotificationItem.model_validate(row) for row in rows]


async def preferences(session: Any, *, auth_user_id: int) -> schemas.NotificationPreferencesRead:
    """This caller's notification switches, with the defaults filled in.

    ``discord_linked`` rides along because the switches are inert without a
    connected account: a settings page that offers three toggles and delivers
    nothing is the bug this field prevents. ``staff_workspaces`` is where the
    ``staff`` group can page this account, ``invite_workspaces`` where an
    invite can come from (played there in the last year) or was switched off,
    each with its own switch.
    """
    stored = await preference_repository.stored_discord_dm(session, auth_user_id)
    linked = await load_provider_user_ids(session, auth_user_ids=[auth_user_id], oauth_provider="discord")
    staff = await recipient_repository.staff_workspaces(session, auth_user_id, *STAFF_PERMISSION)
    switches = stored.get(INVITE_WORKSPACES_KEY)
    muted = [int(key) for key, enabled in switches.items() if enabled is False] if isinstance(switches, dict) else []
    inviting = await recipient_repository.invite_workspaces(session, auth_user_id, also=muted)
    return schemas.NotificationPreferencesRead(
        discord_dm=schemas.NotificationDmGroups(**effective_discord_dm(stored)),
        discord_linked=bool(linked.get(auth_user_id)),
        staff_workspaces=[
            schemas.NotificationStaffWorkspace(
                workspace_id=workspace_id,
                name=name,
                enabled=wants_workspace(stored, STAFF_WORKSPACES_KEY, workspace_id),
            )
            for workspace_id, name in staff
        ],
        invite_workspaces=[
            schemas.NotificationInviteWorkspace(
                workspace_id=workspace_id,
                name=name,
                enabled=wants_workspace(stored, INVITE_WORKSPACES_KEY, workspace_id),
            )
            for workspace_id, name in inviting
        ],
        tournament_news=await preference_repository.tournament_news(session, auth_user_id),
    )


async def update_preferences(
    session: Any,
    *,
    auth_user_id: int,
    discord_dm: dict[str, bool],
    staff_workspaces: Mapping[int, bool] | None = None,
    invite_workspaces: Mapping[int, bool] | None = None,
    tournament_news: bool | None = None,
) -> schemas.NotificationPreferencesRead:
    """Merge a partial edit into the stored switches and answer with the effect.

    Partial rather than replacing: the row holds only what the user changed, so
    a group added upstream stays on its default for everybody until they touch
    it -- and one toggle flipped in a stale tab cannot silently re-assert the
    other two. The per-workspace staff switches merge the same way, and only
    for workspaces the account is staff in: anything else would be a stored
    key that never does anything. An invite switch takes any workspace that
    exists: the button under an old invite works after the year is over.

    Asking for ``tournament_news`` also turns the ``invites`` DMs back on: they carry it, and the newest wish wins.
    """
    changes: dict[str, Any] = {"invites": True, **discord_dm} if tournament_news else dict(discord_dm)
    if staff_workspaces:
        staff = {
            workspace_id
            for workspace_id, _ in await recipient_repository.staff_workspaces(session, auth_user_id, *STAFF_PERMISSION)
        }
        foreign = sorted(set(staff_workspaces) - staff)
        if foreign:
            raise HTTPException(
                status_code=422, detail=Refusal("not_workspace_staff", f"Not staff in workspace(s): {foreign}")
            )
        changes[STAFF_WORKSPACES_KEY] = {
            str(workspace_id): enabled for workspace_id, enabled in staff_workspaces.items()
        }
    if invite_workspaces:
        known = {
            workspace_id
            for workspace_id, _ in await recipient_repository.invite_workspaces(
                session, auth_user_id, also=invite_workspaces
            )
        }
        if unknown := sorted(set(invite_workspaces) - known):
            raise ApiHTTPException(
                status_code=422,
                detail=[ApiExc(code="workspace_not_found", msg=f"Unknown workspace(s): {unknown}")],
            )
        changes[INVITE_WORKSPACES_KEY] = {
            str(workspace_id): enabled for workspace_id, enabled in invite_workspaces.items()
        }
    await preference_repository.merge_discord_dm(
        session, auth_user_id=auth_user_id, changes=changes, tournament_news=tournament_news
    )
    await session.commit()
    return await preferences(session, auth_user_id=auth_user_id)


async def _refused_dms(
    session: Any, auth_user_id: int
) -> tuple[models.DiscordMessage, list[models.DiscordMessage]] | None:
    """``(the newest DM, the DMs Discord refused since the last delivered one, newest first)``; ``None`` without any.

    Refused means the reader's DMs are closed. A DM that failed for another reason (an outage, nothing to render) says
    nothing about their settings, so the state stays what it was before it.

    Read for the account DMs go to.
    """
    target = await dm_target(session, auth_user_id)
    if target is None:
        return None
    rows = await discord_messages.repository.recent_for_targets(
        session, channel="discord_dm", targets=[target], limit=1
    )
    newest = next(iter(rows), None)
    if newest is None:
        return None
    refused = await discord_messages.repository.refusals(
        session,
        channel="discord_dm",
        target=newest.target,
        refusal=discord_messages.DM_CLOSED_ERROR,
        limit=DISCORD_DM_REFUSALS_READ,
    )
    return (newest, refused) if refused else None


async def _deliverable_dm(
    session: Any, auth_user_id: int, refused: Sequence[models.DiscordMessage]
) -> models.DiscordMessage | None:
    """The newest of these whose notification the delivery worker would still send to this account.

    An organizer may have retired it since, or it expired, or its switch went off; and the Discord account may have
    been somebody else's when it was refused.
    """
    result = await session.execute(
        sa.select(models.Notification).where(
            models.Notification.id.in_({row.notification_id for row in refused}),
            models.Notification.recipient_auth_user_id == auth_user_id,
        )
    )
    notifications = result.scalars().all()
    skipped = await dm_skips(session, auth_user_id, notifications)
    deliverable = {row.id for row in notifications} - skipped.keys()
    return next((row for row in refused if row.notification_id in deliverable), None)


async def _being_checked(session: Any, target: str) -> bool:
    """A DM is on its way that will tell, the newest one or not: Discord may have put it off. An invitation waiting its
    turn is not: that may take long."""
    pending = await discord_messages.repository.pending_for_target(session, channel="discord_dm", target=target)
    return any(
        discord_messages.effective_status(row) == "pending" and not discord_messages.is_paced(row) for row in pending
    )


async def discord_dm(session: Any, *, auth_user_id: int) -> schemas.NotificationDiscordDmRead:
    """Whether the bot can write to this account, off what Discord answered to its last DMs."""
    dms = await _refused_dms(session, auth_user_id)
    if dms is None:
        return schemas.NotificationDiscordDmRead(state="ok")
    newest, refused = dms
    if await _being_checked(session, newest.target):
        return schemas.NotificationDiscordDmRead(state="checking")
    return schemas.NotificationDiscordDmRead(
        state="blocked", can_check=await _deliverable_dm(session, auth_user_id, refused) is not None
    )


async def check_discord_dm(session: Any, *, auth_user_id: int) -> schemas.NotificationDiscordDmRead:
    """Send the last refused DM that is still worth sending, so a check that passes also delivers what was missed.

    409 when nothing is refused or nothing refused is still deliverable, 429 while the last attempt is fresh. The
    refused row is locked first: of two clicks at once the second one reads the first one's message as the last attempt.
    """
    dms = await _refused_dms(session, auth_user_id)
    if dms is not None:
        await discord_messages.repository.get_for_update(session, dms[1][0].id)
        dms = await _refused_dms(session, auth_user_id)
    if dms is None:
        raise HTTPException(status_code=409, detail="discord_dm_not_blocked")
    newest, refused = dms
    missed = await _deliverable_dm(session, auth_user_id, refused)
    if missed is None:
        raise HTTPException(status_code=409, detail="discord_dm_nothing_to_send")
    if datetime.now(UTC) - newest.created_at < DISCORD_DM_CHECK_COOLDOWN:
        raise HTTPException(status_code=429, detail="discord_dm_check_cooldown")
    if await _being_checked(session, newest.target):
        raise HTTPException(status_code=409, detail="discord_dm_not_blocked")

    command = await discord_messages.send_command(
        session,
        subject=missed.subject,
        slot=missed.slot,
        kind=missed.kind,
        workspace_id=missed.workspace_id,
        discord_user_id=int(missed.target),
        notification_id=missed.notification_id,
        payload=missed.payload_json,
    )
    await discord_messages.enqueue(session, [command])
    await session.commit()
    return schemas.NotificationDiscordDmRead(state="checking")


async def _require_auth_user(session: Any, auth_user_id: int) -> None:
    """404 an account that is not there, before anything is read or written."""
    result = await session.execute(sa.select(AuthUser.id).where(AuthUser.id == auth_user_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(status_code=404, detail="User not found")


async def _admin_summary(session: Any, *, auth_user_id: int) -> schemas.AdminUserNotificationsRead:
    prefs = await preferences(session, auth_user_id=auth_user_id)
    workspace_ids = await workspace_ids_for(session, auth_user_id=auth_user_id)
    unread = await repository.unread_count(session, auth_user_id=auth_user_id, workspace_ids=workspace_ids)
    # ``discord_message`` is keyed by Discord snowflake, not by account: an
    # operator looking at somebody who linked twice has to see both accounts' sends.
    linked = await load_provider_user_ids(session, auth_user_ids=[auth_user_id], oauth_provider="discord")
    deliveries = await discord_messages.repository.recent_for_targets(
        session,
        channel="discord_dm",
        targets=linked.get(auth_user_id) or (),
        limit=ADMIN_RECENT_DELIVERIES,
    )
    return schemas.AdminUserNotificationsRead(
        discord_dm=prefs.discord_dm,
        discord_linked=prefs.discord_linked,
        staff_workspaces=prefs.staff_workspaces,
        invite_workspaces=prefs.invite_workspaces,
        tournament_news=prefs.tournament_news,
        unread_count=unread,
        # ``effective_status`` rather than the stored one: a DM the broker
        # dropped reads ``lost``, which is exactly the diagnosis the inspector
        # is opened for -- "pending" forever says nothing.
        recent_deliveries=[
            schemas.NotificationDeliveryItem.model_validate(row).model_copy(
                update={"status": discord_messages.effective_status(row)}
            )
            for row in deliveries
        ],
    )


async def admin_user_notifications(session: Any, *, auth_user_id: int) -> schemas.AdminUserNotificationsRead:
    """One *other* account's notification state, for the admin inspector.

    ``auth_user_id`` is the id from the request path rather than the caller's --
    the one place in this module where that is so. The handler's global
    ``auth_user.read`` grant is what authorizes it; nothing here re-derives it.

    The numbers are the account's own, not a global view: ``unread_count``
    composes the same audience clause their bell does, so an operator and the
    user are always looking at the same badge.
    """
    await _require_auth_user(session, auth_user_id)
    return await _admin_summary(session, auth_user_id=auth_user_id)


async def admin_update_user_preferences(
    session: Any,
    *,
    auth_user_id: int,
    discord_dm: dict[str, bool],
    staff_workspaces: Mapping[int, bool] | None = None,
    invite_workspaces: Mapping[int, bool] | None = None,
    tournament_news: bool | None = None,
) -> schemas.AdminUserNotificationsRead:
    """Flip another account's switches on their behalf, then answer as the read.

    Same partial-merge semantics as the self-service write it delegates to --
    an operator fixing one group must not silently re-assert the other two from
    a stale screen. The response is the full inspector payload so the screen
    that issued the write does not need a second round trip to refresh.
    """
    await _require_auth_user(session, auth_user_id)
    await update_preferences(
        session,
        auth_user_id=auth_user_id,
        discord_dm=discord_dm,
        staff_workspaces=staff_workspaces,
        invite_workspaces=invite_workspaces,
        tournament_news=tournament_news,
    )
    return await _admin_summary(session, auth_user_id=auth_user_id)
