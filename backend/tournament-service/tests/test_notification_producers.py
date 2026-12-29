"""The six mutations in tournament-service that append to somebody's inbox.

What is asserted throughout is the *observable* outcome: after the flow ran, a
``notification`` row exists (or does not), addressed to the right account, with
the snapshot the frontend renders. Never "the helper was called" -- a mock echo
would pass just as happily against a `notify()` that writes nothing.

The engine is in-memory SQLite behind a synchronous ``Session`` (no async SQLite
driver is installed), the shape ``test_scrim_recalculation_exclusion.py`` and
``test_notification_repository.py`` already use. Three things are patched, none
of them the behaviour under test:

* the two Redis-backed invite rate limiters (`assert_invite_attempt_allowed`,
  `assert_accept_attempt_allowed`) -- they meter, they do not decide anything a
  notification depends on;
* ``_assert_registration_open`` and ``_resolve_shape``, whose real
  implementations need the phase-schedule and roster-slot fixture graphs; the
  first is replaced by the *real* Tournament row the flow then snapshots, so the
  `tournament_name` in the payload still comes from the database;
* ``is_encounter_live`` / ``get_pick_ban_session`` for the map report, for the
  same reason.

The shim deliberately hides ``info``/``sync_session``: that is the handle the
realtime-staging factories look for, and without it they no-op, so these tests
exercise the notification write without dragging a ``workspace_event`` row and a
Redis publish into every assertion. The one exception is
``NotificationSignalListenerTests`` at the bottom, whose subject *is* the pair of
global ``Session`` listeners that drain ``Session.info`` after a commit or a
rollback -- it hands the real dict over and commits a real ``Session``.
"""

from __future__ import annotations

import sys
import warnings
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa
from sqlalchemy import event
from sqlalchemy.orm import Session, selectinload
from sqlalchemy.pool import StaticPool

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))

from shared import models  # noqa: E402
from shared.core import enums  # noqa: E402
from shared.core.social import SocialProvider, normalize_social_handle  # noqa: E402
from shared.domain.roster_shape import RosterShape  # noqa: E402
from shared.models.encounter.audit import EncounterResultAudit  # noqa: E402
from shared.models.encounter.encounter import Encounter  # noqa: E402
from shared.models.encounter.game import EncounterGame  # noqa: E402
from shared.models.encounter.room_event import EncounterRoomEvent  # noqa: E402
from shared.models.encounter.team import EncounterTeam  # noqa: E402
from shared.models.identity.rbac import (  # noqa: E402
    Permission,
    Role,
    UserPermissionDeny,
    role_permissions,
    user_roles,
)
from shared.models.platform.notification import Notification  # noqa: E402
from shared.testing import (
    create_sqlite_tables,  # noqa: E402
    install_postgres_type_shims,  # noqa: E402
)
from src.services.encounter import dispute_review  # noqa: E402
from src.services.registration import lifecycle as lifecycle_module  # noqa: E402
from src.services.registration import teams as teams_module  # noqa: E402
from src.services.registration.teams import invitee as invitee_module  # noqa: E402
from src.services.registration.teams import invites as invites_module  # noqa: E402
from src.services.tournament import events as events_module  # noqa: E402

install_postgres_type_shims()

TABLE_NAMES = (
    "notification",
    "event_outbox",
    "tournament.tournament",
    "tournament.flow_node_schedule",
    "tournament.team",
    "tournament.player",
    "encounter.encounter",
    "encounter.team",
    "encounter.game",
    "encounter.team_member",
    "encounter.scoring_rule",
    "encounter.room_event",
    "encounter.result_audit",
    "stats.match",
    "workspace",
    "players.user",
    # The game handle a DM names an invitee by (``person_names.account_display_name``).
    "players.social_account",
    "players.social_account_visibility",
    "workspace_member",
    "registration.registration",
    "registration.registration_entry",
    "tournament.flow_node",
    "registration.role",
    "catalog.role",
    "catalog.role_dimension",
    "registration.identity",
    "registration.form",
    "registration.team",
    "registration.team_invite",
    # RBAC, for the one producer that resolves its recipients from permissions
    # rather than from a roster (``encounter.dispute_review``).
    "auth.roles",
    "auth.permissions",
    "auth.role_permissions",
    "auth.user_roles",
    "auth.user_permission_deny",
)

WORKSPACE_ID = 1
TOURNAMENT_ID = 10
TOURNAMENT_NAME = "Autumn Cup"

CAPTAIN_AUTH = 501
INVITEE_AUTH = 502
OPPONENT_AUTH = 503
# Organizer-side accounts: one who can resolve a dispute, one whose grant is
# revoked by a deny row, and one who may only look at matches.
ORGANIZER_AUTH = 504
DENIED_AUTH = 505
SPECTATOR_AUTH = 506

DISPUTED_AT = datetime(2026, 1, 1, 18, tzinfo=UTC)

FIVE_STACK = RosterShape(entries=tuple({"tank": 1, "damage": 2, "support": 2}.items()))


