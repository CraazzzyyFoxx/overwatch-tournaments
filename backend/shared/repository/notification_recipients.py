"""Who a tournament lifecycle notification is addressed to.

The competitor reads answer the same question -- "which site accounts are
behind these domain rows" -- and all walk the same chain:
``workspace_member -> players.user -> auth_user_id``. That chain is why they are
joins rather than ``BaseRepository`` CRUD, and why they live together: a shadow
player (a real competitor with no site account behind their ``players.user``
row) has no inbox, so ``auth_user_id IS NULL`` drops them here instead of every
caller remembering to skip them.

``workspace_staff_auth_user_ids`` is the other side of the same page -- the
organizers rather than the players -- and starts from ``auth.user`` directly,
because staff hold RBAC roles, not rosters. So does ``superuser_auth_user_ids``.

Ids only, never rows: the notifier needs recipients, and selecting the
registration/player rows would drag their whole identity graph into a write
transaction that is about to commit.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.chrono import tournament_chrono_key
from shared.core.enums import MixStatus, TournamentStatus

# Association tables, not mapped classes: the membership edges carry no
# behaviour, and ``models`` exports only the entities.
from shared.models.identity.rbac import role_permissions, user_roles
from shared.services.registration_window import sign_up_open_clause
from shared.services.tournament.visibility import visible_tournaments_predicate

__all__ = ("NotificationRecipientRepository",)

#: A registration entry that takes no part; ``banned`` is a refusal too (it needs the ``reject`` permission).
_OUT_STATUSES = ("withdrawn", "rejected", "banned")

#: How long somebody who played counts as a player of that community and that game.
_PLAYED_WITHIN = timedelta(days=365)


class NotificationRecipientRepository:
    """Recipient lookups for the tournament lifecycle notifier."""

    async def check_in_pending_auth_user_ids(self, session: AsyncSession, registration_node_id: int) -> list[int]:
        """Accounts that still owe this registration node a check-in.

        An approved, live, not-yet-checked-in entry -- telling somebody to
        check in when they already have, or when their entry was never
        accepted, is the notification nobody reads the next one after.
        """
        query = (
            sa.select(models.User.auth_user_id)
            .select_from(models.RegistrationEntry)
            .join(models.Registration, models.Registration.id == models.RegistrationEntry.registration_id)
            .join(
                models.WorkspaceMember,
                models.WorkspaceMember.id == models.Registration.workspace_member_id,
            )
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                models.RegistrationEntry.registration_node_id == registration_node_id,
                models.RegistrationEntry.status == "approved",
                models.RegistrationEntry.deleted_at.is_(None),
                models.Registration.deleted_at.is_(None),
                models.RegistrationEntry.checked_in.is_(False),
                models.User.auth_user_id.is_not(None),
            )
            .distinct()
        )
        result = await session.scalars(query)
        return [int(value) for value in result.all()]

    async def approved_auth_user_ids(self, session: AsyncSession, tournament_id: int) -> list[int]:
        """Accounts whose registration is approved at any registration node of the tournament."""
        entry = models.RegistrationEntry
        query = (
            sa.select(models.User.auth_user_id)
            .select_from(models.Registration)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Registration.workspace_member_id)
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                models.Registration.tournament_id == tournament_id,
                models.Registration.deleted_at.is_(None),
                models.Registration.entries.any(sa.and_(entry.status == "approved", entry.deleted_at.is_(None))),
                models.User.auth_user_id.is_not(None),
            )
            .distinct()
        )
        return [int(value) for value in (await session.scalars(query)).all()]

    async def mix_roster_auth_user_ids(
        self, session: AsyncSession, custom_game_id: int, *, signed_up_by: datetime
    ) -> list[int]:
        """Accounts on a mix's roster since ``signed_up_by`` or earlier, the bench and whoever stepped away included; not
        whoever was removed from the community since."""
        row = models.CustomGamePlayer
        query = (
            sa.select(models.User.auth_user_id)
            .select_from(row)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == row.workspace_member_id)
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                row.custom_game_id == custom_game_id,
                row.created_at <= signed_up_by,
                models.WorkspaceMember.removed_at.is_(None),
                models.User.auth_user_id.is_not(None),
            )
            .distinct()
        )
        return [int(value) for value in (await session.scalars(query)).all()]

    async def mix_still_starts(
        self, session: AsyncSession, auth_user_id: int, *, custom_game_id: int, starts_at: datetime
    ) -> bool:
        """Whether a reminder of this start is still true for this account: the mix is open, begins at that time and has
        not yet, and they are on its roster and in its community."""
        game, player, member = models.CustomGame, models.CustomGamePlayer, models.WorkspaceMember
        return starts_at > datetime.now(UTC) and await session.scalar(
            sa.select(
                sa.exists().where(
                    game.id == custom_game_id,
                    game.starts_at == starts_at,
                    game.status.in_((MixStatus.DRAFT, MixStatus.BALANCED)),
                    player.custom_game_id == game.id,
                    member.id == player.workspace_member_id,
                    member.removed_at.is_(None),
                    models.User.id == member.player_id,
                    models.User.auth_user_id == auth_user_id,
                )
            )
        )

    async def reserve_auth_user_ids(
        self, session: AsyncSession, registration_node_id: int, *, checked_in_only: bool
    ) -> list[int]:
        """Accounts approved at this registration node (and checked in, when it holds a check-in) that are on no team
        of the tournament."""
        registration, entry = models.Registration, models.RegistrationEntry
        query = (
            sa.select(models.User.auth_user_id)
            .select_from(entry)
            .join(registration, registration.id == entry.registration_id)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == registration.workspace_member_id)
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                entry.registration_node_id == registration_node_id,
                entry.status == "approved",
                entry.deleted_at.is_(None),
                registration.deleted_at.is_(None),
                models.User.auth_user_id.is_not(None),
                ~sa.exists().where(
                    models.Player.tournament_id == registration.tournament_id,
                    models.Player.workspace_member_id == registration.workspace_member_id,
                ),
            )
            .distinct()
        )
        if checked_in_only:
            query = query.where(entry.checked_in.is_(True))
        return [int(value) for value in (await session.scalars(query)).all()]

    async def out_of_tournament(self, session: AsyncSession, tournament_ids: Collection[int]) -> set[tuple[int, int]]:
        """``(tournament_id, auth_user_id)`` of whoever signed up and is out again: none of their entries stands.

        Leaving or being refused after the teams were formed does not touch the roster, so a reminder to the roster
        has to ask. Somebody an organizer rostered without a registration is not here.
        """
        registration, entry = models.Registration, models.RegistrationEntry
        query = (
            sa.select(registration.tournament_id, models.User.auth_user_id)
            .join(entry, entry.registration_id == registration.id)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == registration.workspace_member_id)
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                registration.tournament_id.in_(tournament_ids),
                registration.deleted_at.is_(None),
                entry.deleted_at.is_(None),
                models.User.auth_user_id.is_not(None),
            )
            .group_by(registration.tournament_id, models.User.auth_user_id)
            .having(sa.func.bool_and(entry.status.in_(_OUT_STATUSES)))
        )
        return {(int(tournament_id), int(account)) for tournament_id, account in (await session.execute(query)).all()}

    async def registration_opened_auth_user_ids(
        self, session: AsyncSession, *, tournament_id: int, workspace_id: int, discipline: str | None
    ) -> dict[int, tuple[bool, bool]]:
        """Active accounts to tell that the tournament takes registrations -> ``(played_here, asked)``: whether they
        played in its workspace, and whether they asked to hear of tournaments (``tournament_news``; never without a
        ``discipline``: nobody asked to hear of an unverified community).

        They are who played there in the last year, the workspace's members and, with a ``discipline``, who played that
        game anywhere in the last year and everybody who asked. Not whoever has a registration in this tournament
        already, a withdrawn or refused one included, nor whoever may not register there
        (``registration.self_register`` is denied to them).
        """
        played, member, player = _played().subquery("played"), models.WorkspaceMember, models.User
        preference = models.NotificationPreference
        here = played.c.workspace_id == workspace_id
        reasons = [
            sa.select(player.auth_user_id, here.label("played_here"))
            .join(played, played.c.player_id == player.id)
            .where(here if discipline is None else sa.or_(here, played.c.discipline == discipline)),
            sa.select(player.auth_user_id, sa.false())
            .join(member, member.player_id == player.id)
            .where(member.workspace_id == workspace_id, member.removed_at.is_(None), member.observed_only.is_(False)),
        ]
        if discipline is not None:
            # By account: somebody who only signed in has no player yet.
            reasons.append(sa.select(preference.auth_user_id, sa.false()).where(preference.tournament_news))
        people = sa.union_all(*reasons).subquery("people")
        registered = sa.select(player.auth_user_id).where(
            player.auth_user_id.is_not(None),
            player.id.in_(_registered_player_ids().where(models.Registration.tournament_id == tournament_id)),
        )
        deny, permission = models.UserPermissionDeny, models.Permission
        denied = (
            sa.select(deny.id)
            .join(permission, permission.id == deny.permission_id)
            .where(
                deny.user_id == models.AuthUser.id,
                permission.resource == "registration",
                permission.action == "self_register",
                sa.or_(deny.workspace_id.is_(None), deny.workspace_id == workspace_id),
            )
        )
        query = (
            sa.select(
                models.AuthUser.id,
                sa.func.bool_or(people.c.played_here),
                sa.false()
                if discipline is None
                else sa.func.coalesce(sa.func.bool_or(preference.tournament_news), sa.false()),
            )
            .select_from(people)
            .join(models.AuthUser, models.AuthUser.id == people.c.auth_user_id)
            .outerjoin(preference, preference.auth_user_id == models.AuthUser.id)
            .where(models.AuthUser.is_active.is_(True), models.AuthUser.id.not_in(registered), ~denied.exists())
            .group_by(models.AuthUser.id)
        )
        return {
            int(account): (played_here, asked) for account, played_here, asked in (await session.execute(query)).all()
        }

    async def can_still_sign_up(self, session: AsyncSession, auth_user_id: int, *, registration_node_id: int) -> bool:
        """Whether an invitation into this registration node is still worth sending to this account: sign-up is open,
        the tournament is public and running, and they have no registration in it."""
        tournament, node = models.Tournament, models.FlowNode
        registered = _registered_player_ids().where(
            models.Registration.tournament_id == tournament.id,
            models.WorkspaceMember.player_id.in_(
                sa.select(models.User.id).where(models.User.auth_user_id == auth_user_id)
            ),
        )
        query = (
            sa.select(node.id)
            .join(tournament, tournament.id == node.tournament_id)
            .where(
                node.id == registration_node_id,
                sign_up_open_clause(),
                visible_tournaments_predicate(None),
                tournament.status != TournamentStatus.ARCHIVED,
                ~registered.exists(),
            )
        )
        return await session.scalar(query) is not None

    async def told(self, session: AsyncSession, *, kind: str, dedupe_key: str) -> dict[int, dict[str, Any]]:
        """Account -> the payload of the personal row it already has for this event."""
        row = models.Notification
        query = sa.select(row.recipient_auth_user_id, row.payload_json).where(
            row.kind == kind, row.dedupe_key == dedupe_key, row.audience == "user"
        )
        return {int(account): payload for account, payload in (await session.execute(query)).all()}

    async def was_told(
        self, session: AsyncSession, notification_id: int, *, auth_user_id: int, kind: str, dedupe_key: str
    ) -> bool:
        """Whether this very row is this account's own news of this event."""
        # A number no bigint holds names no row, and the database would refuse it with an error of its own.
        if abs(notification_id) >= 2**63:
            return False
        row = models.Notification
        query = sa.select(row.id).where(
            row.id == notification_id,
            row.recipient_auth_user_id == auth_user_id,
            row.audience == "user",
            row.kind == kind,
            row.dedupe_key == dedupe_key,
        )
        return await session.scalar(query) is not None

    async def invite_workspaces(
        self, session: AsyncSession, auth_user_id: int, *, also: Collection[int]
    ) -> list[tuple[int, str]]:
        """``(workspace_id, name)`` of every workspace this account played in within the last year, and of ``also``
        where they still exist. Sorted by name for a stable list."""
        played = _played().subquery("played")
        mine = (
            sa.select(played.c.workspace_id)
            .join(models.User, models.User.id == played.c.player_id)
            .where(models.User.auth_user_id == auth_user_id)
        )
        workspace = models.Workspace
        query = (
            sa.select(workspace.id, workspace.name)
            .where(sa.or_(workspace.id.in_(mine), workspace.id.in_(also)))
            .order_by(workspace.name, workspace.id)
        )
        return [(int(workspace_id), name) for workspace_id, name in (await session.execute(query)).all()]

    async def superuser_auth_user_ids(self, session: AsyncSession) -> list[int]:
        account = models.AuthUser
        query = sa.select(account.id).where(account.is_superuser.is_(True), account.is_active.is_(True))
        return [int(value) for value in (await session.scalars(query)).all()]

    async def team_roster_auth_user_ids(self, session: AsyncSession, team_ids: Sequence[int]) -> dict[int, list[int]]:
        """Accounts on each of these tournament team rosters, keyed by team id.

        Takes a sequence so every team of a batch of encounters costs one query
        rather than one per team; substitutes are included, since a match time
        is news to whoever might play it. A team with no account behind any
        roster row is absent.
        """
        if not team_ids:
            return {}
        query = (
            sa.select(models.Player.team_id, models.User.auth_user_id)
            .select_from(models.Player)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .join(models.User, models.User.id == models.WorkspaceMember.player_id)
            .where(
                models.Player.team_id.in_(tuple(team_ids)),
                models.User.auth_user_id.is_not(None),
            )
            .distinct()
        )
        by_team: dict[int, list[int]] = {}
        for team_id, auth_user_id in (await session.execute(query)).all():
            by_team.setdefault(int(team_id), []).append(int(auth_user_id))
        return by_team

    async def workspace_staff_auth_user_ids(
        self,
        session: AsyncSession,
        workspace_id: int,
        resource: str,
        action: str,
    ) -> list[int]:
        """Accounts that may act on ``(resource, action)`` inside this workspace.

        A set-based mirror of the WORKSPACE branch of
        ``AuthUser.has_workspace_permission`` (``shared/models/identity/auth_user.py``):
        a role scoped to this workspace that is ``owner``/``admin``, or that
        carries a permission matching ``(resource|*, action|*)`` or the
        ``admin:*`` wildcard; minus an explicit ``UserPermissionDeny`` on that
        exact pair, global or for this workspace. Asking the Python predicate
        instead would mean hydrating every account with its whole role graph.

        Global admins and superusers are deliberately absent: they pass that
        predicate for EVERY workspace, so including them here would page the
        platform operators about every tournament on the site. The organizers of
        the workspace that owns the rows are the ones who can act on them.
        """
        query = (
            _staff_grants(resource, action, user_roles.c.user_id)
            .where(models.Role.workspace_id == workspace_id)
            .distinct()
        )
        result = await session.scalars(query)
        return [int(value) for value in result.all()]

    async def staff_workspaces(
        self,
        session: AsyncSession,
        auth_user_id: int,
        resource: str,
        action: str,
    ) -> list[tuple[int, str]]:
        """``(workspace_id, name)`` for every workspace where this account is staff.

        The other direction of ``workspace_staff_auth_user_ids``, over the same
        predicate, so the settings page offers a switch exactly where that read
        would page this account. Sorted by name for a stable list.
        """
        query = (
            _staff_grants(resource, action, models.Workspace.id, models.Workspace.name)
            .join(models.Workspace, models.Workspace.id == models.Role.workspace_id)
            .where(user_roles.c.user_id == auth_user_id)
            .distinct()
            .order_by(models.Workspace.name, models.Workspace.id)
        )
        result = await session.execute(query)
        return [(int(workspace_id), name) for workspace_id, name in result.all()]