class _AsyncSessionShim:
    """Async facade over a synchronous ``Session`` -- see the module docstring."""

    def __init__(self, session: Session) -> None:
        self._session = session
        # The shim's OWN scratch space, deliberately not the ``Session.info`` the
        # global ``before_flush``/``after_commit`` listeners drain. Producer code
        # that stages per-transaction state (the notification-signal recipients)
        # works normally against it, while the
        # realtime-staging factories write their builders into a dict nothing
        # reads -- so no ``workspace_event`` row and no Redis publish is dragged
        # into these tests.
        self.info: dict[Any, Any] = {}

    async def execute(self, statement, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003, ANN202
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return self._session.execute(statement, *args, **kwargs)

    async def scalar(self, statement, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003, ANN202
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return self._session.scalar(statement, *args, **kwargs)

    async def scalars(self, statement, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003, ANN202
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return self._session.scalars(statement, *args, **kwargs)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()

    async def rollback(self) -> None:
        self._session.rollback()

    async def refresh(self, obj, attribute_names=None, with_for_update=None) -> None:  # noqa: ANN001
        self._session.refresh(obj, attribute_names, with_for_update=with_for_update)

    async def get(self, entity, primary_key):  # noqa: ANN001, ANN202
        return self._session.get(entity, primary_key)

    def add(self, obj) -> None:  # noqa: ANN001
        self._session.add(obj)

    def __getattr__(self, name):  # noqa: ANN001, ANN204
        if name == "sync_session":
            # Hidden so ``info`` above is the one every producer reaches.
            raise AttributeError(name)
        return getattr(self._session, name)


@contextmanager
def _sqlite_creatable(tables: list[sa.Table]):
    """SQLite's parser rejects ``DEFERRABLE`` on a UNIQUE constraint, which the
    registration-identity table declares (positions are renumbered inside one
    flush). Create those constraints immediate here and restore the real
    Postgres DDL afterwards."""
    deferred = [
        constraint
        for table in tables
        for constraint in table.constraints
        if constraint.deferrable or constraint.initially
    ]
    saved = [(constraint.deferrable, constraint.initially) for constraint in deferred]
    for constraint in deferred:
        constraint.deferrable = constraint.initially = None
    try:
        yield
    finally:
        for constraint, (deferrable, initially) in zip(deferred, saved, strict=True):
            constraint.deferrable, constraint.initially = deferrable, initially


class _Fixture:
    """A throwaway in-memory database plus the row builders these flows need."""

    def __init__(self) -> None:
        metadata = models.Tournament.__table__.metadata
        tables = [metadata.tables[name] for name in TABLE_NAMES]
        self.engine = sa.create_engine(
            "sqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        with self.engine.begin() as conn:
            for schema in sorted({table.schema for table in tables if table.schema}):
                conn.exec_driver_sql(f"ATTACH DATABASE ':memory:' AS {schema}")
            with _sqlite_creatable(tables):
                create_sqlite_tables(conn, tables)
        self.session = Session(self.engine, expire_on_commit=False)
        self.shim = _AsyncSessionShim(self.session)
        self.tournament = models.Tournament(
            id=TOURNAMENT_ID,
            workspace_id=WORKSPACE_ID,
            name=TOURNAMENT_NAME,
            slug="autumn-cup",
            is_hidden=False,
            start_date=datetime(2026, 1, 1, tzinfo=UTC),
        )
        self.session.add(self.tournament)
        self.session.flush()
        self.node = models.FlowNode(
            tournament_id=TOURNAMENT_ID, kind="registration", name="Registration", status="open", config={}
        )
        self.session.add(self.node)
        self.session.flush()
        #: registration id -> its entry in ``node`` (what the lifecycle writes status and check-in on).
        self.entries: dict[int, models.RegistrationEntry] = {}

    def close(self) -> None:
        self.session.close()
        self.engine.dispose()

    # -- builders ---------------------------------------------------------

    def player(self, name: str, *, auth_user_id: int | None) -> models.WorkspaceMember:
        """A domain player plus their workspace membership.

        ``auth_user_id=None`` is a shadow player: a real competitor with no site
        account behind them, which every recipient resolution has to survive.
        """
        user = models.User(name=name, auth_user_id=auth_user_id)
        self.session.add(user)
        self.session.flush()
        member = models.WorkspaceMember(workspace_id=WORKSPACE_ID, player_id=user.id)
        self.session.add(member)
        self.session.flush()
        return member

    def registration(
        self,
        member: models.WorkspaceMember,
        *,
        battle_tag: str,
        status: str = "approved",
        team_id: int | None = None,
        slot_code: str | None = None,
    ) -> models.Registration:
        registration = models.Registration(
            tournament_id=TOURNAMENT_ID,
            workspace_member_id=member.id,
            identities=[
                models.RegistrationIdentity(
                    provider=SocialProvider.BATTLENET,
                    position=0,
                    handle=battle_tag,
                    handle_normalized=normalize_social_handle(SocialProvider.BATTLENET, battle_tag),
                )
            ],
            registration_team_id=team_id,
            team_slot_code=slot_code,
        )
        self.session.add(registration)
        self.session.flush()
        entry = models.RegistrationEntry(
            registration_node_id=self.node.id, registration_id=registration.id, status=status
        )
        self.session.add(entry)
        self.session.flush()
        self.entries[registration.id] = entry
        return registration

    def team(self, name: str) -> models.RegistrationTeam:
        team = models.RegistrationTeam(
            workspace_id=WORKSPACE_ID,
            tournament_id=TOURNAMENT_ID,
            registration_node_id=self.node.id,
            name=name,
            name_normalized=name.lower(),
            status=teams_module.TEAM_FORMING,
        )
        self.session.add(team)
        self.session.flush()
        return team

    def invite(
        self,
        team: models.RegistrationTeam,
        *,
        slot_code: str,
        target_auth_user_id: int | None,
    ) -> models.RegistrationTeamInvite:
        invite = models.RegistrationTeamInvite(
            team_id=team.id,
            slot_code=slot_code,
            is_substitute=False,
            target_auth_user_id=target_auth_user_id,
            state=teams_module.INVITE_PENDING,
            invited_by=CAPTAIN_AUTH,
        )
        self.session.add(invite)
        self.session.flush()
        return invite

    def staff(
        self,
        auth_user_id: int,
        *,
        role_name: str,
        grants: tuple[tuple[str, str], ...] = (("match", "result"),),
        deny: tuple[str, str] | None = None,
        workspace_id: int = WORKSPACE_ID,
    ) -> None:
        """An account holding ``role_name`` in ``workspace_id``.

        ``role_name`` is verbatim, because ``owner``/``admin`` grant by NAME --
        callers keep the other names distinct themselves (the roles table is
        unique on them). ``grants`` are the role's ``(resource, action)``
        permissions, empty for a role that grants by name alone; ``deny`` writes
        the per-user override that has to beat any of them.
        """
        role = Role(name=role_name, workspace_id=workspace_id)
        self.session.add(role)
        self.session.flush()
        for resource, action in grants:
            permission = Permission(name=f"{resource}:{action}:{role.id}", resource=resource, action=action)
            self.session.add(permission)
            self.session.flush()
            # ``created_at`` by hand: the association tables default it to the
            # server's ``now()``, which SQLite has no function for.
            self.session.execute(
                sa.insert(role_permissions).values(
                    role_id=role.id, permission_id=permission.id, created_at=datetime.now(UTC)
                )
            )
        self.session.execute(
            sa.insert(user_roles).values(user_id=auth_user_id, role_id=role.id, created_at=datetime.now(UTC))
        )
        if deny is not None:
            denied = Permission(name=f"deny:{deny[0]}:{deny[1]}:{auth_user_id}", resource=deny[0], action=deny[1])
            self.session.add(denied)
            self.session.flush()
            self.session.add(
                UserPermissionDeny(user_id=auth_user_id, permission_id=denied.id, workspace_id=workspace_id)
            )
        self.session.flush()

    # -- assertions -------------------------------------------------------

    def notifications(self, kind: str | None = None) -> list[Notification]:
        statement = sa.select(Notification).order_by(Notification.id)
        if kind is not None:
            statement = statement.where(Notification.kind == kind)
        return list(self.session.scalars(statement))


def _auth_user(auth_user_id: int, username: str) -> SimpleNamespace:
    """What the flows read off the identity: an id and a display handle."""
    return SimpleNamespace(id=auth_user_id, username=username)


class _ProducerTestCase(IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.fx = _Fixture()
        self.addCleanup(self.fx.close)


class TeamInviteReceivedTests(_ProducerTestCase):
    """``teams/invites.py:invite_member`` -- only a targeted invite has an addressee."""

    def setUp(self) -> None:
        super().setUp()
        self.team = self.fx.team("Vanguard")
        captain_member = self.fx.player("Cap", auth_user_id=CAPTAIN_AUTH)
        captain_registration = self.fx.registration(
            captain_member, battle_tag="Cap#1111", team_id=self.team.id, slot_code="tank"
        )
        self.team.captain_registration_id = captain_registration.id
        invitee_member = self.fx.player("Rook", auth_user_id=INVITEE_AUTH)
        self.invitee_registration = self.fx.registration(invitee_member, battle_tag="Rook#2222")
        self.fx.session.flush()

        limiter = patch.object(invites_module, "assert_invite_attempt_allowed", AsyncMock())
        limiter.start()
        self.addCleanup(limiter.stop)
        window = patch.object(
            teams_module.RegistrationTeamService,
            "_assert_registration_open",
            AsyncMock(return_value=self.fx.tournament),
        )
        window.start()
        self.addCleanup(window.stop)
        shape = patch.object(teams_module.RegistrationTeamService, "_resolve_shape", AsyncMock(return_value=FIVE_STACK))
        shape.start()
        self.addCleanup(shape.stop)

    async def test_targeted_invite_notifies_the_invitee(self) -> None:
        invite, raw_token = await teams_module.teams_service.invite_member(
            self.fx.shim,
            team_id=self.team.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
            slot_code="damage",
            target_registration_id=self.invitee_registration.id,
        )

        self.assertIsNone(raw_token)
        rows = self.fx.notifications()
        self.assertEqual(1, len(rows))
        self.assertEqual("team_invite.received", rows[0].kind)
        self.assertEqual(INVITEE_AUTH, rows[0].recipient_auth_user_id)
        self.assertEqual(CAPTAIN_AUTH, rows[0].actor_auth_user_id)
        self.assertEqual(
            {
                "team_id": self.team.id,
                "team_name": "Vanguard",
                "tournament_id": TOURNAMENT_ID,
                "tournament_name": TOURNAMENT_NAME,
                "slot_code": "damage",
                "is_substitute": False,
                "invite_id": invite.id,
            },
            rows[0].payload_json,
        )

    async def test_link_invite_notifies_nobody(self) -> None:
        """A shareable token has no addressee -- there is nobody's inbox to write to."""
        _invite, raw_token = await teams_module.teams_service.invite_member(
            self.fx.shim,
            team_id=self.team.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
            slot_code="damage",
        )

        self.assertIsNotNone(raw_token)
        self.assertEqual([], self.fx.notifications())


class TeamInviteAnsweredTests(_ProducerTestCase):
    """``accept_invite`` / ``decline_invite`` -- the captain is the one waiting."""

    def setUp(self) -> None:
        super().setUp()
        self.team = self.fx.team("Vanguard")
        captain_member = self.fx.player("Cap", auth_user_id=CAPTAIN_AUTH)
        captain_registration = self.fx.registration(
            captain_member, battle_tag="Cap#1111", team_id=self.team.id, slot_code="tank"
        )
        self.team.captain_registration_id = captain_registration.id
        invitee_member = self.fx.player("Rook", auth_user_id=INVITEE_AUTH)
        # An existing free-agent registration: accepting attaches it to the team
        # rather than running the whole public-registration write path.
        self.invitee_registration = self.fx.registration(invitee_member, battle_tag="Rook#2222")
        self.invite = self.fx.invite(self.team, slot_code="damage", target_auth_user_id=INVITEE_AUTH)
        self.fx.session.flush()

        limiter = patch.object(invitee_module, "assert_accept_attempt_allowed", AsyncMock())
        limiter.start()
        self.addCleanup(limiter.stop)
        window = patch.object(
            teams_module.RegistrationTeamService,
            "_assert_registration_open",
            AsyncMock(return_value=self.fx.tournament),
        )
        window.start()
        self.addCleanup(window.stop)
        shape = patch.object(teams_module.RegistrationTeamService, "_resolve_shape", AsyncMock(return_value=FIVE_STACK))
        shape.start()
        self.addCleanup(shape.stop)

    async def test_accept_notifies_the_captain(self) -> None:
        # ``registration`` is optional on an accept: an invitee who already
        # registered is attaching, and the service ignores anything sent here.
        await teams_module.teams_service.accept_invite(
            self.fx.shim,
            auth_user=_auth_user(INVITEE_AUTH, "rook"),
            body=None,
            invite_id=self.invite.id,
        )

        rows = self.fx.notifications()
        self.assertEqual(1, len(rows))
        self.assertEqual("team_invite.answered", rows[0].kind)
        self.assertEqual(CAPTAIN_AUTH, rows[0].recipient_auth_user_id)
        self.assertEqual(
            {
                "team_id": self.team.id,
                "team_name": "Vanguard",
                "tournament_id": self.team.tournament_id,
                "invite_id": self.invite.id,
                "answer": "accepted",
                # The game's name for them, without the ``#tag``: a DM has no room to mute it.
                "responder_name": "Rook",
            },
            rows[0].payload_json,
        )

    async def test_decline_notifies_the_captain(self) -> None:
        await teams_module.teams_service.decline_invite(
            self.fx.shim,
            auth_user=_auth_user(INVITEE_AUTH, "rook"),
            invite_id=self.invite.id,
        )

        rows = self.fx.notifications()
        self.assertEqual(1, len(rows))
        self.assertEqual("team_invite.answered", rows[0].kind)
        self.assertEqual(CAPTAIN_AUTH, rows[0].recipient_auth_user_id)
        self.assertEqual("declined", rows[0].payload_json["answer"])
        self.assertEqual("Rook", rows[0].payload_json["responder_name"])

    async def test_a_verified_game_account_names_the_responder(self) -> None:
        """A proven account outranks the handle the registration recorded (docs/users-identity.md §3.6)."""
        user_id = self.fx.session.scalar(sa.select(models.User.id).where(models.User.auth_user_id == INVITEE_AUTH))
        account = models.SocialAccount(
            user_id=user_id, provider="battlenet", username="RookMain#9", is_verified=True, is_primary=True
        )
        self.fx.session.add(account)
        self.fx.session.flush()
        self.fx.session.add(models.SocialAccountVisibility(account_id=account.id, workspace_id=None))
        self.fx.session.flush()

        await teams_module.teams_service.decline_invite(
            self.fx.shim,
            auth_user=_auth_user(INVITEE_AUTH, "rook"),
            invite_id=self.invite.id,
        )

        self.assertEqual("RookMain", self.fx.notifications()[0].payload_json["responder_name"])


class RegistrationDecisionTests(_ProducerTestCase):
    """``events.py`` -- the registrant learns their entry was decided."""

    def setUp(self) -> None:
        super().setUp()
        member = self.fx.player("Rook", auth_user_id=INVITEE_AUTH)
        self.registration = self.fx.registration(member, battle_tag="Rook#2222", status="pending")
        self.fx.session.flush()

    async def test_approve_notifies_the_player(self) -> None:
        self.fx.entries[self.registration.id].status = "approved"
        await events_module.enqueue_registration_approved(
            self.fx.shim, self.registration, registration_node_id=self.fx.node.id
        )
        await self.fx.shim.commit()

        rows = self.fx.notifications()
        self.assertEqual(1, len(rows))
        self.assertEqual("registration.approved", rows[0].kind)
        self.assertEqual(INVITEE_AUTH, rows[0].recipient_auth_user_id)
        self.assertEqual(
            {
                "tournament_id": TOURNAMENT_ID,
                "tournament_name": TOURNAMENT_NAME,
                "registration_id": self.registration.id,
                "registration_node_id": self.fx.node.id,
                # No "node_name": a single-node tournament carries the default node name, which must not be printed.
            },
            rows[0].payload_json,
        )

    async def test_decisions_name_the_node_when_the_tournament_has_several_intakes(self) -> None:
        second = models.FlowNode(
            tournament_id=TOURNAMENT_ID, kind="registration", name="Day 2", status="open", config={}
        )
        self.fx.session.add(second)
        self.fx.session.flush()
        self.fx.node.name = "Day 1"

        await events_module.notify_registration_rejected(
            self.fx.shim, self.registration, registration_node_id=second.id
        )
        await self.fx.shim.commit()

        payload = self.fx.notifications()[0].payload_json
        self.assertEqual((second.id, "Day 2"), (payload["registration_node_id"], payload["node_name"]))

    async def test_reject_notifies_the_player(self) -> None:
        self.fx.entries[self.registration.id].status = "rejected"
        await events_module.notify_registration_rejected(
            self.fx.shim, self.registration, registration_node_id=self.fx.node.id
        )
        await self.fx.shim.commit()

        rows = self.fx.notifications()
        self.assertEqual(1, len(rows))
        self.assertEqual("registration.rejected", rows[0].kind)
        self.assertEqual(INVITEE_AUTH, rows[0].recipient_auth_user_id)

    async def test_shadow_player_without_auth_user_is_skipped(self) -> None:
        """No account behind the player: no inbox, no exception, and the decision
        itself still goes through."""
        shadow_member = self.fx.player("Ghost", auth_user_id=None)
        shadow_registration = self.fx.registration(shadow_member, battle_tag="Ghost#3333", status="pending")
        self.fx.entries[shadow_registration.id].status = "approved"

        await events_module.enqueue_registration_approved(
            self.fx.shim, shadow_registration, registration_node_id=self.fx.node.id
        )
        await self.fx.shim.commit()

        self.assertEqual([], self.fx.notifications())
        self.assertEqual(
            "approved",
            self.fx.session.scalar(
                sa.select(models.RegistrationEntry.status).where(
                    models.RegistrationEntry.registration_id == shadow_registration.id
                )
            ),
        )


class DisputedReportTests(_ProducerTestCase):
    """The two disputes a contradiction reaches: the per-game claim
    (``map_report``) and the series report (``captain``).

    They are driven at the notifier, not through the whole claim: whether two
    claims disagree, and when the organizers' delay runs out, is the subject of
    ``test_encounter_result_flows.py``. What is asserted here is who is told,
    and what the row says.
    """

    def setUp(self) -> None:
        super().setUp()
        home_captain = self.fx.player("Cap", auth_user_id=CAPTAIN_AUTH)
        away_captain = self.fx.player("Rival", auth_user_id=OPPONENT_AUTH)
        home = models.Team(
            name="Vanguard",
            balancer_name="Vanguard",
            tournament_id=TOURNAMENT_ID,
            captain_id=home_captain.player_id,
        )
        away = models.Team(
            name="Rearguard",
            balancer_name="Rearguard",
            tournament_id=TOURNAMENT_ID,
            captain_id=away_captain.player_id,
        )
        self.fx.session.add_all([home, away])
        self.fx.session.flush()
        self.encounter = Encounter(
            workspace_id=WORKSPACE_ID,
            discipline="overwatch",
            tournament_id=TOURNAMENT_ID,
            scoring_rule_id=1,
            name="Vanguard vs Rearguard",
            slot_count=2,
            best_of=3,
        )
        self.fx.session.add(self.encounter)
        self.fx.session.flush()
        self.seats = [
            EncounterTeam(
                encounter_id=self.encounter.id,
                tournament_id=TOURNAMENT_ID,
                slot=slot,
                team_id=team.id,
                name=team.name,
                created_at=DISPUTED_AT,
            )
            for slot, team in enumerate((home, away), 1)
        ]
        self.fx.session.add_all(self.seats)
        self.game = EncounterGame(
            encounter_id=self.encounter.id,
            position=1,
            map_id=77,
            state=enums.EncounterGameState.DISPUTED,
        )
        self.fx.session.add(self.game)
        self.fx.session.flush()

    async def _dispute(self) -> None:
        """A game dispute the captains are told of at once and leave open past the organizers' delay."""
        await dispute_review.notify_captains(
            self.fx.shim,
            self.encounter,
            game=self.game,
            seats=self.seats,
            actor_auth_user_id=CAPTAIN_AUTH,
        )
        self.fx.session.add(
            EncounterRoomEvent(
                encounter_id=self.encounter.id,
                action="game_disputed",
                source="system",
                data={"position": 1, "game_id": self.game.id},
                created_at=DISPUTED_AT,
            )
        )
        await self._page_organizers()

    async def _page_organizers(self) -> None:
        self.fx.session.flush()
        await dispute_review.page_organizers(self.fx.shim, DISPUTED_AT + dispute_review.ORGANIZER_DELAY)

    async def test_disputed_game_claim_notifies_both_captains(self) -> None:
        await self._dispute()

        rows = self.fx.notifications("encounter.report_disputed")
        self.assertEqual({CAPTAIN_AUTH, OPPONENT_AUTH}, {row.recipient_auth_user_id for row in rows})
        self.assertEqual(
            {
                "encounter_id": self.encounter.id,
                "tournament_id": TOURNAMENT_ID,
                "game_id": self.game.id,
                "position": 1,
                "map_id": 77,
            },
            rows[0].payload_json,
        )

    async def test_the_dispute_also_pages_the_organizers_who_can_end_it(self) -> None:
        """Captains can only re-report; somebody with ``match.result`` has to decide.

        The three negatives are the whole point of resolving recipients from RBAC
        rather than from "is an admin": a revoked grant, a read-only grant and a
        grant in the wrong workspace are each a person who must NOT be paged.
        """
        self.fx.staff(ORGANIZER_AUTH, role_name="referee")
        self.fx.staff(DENIED_AUTH, role_name="referee-suspended", deny=("match", "result"))
        self.fx.staff(SPECTATOR_AUTH, role_name="observer", grants=(("match", "read"),))
        self.fx.staff(INVITEE_AUTH, role_name="referee-elsewhere", workspace_id=WORKSPACE_ID + 1)

        await self._dispute()

        rows = self.fx.notifications("encounter.dispute_review")
        self.assertEqual([ORGANIZER_AUTH], [row.recipient_auth_user_id for row in rows])
        self.assertEqual(
            {
                "encounter_id": self.encounter.id,
                "tournament_id": TOURNAMENT_ID,
                "game_id": self.game.id,
                "position": 1,
                "team_names": ["Vanguard", "Rearguard"],
            },
            rows[0].payload_json,
        )
        self.assertEqual(f"game:{self.game.id}", rows[0].dedupe_key)

    async def test_an_owner_role_grants_without_carrying_a_permission_row(self) -> None:
        """``owner``/``admin`` grant by name -- the query's outer join exists so
        that a role with no permissions at all still reaches its holder."""
        self.fx.staff(ORGANIZER_AUTH, role_name="owner", grants=())

        await self._dispute()

        self.assertEqual(
            [ORGANIZER_AUTH],
            [row.recipient_auth_user_id for row in self.fx.notifications("encounter.dispute_review")],
        )

    async def test_an_organizer_who_captains_is_told_once_as_a_captain(self) -> None:
        """The same human in both roles would otherwise read the same event twice,
        in two voices, from one inbox."""
        self.fx.staff(CAPTAIN_AUTH, role_name="playing-referee")

        await self._dispute()

        self.assertEqual([], self.fx.notifications("encounter.dispute_review"))
        self.assertEqual(
            {CAPTAIN_AUTH, OPPONENT_AUTH},
            {row.recipient_auth_user_id for row in self.fx.notifications("encounter.report_disputed")},
        )

    async def test_a_series_level_dispute_pages_the_same_organizers(self) -> None:
        """The other half of the contract: two FINAL scores that disagree.

        ``position`` is the ``0`` sentinel there -- what the inbox's ICU
        ``plural`` selects the series wording on -- and the dedupe key names the
        series rather than a game.
        """
        self.fx.staff(ORGANIZER_AUTH, role_name="referee")

        self.game.state = enums.EncounterGameState.PLANNED
        self.encounter.result_status = enums.EncounterResultStatus.DISPUTED
        self.fx.session.add(
            EncounterResultAudit(
                encounter_id=self.encounter.id,
                result_version=1,
                snapshot_scope="encounter",
                action=enums.EncounterResultAuditAction.AUTO_DISPUTE,
                from_result_status=enums.EncounterResultStatus.PENDING_CONFIRMATION,
                to_result_status=enums.EncounterResultStatus.DISPUTED,
                before={},
                after={},
                source="series_claim",
                created_at=DISPUTED_AT,
            )
        )
        self.fx.session.add_all(
            EncounterRoomEvent(
                encounter_id=self.encounter.id,
                encounter_team_id=seat.id,
                action="series_reported",
                source="captain",
                data={"games_played": 3},
                created_at=DISPUTED_AT,
            )
            for seat in self.seats
        )
        await self._page_organizers()

        rows = self.fx.notifications("encounter.dispute_review")
        self.assertEqual([ORGANIZER_AUTH], [row.recipient_auth_user_id for row in rows])
        self.assertEqual(f"series:{self.encounter.id}", rows[0].dedupe_key)
        self.assertEqual(
            {
                "encounter_id": self.encounter.id,
                "tournament_id": TOURNAMENT_ID,
                "position": 0,
                "team_names": ["Vanguard", "Rearguard"],
            },
            rows[0].payload_json,
        )


class RegistrationDecisionQueryBudgetTests(_ProducerTestCase):
    """The two snapshot reads must not be re-issued when the flow already holds
    the rows, and must not scale with the size of a batch.

    Both claims are invisible to a "the notification was created" assertion --
    the rows come out identical either way -- so this counts the statements the
    engine actually sees, matching selected columns by lineage rather than by SQL
    text.

    The admin review paths reach the producer with a registration loaded by
    ``get_registration_by_id``, whose options already eager-load ``tournament``
    and ``workspace_member.player``: re-reading either is pure waste.
    ``bulk_approve_registrations`` reaches it with bare registrations, one batch
    for ONE tournament: a per-row name read there would be an N+1 that grows with the
    batch. Five registrations rather than two, so a per-row read is unmistakable
    -- this reads 1 where the N+1 reads 5.

    The fixture's own tournament is expunged first; production callers of the
    bulk path do not hold it, and leaving it in the identity map would make the
    count zero for reasons the code under test does not own.
    """

    def setUp(self) -> None:
        super().setUp()
        self.fx.session.expunge(self.fx.tournament)
        self.statements: list[object] = []
        event.listen(self.fx.engine, "before_execute", self._record)
        self.addCleanup(event.remove, self.fx.engine, "before_execute", self._record)

    def _record(self, _conn, clauseelement, _multiparams, _params, _execution_options) -> None:  # noqa: ANN001
        self.statements.append(clauseelement)

    def _reads_of(self, column) -> int:  # noqa: ANN001
        """Statements projecting ``column``, matched on the column object's
        lineage rather than on SQL text (an ORM-annotated column is not the same
        object as the table's)."""
        return sum(
            1
            for statement in self.statements
            if isinstance(statement, sa.Select)
            and any(selected.shares_lineage(column) for selected in statement.selected_columns)
        )

    def _tournament_name_reads(self) -> int:
        return self._reads_of(models.Tournament.__table__.c.name)

    async def _approve_batch(self, size: int) -> int:
        registration_ids = []
        for index in range(size):
            member = self.fx.player(f"Player{index}", auth_user_id=700 + index)
            registration_ids.append(self.fx.registration(member, battle_tag=f"Player{index}#1000", status="pending").id)
        self.fx.session.flush()
        self.statements.clear()
        approved, _skipped = await lifecycle_module.lifecycle_service.bulk_approve_registrations(
            self.fx.shim, self.fx.node.id, registration_ids, reviewed_by=None
        )
        self.assertEqual(size, approved)
        return self._tournament_name_reads()

    async def test_bulk_approval_reads_the_tournament_name_once_per_batch(self) -> None:
        self.assertEqual(1, await self._approve_batch(5))

    async def test_every_registration_in_the_batch_is_still_notified(self) -> None:
        """The budget above must not be bought by dropping notifications."""
        await self._approve_batch(5)
        self.assertEqual(5, len(self.fx.notifications("registration.approved")))

    async def test_an_eager_loaded_registration_re_reads_neither_snapshot(self) -> None:
        member = self.fx.player("Loaded", auth_user_id=800)
        registration_id = self.fx.registration(member, battle_tag="Loaded#4000", status="pending").id
        self.fx.session.flush()
        self.fx.session.expire_all()
        registration = self.fx.session.scalar(
            sa.select(models.Registration)
            .where(models.Registration.id == registration_id)
            .options(
                selectinload(models.Registration.tournament),
                selectinload(models.Registration.workspace_member).selectinload(models.WorkspaceMember.player),
            )
        )
        self.fx.entries[registration_id].status = "approved"
        self.statements.clear()

        await events_module.enqueue_registration_approved(
            self.fx.shim, registration, registration_node_id=self.fx.node.id
        )
        await self.fx.shim.commit()

        self.assertEqual(0, self._tournament_name_reads())
        self.assertEqual(0, self._reads_of(models.User.__table__.c.auth_user_id))
        row = self.fx.notifications("registration.approved")[0]
        self.assertEqual(800, row.recipient_auth_user_id)
        self.assertEqual(TOURNAMENT_NAME, row.payload_json["tournament_name"])


class _RecordingRedis:
    """The realtime Redis, minus the socket: records what was published."""

    def __init__(self) -> None:
        self.published: list[tuple[str, str]] = []

    async def publish(self, channel: str, payload: str) -> None:
        self.published.append((channel, payload))


class _CommittingSessionShim(_AsyncSessionShim):
    """The same async facade, sharing the real ``Session.info``.

    The base shim hides ``info`` on purpose (see the module docstring). The two
    listeners under test below are registered on ``Session`` and drain exactly
    that dict, so this is the one place that has to hand it over.
    """

    def __init__(self, session: Session) -> None:
        super().__init__(session)
        self.info = session.info


MATE_AUTH = 504


class TeamRosterOutcomeTests(_ProducerTestCase):
    """Kick, reject and disband must write inbox rows *before* the roster is
    withdrawn — `_roster_members` hides withdrawn players, so notifying
    afterwards is a silent no-op.
    """

    def setUp(self) -> None:
        super().setUp()
        self.team = self.fx.team("Vanguard")
        captain_member = self.fx.player("Cap", auth_user_id=CAPTAIN_AUTH)
        captain_registration = self.fx.registration(
            captain_member, battle_tag="Cap#1111", team_id=self.team.id, slot_code="tank"
        )
        self.team.captain_registration_id = captain_registration.id
        mate_member = self.fx.player("Mate", auth_user_id=MATE_AUTH)
        self.mate_registration = self.fx.registration(
            mate_member, battle_tag="Mate#2222", team_id=self.team.id, slot_code="damage"
        )
        self.fx.session.flush()

        window = patch.object(
            teams_module.RegistrationTeamService,
            "_assert_registration_open",
            AsyncMock(return_value=self.fx.tournament),
        )
        window.start()
        self.addCleanup(window.stop)
        shape = patch.object(teams_module.RegistrationTeamService, "_resolve_shape", AsyncMock(return_value=FIVE_STACK))
        shape.start()
        self.addCleanup(shape.stop)

    async def test_kick_notifies_the_removed_player(self) -> None:
        await teams_module.teams_service.kick_member(
            self.fx.shim,
            team_id=self.team.id,
            registration_id=self.mate_registration.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
        )
        rows = self.fx.notifications("team.kicked")
        self.assertEqual(1, len(rows))
        self.assertEqual(MATE_AUTH, rows[0].recipient_auth_user_id)
        self.assertEqual("Vanguard", rows[0].payload_json["team_name"])

    async def test_disband_notifies_every_member(self) -> None:
        await teams_module.teams_service.disband_team(
            self.fx.shim,
            team_id=self.team.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
        )
        rows = self.fx.notifications("team.disbanded")
        self.assertEqual({CAPTAIN_AUTH, MATE_AUTH}, {row.recipient_auth_user_id for row in rows})

    async def test_reject_notifies_every_member_with_the_reason(self) -> None:
        await teams_module.teams_service.reject_team(
            self.fx.shim,
            tournament_id=TOURNAMENT_ID,
            team_id=self.team.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
            reason="  Duplicate roster \n",
        )
        rows = self.fx.notifications("team.rejected")
        self.assertEqual({CAPTAIN_AUTH, MATE_AUTH}, {row.recipient_auth_user_id for row in rows})
        self.assertEqual("Duplicate roster", rows[0].payload_json["reason"])
        self.fx.session.expire_all()
        rejected = self.fx.session.get(models.RegistrationTeam, self.team.id)
        self.assertEqual("Duplicate roster", rejected.rejection_reason)
        entries = list(self.fx.session.scalars(sa.select(models.RegistrationEntry)))
        members = list(self.fx.session.scalars(sa.select(models.Registration)))
        self.assertEqual({"approved"}, {entry.status for entry in entries})
        self.assertTrue(all(member.registration_team_id is None for member in members))
        self.assertTrue(all(member.team_slot_code is None for member in members))
        self.assertTrue(not any(entry.is_substitute for entry in entries))
        for account, expected in ((None, []), (MATE_AUTH, []), (CAPTAIN_AUTH, [self.team.id])):
            visible = await teams_module.teams_service.list_teams(
                self.fx.shim,
                tournament_id=TOURNAMENT_ID,
                registration_node_id=self.fx.node.id,
                include_terminal_for_auth_user_id=account,
            )
            self.assertEqual(expected, [team.id for team in visible])
        self.assertTrue(await teams_module.teams_service.is_team_staff(self.fx.shim, rejected, CAPTAIN_AUTH))

    async def test_explicit_withdrawal_retains_the_rejected_team_link_and_revokes_offers(self) -> None:
        invite = self.fx.invite(self.team, slot_code="support", target_auth_user_id=INVITEE_AUTH)
        await teams_module.teams_service.reject_team(
            self.fx.shim,
            tournament_id=TOURNAMENT_ID,
            team_id=self.team.id,
            auth_user=_auth_user(CAPTAIN_AUTH, "cap"),
            reason="Ineligible roster",
            withdraw_members=True,
        )
        self.fx.session.expire_all()
        members = list(self.fx.session.scalars(sa.select(models.Registration)))
        self.assertEqual(
            {"withdrawn"}, {entry.status for entry in self.fx.session.scalars(sa.select(models.RegistrationEntry))}
        )
        self.assertEqual({self.team.id}, {member.registration_team_id for member in members})
        self.assertEqual(teams_module.INVITE_REVOKED, invite.state)


class TargetedInviteAvailabilityTests(_ProducerTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.window = models.FlowNodeSchedule(
            node_id=self.fx.node.id, phase="open", starts_at=datetime.now(UTC) - timedelta(days=1)
        )
        self.fx.session.add(self.window)
        self.fx.node.config = {"max_substitutes": 1}
        shape = patch.object(
            teams_module.RegistrationTeamService,
            "_resolve_shape",
            AsyncMock(return_value=RosterShape(entries=tuple({"tank": 1, "damage": 1}.items()))),
        )
        shape.start()
        self.addCleanup(shape.stop)
        self.team = self.fx.team("Complete")
        self.team.status = teams_module.TEAM_COMPLETE
        captain = self.fx.player("Cap", auth_user_id=CAPTAIN_AUTH)
        self.fx.registration(captain, battle_tag="Cap#1111", team_id=self.team.id, slot_code="tank")
        self.offer = self.fx.invite(self.team, slot_code="tank", target_auth_user_id=INVITEE_AUTH)
        self.offer.is_substitute = True
        self.fx.session.flush()

    async def _offers(self) -> list[int]:
        self.fx.session.flush()
        offers = await teams_module.teams_service.list_my_invites(
            self.fx.shim,
            tournament_id=TOURNAMENT_ID,
            registration_node_id=self.fx.node.id,
            auth_user=_auth_user(INVITEE_AUTH, "invitee"),
        )
        return [offer.invite_id for offer in offers]

    async def test_complete_team_bench_offer_is_visible_until_unavailable(self) -> None:
        self.assertEqual([self.offer.id], await self._offers())
        unavailable = (
            (self.team, "roster_locked_at", datetime.now(UTC)),
            (self.team, "exported_team_id", 999),
            (self.team, "status", teams_module.TEAM_REJECTED),
            (self.team, "status", teams_module.TEAM_DISBANDED),
            (self.team, "deleted_at", datetime.now(UTC)),
            (self.offer, "state", teams_module.INVITE_REVOKED),
            (self.offer, "expires_at", datetime.now(UTC) - timedelta(days=1)),
            (self.offer, "target_auth_user_id", OPPONENT_AUTH),
            (self.offer, "target_auth_user_id", None),
            (self.offer, "is_substitute", False),
            (self.window, "ends_at", datetime.now(UTC) - timedelta(hours=1)),
        )
        for row, attribute, value in unavailable:
            original = getattr(row, attribute)
            with self.subTest(attribute=attribute, value=value):
                setattr(row, attribute, value)
                self.assertEqual([], await self._offers())
            setattr(row, attribute, original)
        substitute = self.fx.player("Bench", auth_user_id=OPPONENT_AUTH)
        registration = self.fx.registration(substitute, battle_tag="Bench#3333", team_id=self.team.id, slot_code="tank")
        self.fx.entries[registration.id].is_substitute = True
        self.assertEqual([], await self._offers())

    async def test_terminal_recipient_registration_hides_the_offer(self) -> None:
        invitee = self.fx.player("Invitee", auth_user_id=INVITEE_AUTH)
        self.fx.registration(invitee, battle_tag="Invitee#2222", status="withdrawn")
        self.assertEqual([], await self._offers())