def _registered_player_ids() -> sa.Select:
    """Players with a live registration, a withdrawn or refused one included; the caller names the tournament."""
    member, registration, entry = models.WorkspaceMember, models.Registration, models.RegistrationEntry
    return (
        sa.select(member.player_id)
        .join(registration, registration.workspace_member_id == member.id)
        .where(registration.deleted_at.is_(None), registration.entries.any(entry.deleted_at.is_(None)))
    )


def _played() -> sa.CompoundSelect:
    """``(workspace_id, discipline, player_id)`` of everybody who played in the last year, repeats included.

    A tournament counts once it has started and only while anybody may see it: a roster seat, or a place in the
    personal table of an individual Swiss, whose teams have no roster. A mix counts by its recorded rounds, so signing
    up for one, or sitting it out, is not playing.
    """
    tournament, member, encounter = models.Tournament, models.WorkspaceMember, models.Encounter
    seat = models.CustomGameRoundMember
    since = sa.func.now() - _PLAYED_WITHIN
    started, ended, _id = tournament_chrono_key()

    def tournaments(roster: type[models.Player] | type[models.PlayerStanding]) -> sa.Select:
        return (
            sa.select(tournament.workspace_id, tournament.discipline, member.player_id)
            .join(roster, roster.tournament_id == tournament.id)
            .join(member, member.id == roster.workspace_member_id)
            .where(started <= sa.func.now(), ended >= since, visible_tournaments_predicate(None))
        )

    return sa.union_all(
        tournaments(models.Player),
        tournaments(models.PlayerStanding),
        sa.select(encounter.workspace_id, encounter.discipline, member.player_id)
        .join(seat, seat.encounter_id == encounter.id)
        .join(member, member.id == seat.workspace_member_id)
        .where(seat.busy.is_(False), encounter.created_at >= since),
    )


def _staff_grants(resource: str, action: str, *columns: Any) -> sa.Select:
    """``columns`` over the ``user_roles ⋈ role`` rows granting ``(resource, action)``
    in the role's own workspace.

    Shared by both directions of the staff lookup; the caller pins either the
    workspace or the account. ``select_from`` is explicit because the selected
    columns need not come from the leftmost table.
    """
    permission_grants = sa.or_(
        sa.and_(
            models.Permission.resource.in_((resource, "*")),
            models.Permission.action.in_((action, "*")),
        ),
        # ``is_workspace_admin``'s wildcard: ``admin:*`` is admin-equivalent
        # without naming a resource.
        sa.and_(models.Permission.resource == "admin", models.Permission.action == "*"),
    )
    denied = (
        sa.select(models.UserPermissionDeny.user_id)
        .join(models.Permission, models.Permission.id == models.UserPermissionDeny.permission_id)
        .where(
            models.UserPermissionDeny.user_id == user_roles.c.user_id,
            # No wildcard expansion on the deny side -- a deny row removes
            # exactly the pair it names, which is what the model documents.
            models.Permission.resource == resource,
            models.Permission.action == action,
            sa.or_(
                models.UserPermissionDeny.workspace_id.is_(None),
                models.UserPermissionDeny.workspace_id == models.Role.workspace_id,
            ),
        )
        .correlate(user_roles, models.Role)
    )
    return (
        sa.select(*columns)
        .select_from(user_roles)
        .join(models.Role, models.Role.id == user_roles.c.role_id)
        # Outer: an ``owner``/``admin`` role grants without carrying a single
        # permission row, and an inner join would drop exactly those people.
        .outerjoin(role_permissions, role_permissions.c.role_id == models.Role.id)
        .outerjoin(models.Permission, models.Permission.id == role_permissions.c.permission_id)
        .where(
            models.Role.workspace_id.is_not(None),
            sa.or_(models.Role.name.in_(("owner", "admin")), permission_grants),
            ~sa.exists(denied),
        )
    )
