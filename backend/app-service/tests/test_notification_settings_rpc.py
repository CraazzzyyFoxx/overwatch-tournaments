"""Behavioural pins for the three notification settings surfaces.

All three are "who may change what": the personal DM switches are self-service
and may only ever edit the caller's own row, the workspace delivery config
decides which Discord channel the bot is made to speak in -- which is why a
channel outside the workspace's own verified guild has to be refused rather
than stored -- and the admin account inspector is the one place where an
operator reads and edits *somebody else's* switches, on a global grant and a
path id.

A real database behind the sync-``Session`` facade: the answers are rows and
effective values, and a mocked session would agree with a flow that stores the
wrong one. The switches run on the test Postgres, because their save is one
JSONB merge there; the workspace config on SQLite with the Postgres type shims,
like the sibling notification suites.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import MagicMock, patch
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cashews import cache  # noqa: E402

from shared.core.errors import BaseAPIException  # noqa: E402
from shared.models.division_grid.division_grid import (  # noqa: E402
    DivisionGrid,
    DivisionGridVersion,
    WorkspaceDivisionGridDefault,
)
from shared.models.identity.auth_user import AuthUser  # noqa: E402
from shared.models.identity.oauth import OAuthConnection  # noqa: E402
from shared.models.identity.rbac import Permission, Role, role_permissions, user_roles  # noqa: E402
from shared.models.identity.user import User  # noqa: E402
from shared.models.platform.discord_message import DiscordMessage  # noqa: E402
from shared.models.platform.notification import (  # noqa: E402
    Notification,
    NotificationPreference,
    NotificationWorkspaceConfig,
)
from shared.models.platform.outbox import EventOutbox  # noqa: E402
from shared.models.tenancy.workspace import Workspace, WorkspaceMember  # noqa: E402
from shared.models.tournament.team import Player, Team  # noqa: E402
from shared.models.tournament.tournament import Tournament  # noqa: E402
from shared.services.discord_client import DiscordClient  # noqa: E402
from shared.services.discord_errors import DiscordUnavailable  # noqa: E402
from shared.services.discord_messages import DM_CLOSED_ERROR  # noqa: E402
from shared.services.notifications import NOTIFICATION_GROUPS  # noqa: E402
from shared.testing import create_test_async_engine, install_postgres_type_shims  # noqa: E402
from shared.testing.db import ensure_test_postgres, postgres_psycopg_url  # noqa: E402
from src import schemas  # noqa: E402
from src.rpc import notifications as notifications_rpc  # noqa: E402
from src.rpc import notifications_admin as notifications_admin_rpc  # noqa: E402
from src.rpc import workspaces as workspaces_rpc  # noqa: E402
from src.services import notifications as notification_service  # noqa: E402

install_postgres_type_shims()

TABLES = (
    NotificationWorkspaceConfig.__table__,
    Workspace.__table__,
    WorkspaceDivisionGridDefault.__table__,
    DivisionGrid.__table__,
    DivisionGridVersion.__table__,
)

#: Far above what a sequence reaches in the shared test database, so no real row has these ids.
_FAR = 2 * 10**9
ALICE = _FAR + 100
WORKSPACE = 7
GUILD = "111111111111111111"
CHANNEL = "222222222222222222"

PAST = datetime.now(UTC) - timedelta(hours=1)

_ALICE = {"user_id": ALICE, "username": "alice", "is_active": True, "is_superuser": False}
_OWNER = {
    **_ALICE,
    "workspaces": [{"workspace_id": WORKSPACE, "rbac_roles": ["owner"], "rbac_permissions": []}],
}
_OUTSIDER = {"user_id": 3, "username": "mallory", "is_active": True, "is_superuser": False, "workspaces": []}

# The admin inspector's cast: the account being looked at, an operator who may
# only read and one who may also write. Both grants are global — this surface
# has no workspace to scope them to.
TARGET = _FAR + 200
READER = _FAR + 201
EDITOR = _FAR + 202
DISCORD_TARGET = "424242424242424242"
DISCORD_STRANGER = "999999999999999999"

_READER = {
    "user_id": READER,
    "username": "reader",
    "is_active": True,
    "is_superuser": False,
    "permissions": [{"resource": "auth_user", "action": "read"}],
    "workspaces": [],
}
_EDITOR = {
    **_READER,
    "user_id": EDITOR,
    "username": "editor",
    "permissions": [
        {"resource": "auth_user", "action": "read"},
        {"resource": "auth_user", "action": "update"},
    ],
}


_NEWER_GROUPS = {"favorites": False, "invites": True, "platform": True}


class _AsyncSessionShim:
    def __init__(self, session: Session) -> None:
        self._session = session

    async def execute(self, statement: Any) -> Any:
        return self._session.execute(statement)

    async def scalar(self, statement: Any) -> Any:
        return self._session.scalar(statement)

    def add(self, instance: Any) -> None:
        self._session.add(instance)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()


class _SessionMaker:
    def __init__(self, shim: _AsyncSessionShim) -> None:
        self._shim = shim

    def __call__(self) -> _SessionMaker:
        return self

    async def __aenter__(self) -> _AsyncSessionShim:
        return self._shim

    async def __aexit__(self, *exc: object) -> bool:
        return False


class _SettingsCase(IsolatedAsyncioTestCase):
    """A session + captured subscribers for all three RPC modules."""

    def open_session(self) -> Session:
        engine = sa.create_engine(
            "sqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(engine.dispose)
        with engine.begin() as conn:
            for schema in sorted({table.schema for table in TABLES if table.schema}):
                conn.exec_driver_sql(f"ATTACH DATABASE ':memory:' AS {schema}")
            for table in TABLES:
                table.create(conn)
        return Session(engine)

    def setUp(self) -> None:
        self.session = self.open_session()
        self.addCleanup(self.session.close)

        maker = _SessionMaker(_AsyncSessionShim(self.session))
        self.handlers: dict[str, Any] = {}
        broker = MagicMock()
        broker.subscriber = self._capture
        notifications_rpc.register(broker, MagicMock())
        notifications_admin_rpc.register(broker, MagicMock())
        workspaces_rpc.register(broker, MagicMock())
        for module in (notifications_rpc, notifications_admin_rpc, workspaces_rpc):
            original = module._SF
            module._SF = maker
            self.addCleanup(setattr, module, "_SF", original)

    def _capture(self, subject: str, *args: Any, **kwargs: Any):
        def decorator(fn):
            self.handlers[subject] = fn
            return fn

        return decorator

    async def call(self, subject: str, data: dict[str, Any]) -> dict[str, Any]:
        return await self.handlers[subject](data, MagicMock())


class _PostgresCase(_SettingsCase):
    """The same on the test Postgres, in one transaction that is rolled back; ``ALICE`` and both operators exist."""

    def open_session(self) -> Session:
        ensure_test_postgres()
        engine = sa.create_engine(postgres_psycopg_url())
        self.addCleanup(engine.dispose)
        connection = engine.connect()
        self.addCleanup(connection.close)
        session = Session(connection, join_transaction_mode="create_savepoint")
        self.addCleanup(connection.begin().rollback)
        session.add_all(
            AuthUser(id=auth_user_id, email=f"settings{auth_user_id}@example.test", username=f"settings{auth_user_id}")
            for auth_user_id in (ALICE, READER, EDITOR)
        )
        session.flush()
        return session


class PreferencesRpcTests(_PostgresCase):
    def link_discord(self) -> None:
        self.session.add(
            OAuthConnection(
                auth_user_id=ALICE,
                provider="discord",
                provider_user_id="424242424242424242",
                username="alice",
            )
        )
        self.session.flush()

    def stored(self) -> dict[str, bool] | None:
        self.session.expire_all()
        row = self.session.get(NotificationPreference, ALICE)
        return dict(row.discord_dm) if row is not None else None

    async def test_the_caller_must_be_authenticated(self) -> None:
        """Preferences are per person; without an identity there is no row."""
        for subject in ("rpc.app.notification_preferences_get", "rpc.app.notification_preferences_update"):
            answer = await self.call(subject, {"payload": {"discord_dm": {"team": False}}})

            self.assertFalse(answer["ok"], subject)
            self.assertEqual(answer["error"]["code"], "unauthorized", subject)

    async def test_an_untouched_account_reads_every_groups_default(self) -> None:
        """Defaults are computed, not stored: a new group needs no backfill."""
        answer = await self.call("rpc.app.notification_preferences_get", {"identity": _ALICE})

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(answer["data"]["discord_dm"], {**dict.fromkeys(NOTIFICATION_GROUPS, True), "favorites": False})
        self.assertFalse(answer["data"]["discord_linked"])
        self.assertIsNone(self.stored())

    async def test_a_linked_account_is_reported_as_linked(self) -> None:
        """The switches deliver nothing without a Discord account to DM."""
        self.link_discord()

        answer = await self.call("rpc.app.notification_preferences_get", {"identity": _ALICE})

        self.assertTrue(answer["data"]["discord_linked"])

    async def test_an_edit_is_partial_and_answers_with_the_effect(self) -> None:
        """Two edits in a row must not let the second re-assert the first.

        The stored row holds only what was changed, so the response has to be
        the *effective* map -- what the user will actually receive.
        """
        first = await self.call(
            "rpc.app.notification_preferences_update",
            {"identity": _ALICE, "payload": {"discord_dm": {"matches": False}}},
        )
        second = await self.call(
            "rpc.app.notification_preferences_update",
            {"identity": _ALICE, "payload": {"discord_dm": {"team": False}}},
        )

        self.assertTrue(first["ok"], first)
        self.assertEqual(
            first["data"]["discord_dm"],
            {"tournament": True, "matches": False, "team": True, "staff": True, **_NEWER_GROUPS},
        )
        self.assertTrue(second["ok"], second)
        self.assertEqual(
            second["data"]["discord_dm"],
            {"tournament": True, "matches": False, "team": False, "staff": True, **_NEWER_GROUPS},
        )
        self.assertEqual(self.stored(), {"matches": False, "team": False})

    async def test_an_unknown_group_is_rejected(self) -> None:
        """A typo'd group would otherwise be stored and silently do nothing."""
        answer = await self.call(
            "rpc.app.notification_preferences_update",
            {"identity": _ALICE, "payload": {"discord_dm": {"tournaments": False}}},
        )

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "unprocessable")

    def test_the_response_shape_names_every_group(self) -> None:
        """``NotificationDmGroups`` is hand-written for OpenAPI; keep it honest."""
        self.assertEqual(set(schemas.NotificationDmGroups.model_fields), set(NOTIFICATION_GROUPS))
        self.assertEqual(set(schemas.NotificationDmGroupsUpdate.model_fields), set(NOTIFICATION_GROUPS))

    async def test_tournament_news_is_off_until_asked_for_and_can_be_taken_back(self) -> None:
        async def save(**payload: Any) -> dict[str, Any]:
            answer = await self.call(
                "rpc.app.notification_preferences_update", {"identity": _ALICE, "payload": payload}
            )
            self.assertTrue(answer["ok"], answer)
            return answer["data"]

        async def read() -> bool:
            answer = await self.call("rpc.app.notification_preferences_get", {"identity": _ALICE})
            return answer["data"]["tournament_news"]

        self.assertFalse(await read())
        # A switch of something else leaves it alone, in both states.
        self.assertFalse((await save(discord_dm={"invites": False}))["tournament_news"])

        on = await save(tournament_news=True)
        self.assertTrue(on["tournament_news"])
        self.assertTrue(on["discord_dm"]["invites"], "the DMs that carry it are back on")
        self.assertTrue((await save(discord_dm={"team": False}))["tournament_news"])
        self.assertTrue(await read())

        quiet = await save(tournament_news=True, discord_dm={"invites": False})
        self.assertEqual((True, False), (quiet["tournament_news"], quiet["discord_dm"]["invites"]))

        self.assertFalse((await save(tournament_news=False))["tournament_news"])
        self.assertFalse(await read())
        self.assertEqual({"invites": False, "team": False}, self.stored())

        admin = await self.call(
            "rpc.app.admin_user_notification_preferences_update",
            {"identity": _EDITOR, "id": ALICE, "payload": {"tournament_news": True}},
        )
        self.assertTrue(admin["data"]["tournament_news"])
        self.assertTrue(await read())

    def make_staff(self, workspace_id: int, name: str, *, organizer: bool = True) -> None:
        """Alice holds a role in a new workspace: an organizer one (``match.result``) or a bare one."""
        workspace_id += _FAR
        self.session.add(Workspace(id=workspace_id, slug=f"ws{workspace_id}", name=name))
        self.session.add(Role(id=workspace_id, name=f"role-{workspace_id}", workspace_id=workspace_id))
        self.session.flush()
        # Association ``created_at`` defaults to ``now()``, which SQLite lacks.
        if organizer:
            self.session.add(
                Permission(id=workspace_id, name=f"match:result:{workspace_id}", resource="match", action="result")
            )
            self.session.flush()
            self.session.execute(
                sa.insert(role_permissions).values(role_id=workspace_id, permission_id=workspace_id, created_at=PAST)
            )
        self.session.execute(sa.insert(user_roles).values(user_id=ALICE, role_id=workspace_id, created_at=PAST))

    async def test_staff_workspaces_are_listed_and_switch_one_at_a_time(self) -> None:
        """A per-workspace switch is partial like a group, and only exists where Alice is staff."""
        self.make_staff(1, "Beta")
        self.make_staff(2, "Alpha")
        # A role without the organizer permission is not staff: no switch for it.
        self.make_staff(3, "Gamma", organizer=False)

        answer = await self.call(
            "rpc.app.notification_preferences_update",
            {"identity": _ALICE, "payload": {"staff_workspaces": {str(_FAR + 1): False}}},
        )

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(
            answer["data"]["staff_workspaces"],
            [
                {"workspace_id": _FAR + 2, "name": "Alpha", "enabled": True},
                {"workspace_id": _FAR + 1, "name": "Beta", "enabled": False},
            ],
        )
        self.assertEqual(self.stored(), {"staff_workspaces": {str(_FAR + 1): False}})

        await self.call(
            "rpc.app.notification_preferences_update",
            {
                "identity": _ALICE,
                "payload": {"discord_dm": {"team": False}, "staff_workspaces": {str(_FAR + 2): False}},
            },
        )
        self.assertEqual(
            self.stored(), {"team": False, "staff_workspaces": {str(_FAR + 1): False, str(_FAR + 2): False}}
        )

    async def test_a_workspace_alice_is_not_staff_in_is_rejected(self) -> None:
        """Otherwise the row collects switches that can never do anything."""
        self.make_staff(3, "Gamma", organizer=False)

        answer = await self.call(
            "rpc.app.notification_preferences_update",
            {"identity": _ALICE, "payload": {"staff_workspaces": {str(_FAR + 3): False}}},
        )

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "unprocessable")
        self.assertIsNone(self.stored())

    def played_in(self, workspace_id: int, name: str, *, days_ago: int = 30) -> int:
        """Alice sat on a tournament team of a new workspace ``days_ago`` days ago."""
        workspace_id += _FAR
        ended = datetime.now(UTC) - timedelta(days=days_ago)
        if self.session.get(User, _FAR) is None:
            self.session.add(User(id=_FAR, name=f"settings{_FAR}", auth_user_id=ALICE))
        self.session.add(Workspace(id=workspace_id, slug=f"ws{workspace_id}", name=name))
        self.session.flush()
        self.session.add(WorkspaceMember(id=workspace_id, workspace_id=workspace_id, player_id=_FAR))
        self.session.add(
            Tournament(
                id=workspace_id, workspace_id=workspace_id, name="Cup", slug=f"cup{workspace_id}", start_date=ended
            )
        )
        self.session.flush()
        self.session.add(Team(id=workspace_id, tournament_id=workspace_id, name="T", balancer_name="T"))
        self.session.flush()
        self.session.add(
            Player(name="P", tournament_id=workspace_id, team_id=workspace_id, workspace_member_id=workspace_id)
        )
        self.session.flush()
        return workspace_id

    async def test_invites_are_switched_per_community_she_played_in(self) -> None:
        """Listed: where she played in the last year, and what she muted, played there or not."""
        beta, alpha = self.played_in(1, "Beta"), self.played_in(2, "Alpha")
        old = self.played_in(3, "Long ago", days_ago=400)

        def switch(workspace_id: int, name: str, enabled: bool) -> dict[str, Any]:
            return {"workspace_id": workspace_id, "name": name, "enabled": enabled}

        async def save(**switches: bool) -> dict[str, Any]:
            return await self.call(
                "rpc.app.notification_preferences_update",
                {"identity": _ALICE, "payload": {"invite_workspaces": switches}},
            )

        read = await self.call("rpc.app.notification_preferences_get", {"identity": _ALICE})
        self.assertEqual([switch(alpha, "Alpha", True), switch(beta, "Beta", True)], read["data"]["invite_workspaces"])

        await save(**{str(beta): False})
        # The button under an invite from last year still works.
        muted = await save(**{str(old): False})
        self.assertEqual(
            [switch(alpha, "Alpha", True), switch(beta, "Beta", False), switch(old, "Long ago", False)],
            muted["data"]["invite_workspaces"],
        )
        self.assertEqual({"invite_workspaces": {str(beta): False, str(old): False}}, self.stored())

        unknown = await save(**{str(alpha): False, str(_FAR + 9): False})
        self.assertEqual("unprocessable", unknown["error"]["code"])
        self.assertEqual("workspace_not_found", unknown["error"]["details"]["fields"][0]["code"])
        self.assertEqual({"invite_workspaces": {str(beta): False, str(old): False}}, self.stored())

        admin = await self.call(
            "rpc.app.admin_user_notification_preferences_update",
            {"identity": _EDITOR, "id": ALICE, "payload": {"invite_workspaces": {str(beta): True}}},
        )
        self.assertEqual(
            [switch(alpha, "Alpha", True), switch(beta, "Beta", True), switch(old, "Long ago", False)],
            admin["data"]["invite_workspaces"],
        )


def _dm(target: str, status: str, **values: Any) -> DiscordMessage:
    """A DM an hour ago; a failed one was refused for closed DMs unless ``error`` says else."""
    values.setdefault("notification_id", 7)
    values.setdefault("created_at", PAST)
    values.setdefault("error", DM_CLOSED_ERROR if status == "failed" else None)
    return DiscordMessage(
        channel="discord_dm",
        target=target,
        subject=f"notification:{values['notification_id']}",
        slot="dm",
        kind="check_in.opened",
        payload_json={"tournament_id": 3},
        status=status,
        **values,
    )


class DiscordDmRpcTests(_PostgresCase):
    """Whether the bot can write to the caller, and the check that sends the refused message again."""

    def setUp(self) -> None:
        super().setUp()
        self.session.add(
            OAuthConnection(auth_user_id=ALICE, provider="discord", provider_user_id=DISCORD_TARGET, username="alice")
        )
        self.session.flush()

    def notice(self, recipient: int = ALICE, **values: Any) -> int:
        """A personal notification, still worth a DM unless ``values`` say else."""
        row = Notification(
            kind="check_in.opened",
            audience="user",
            recipient_auth_user_id=recipient,
            payload_json={"tournament_id": 3},
            published_at=PAST,
            **values,
        )
        self.session.add(row)
        self.session.flush()
        return row.id

    def sent(self, *rows: DiscordMessage) -> None:
        for row in rows:
            self.session.add(row)
            self.session.flush()

    async def state(self) -> str:
        answer = await self.call("rpc.app.notification_discord_dm_get", {"identity": _ALICE})
        self.assertTrue(answer["ok"], answer)
        return answer["data"]["state"]

    async def check(self) -> dict[str, Any]:
        return await self.call("rpc.app.notification_discord_dm_check", {"identity": _ALICE})

    async def test_the_last_answer_of_discord_is_the_state(self) -> None:
        now = datetime.now(UTC)
        later = PAST + timedelta(minutes=1)
        cases = {
            "nothing sent": ("ok", ()),
            "refused": ("blocked", (("posted", PAST), ("failed", later))),
            "delivered since": ("ok", (("failed", PAST), ("posted", later))),
            "on its way since": ("checking", (("failed", PAST), ("pending", now))),
            "dropped by the broker since": ("blocked", (("failed", PAST), ("pending", later))),
            "on its way, never refused": ("ok", (("posted", PAST), ("pending", now))),
        }
        for name, (expected, rows) in cases.items():
            with self.subTest(name):
                self.sent(*(_dm(DISCORD_TARGET, status, created_at=at) for status, at in rows))
                self.assertEqual(expected, await self.state())
                self.session.execute(sa.delete(DiscordMessage).where(DiscordMessage.target == DISCORD_TARGET))

    async def test_a_failure_for_another_reason_leaves_the_state_as_it_was(self) -> None:
        """A resend an outage ate is no delivery: the hint stays and the missed message can be sent again."""
        missed = self.notice()
        for before, expected in (("failed", "blocked"), ("posted", "ok")):
            with self.subTest(before):
                self.sent(
                    _dm(DISCORD_TARGET, before, notification_id=missed),
                    _dm(
                        DISCORD_TARGET,
                        "failed",
                        error="Discord refused the DM: HTTP 503",
                        created_at=PAST + timedelta(minutes=1),
                    ),
                )
                self.assertEqual(expected, await self.state())
                if expected == "blocked":
                    self.assertEqual("checking", (await self.check())["data"]["state"])
                self.session.execute(sa.delete(DiscordMessage).where(DiscordMessage.target == DISCORD_TARGET))

    async def test_neither_another_failure_nor_somebody_elses_counts(self) -> None:
        self.sent(_dm(DISCORD_TARGET, "failed", error="nothing to render"), _dm(DISCORD_STRANGER, "failed"))
        self.assertEqual("ok", await self.state())
        self.assertEqual("conflict", (await self.check())["error"]["code"])

    async def test_a_check_sends_the_refused_message_again(self) -> None:
        missed = self.notice()
        self.sent(_dm(DISCORD_TARGET, "failed", notification_id=missed, dedupe_key=f"notification:{missed}"))
        answer = await self.check()
        self.assertEqual({"state": "checking", "can_check": False}, answer.get("data"), answer)

        row = self.session.scalars(
            sa.select(DiscordMessage).where(DiscordMessage.target == DISCORD_TARGET).order_by(DiscordMessage.id.desc())
        ).first()
        self.assertEqual(
            ("pending", None, f"notification:{missed}", "dm", "check_in.opened", missed, {"tournament_id": 3}),
            (row.status, row.dedupe_key, row.subject, row.slot, row.kind, row.notification_id, row.payload_json),
        )
        commands = self.session.scalars(
            sa.select(EventOutbox.payload_json).where(
                EventOutbox.payload_json["message_ref"].as_string() == str(row.id)
            )
        ).all()
        self.assertEqual(["send"], [command["action"] for command in commands])

        self.assertEqual("checking", await self.state())
        self.assertEqual("rate_limited", (await self.check())["error"]["code"])

    async def test_a_check_put_off_is_still_the_check_under_newer_messages(self) -> None:
        """Neither an invitation waiting its turn nor a message that failed on its own takes the answer over."""
        now = datetime.now(UTC)
        invitation = _dm(DISCORD_TARGET, "pending", dedupe_key="notification:9", created_at=now - timedelta(minutes=2))
        invitation.kind = "registration.invite"
        self.sent(
            _dm(DISCORD_TARGET, "failed", notification_id=self.notice()),
            _dm(DISCORD_TARGET, "pending", updated_at=now + timedelta(minutes=5)),
            invitation,
        )
        self.assertEqual("checking", await self.state())
        self.assertEqual("conflict", (await self.check())["error"]["code"])

        self.sent(_dm(DISCORD_TARGET, "failed", error="nothing to render"))
        self.assertEqual("checking", await self.state())
        self.assertEqual("conflict", (await self.check())["error"]["code"])

    async def test_a_check_sends_the_newest_message_still_worth_sending(self) -> None:
        """Retired by an organizer, or about somebody else's account that had this Discord: neither is sent again."""
        delivered, missed = self.notice(), self.notice()
        retired, foreign = self.notice(expires_at=PAST), self.notice(READER)
        self.sent(
            _dm(DISCORD_TARGET, "failed", notification_id=delivered),
            _dm(DISCORD_TARGET, "posted", notification_id=delivered),
            *(_dm(DISCORD_TARGET, "failed", notification_id=notice) for notice in (missed, retired, foreign)),
        )

        async def read() -> dict[str, Any]:
            return (await self.call("rpc.app.notification_discord_dm_get", {"identity": _ALICE}))["data"]

        self.assertEqual({"state": "blocked", "can_check": True}, await read())
        self.assertTrue((await self.check())["ok"])
        resent = self.session.scalar(sa.select(DiscordMessage).order_by(DiscordMessage.id.desc()).limit(1))
        self.assertEqual(missed, resent.notification_id)

        # The switch went off since: still blocked, and nothing left to check with.
        self.session.delete(resent)
        self.session.add(NotificationPreference(auth_user_id=ALICE, discord_dm={"tournament": False}))
        self.session.flush()
        self.assertEqual({"state": "blocked", "can_check": False}, await read())
        self.assertEqual("conflict", (await self.check())["error"]["code"])

    async def test_a_check_looks_back_over_the_newest_refusals_only(self) -> None:
        old = self.notice()
        stale = self.notice(expires_at=PAST)
        self.sent(
            _dm(DISCORD_TARGET, "failed", notification_id=old),
            *(
                _dm(DISCORD_TARGET, "failed", notification_id=stale)
                for _ in range(notification_service.DISCORD_DM_REFUSALS_READ)
            ),
        )
        answer = await self.call("rpc.app.notification_discord_dm_get", {"identity": _ALICE})
        self.assertEqual({"state": "blocked", "can_check": False}, answer["data"])

    async def test_a_check_refused_a_moment_ago_waits(self) -> None:
        self.sent(
            _dm(
                DISCORD_TARGET,
                "failed",
                notification_id=self.notice(),
                created_at=datetime.now(UTC) - timedelta(seconds=20),
            )
        )
        self.assertEqual("rate_limited", (await self.check())["error"]["code"])

    async def test_nothing_to_check_when_messages_go_through(self) -> None:
        self.sent(_dm(DISCORD_TARGET, "posted"))
        self.assertEqual("conflict", (await self.check())["error"]["code"])

    async def test_an_account_without_discord_is_never_blocked(self) -> None:
        self.session.execute(sa.delete(OAuthConnection).where(OAuthConnection.auth_user_id == ALICE))
        self.sent(_dm(DISCORD_TARGET, "failed"))
        self.assertEqual("ok", await self.state())
        self.assertEqual("conflict", (await self.check())["error"]["code"])

    async def test_the_caller_must_be_authenticated(self) -> None:
        for subject in ("rpc.app.notification_discord_dm_get", "rpc.app.notification_discord_dm_check"):
            self.assertEqual("unauthorized", (await self.call(subject, {}))["error"]["code"], subject)


class OverlappingChecksTests(IsolatedAsyncioTestCase):
    """Two tabs check at once: real connections, so what they write is committed and cleaned up."""

    async def test_two_checks_send_one_message(self) -> None:
        engine = create_test_async_engine()
        self.addAsyncCleanup(engine.dispose)
        maker = async_sessionmaker(engine, expire_on_commit=False)
        tag = uuid4().hex
        target = str(uuid4().int)[:18]
        async with maker() as s:
            account = AuthUser(email=f"{tag}@example.test", username=tag)
            s.add(account)
            await s.flush()
            s.add(
                OAuthConnection(auth_user_id=account.id, provider="discord", provider_user_id=target, username="alice")
            )
            notice = Notification(kind="check_in.opened", audience="user", recipient_auth_user_id=account.id)
            s.add(notice)
            await s.flush()
            s.add(_dm(target, "failed", notification_id=notice.id))
            await s.commit()

        async def check() -> int:
            async with maker() as s:
                try:
                    await notification_service.check_discord_dm(s, auth_user_id=account.id)
                except BaseAPIException as refused:
                    return refused.status_code
                return 200

        rows = sa.select(DiscordMessage.id).where(DiscordMessage.target == target)
        try:
            self.assertEqual([200, 429], sorted(await asyncio.gather(check(), check())))
            async with maker() as s:
                self.assertEqual(2, len((await s.scalars(rows)).all()))
        finally:
            async with maker() as s:
                refs = [str(row_id) for row_id in await s.scalars(rows)]
                await s.execute(
                    sa.delete(EventOutbox).where(EventOutbox.payload_json["message_ref"].as_string().in_(refs))
                )
                await s.execute(sa.delete(DiscordMessage).where(DiscordMessage.target == target))
                await s.execute(sa.delete(AuthUser).where(AuthUser.id == account.id))
                await s.commit()


class OverlappingSavesTests(IsolatedAsyncioTestCase):
    """Two tabs save at once: real connections, so the account is committed and cleaned up."""

    async def test_neither_save_loses_what_the_other_changed(self) -> None:
        engine = create_test_async_engine()
        self.addAsyncCleanup(engine.dispose)
        maker = async_sessionmaker(engine, expire_on_commit=False)
        repository = notification_service.preference_repository
        for name, before in {
            "no row yet": None,
            "a stored row": {"team": False, "staff_workspaces": {"1": False}},
            "a broken nested map": {"staff_workspaces": "no"},
        }.items():
            with self.subTest(name):
                async with maker() as s:
                    tag = uuid4().hex
                    account = AuthUser(email=f"{tag}@example.test", username=tag)
                    s.add(account)
                    await s.flush()
                    if before is not None:
                        s.add(NotificationPreference(auth_user_id=account.id, discord_dm=before))
                    await s.commit()

                async def save(session: Any, changes: dict[str, Any], auth_user_id: int = account.id) -> None:
                    await repository.merge_discord_dm(session, auth_user_id=auth_user_id, changes=changes)
                    await session.commit()

                try:
                    async with maker() as one, maker() as two:
                        await repository.merge_discord_dm(
                            one,
                            auth_user_id=account.id,
                            changes={"matches": False, "staff_workspaces": {"2": False}},
                        )
                        other = asyncio.create_task(save(two, {"favorites": True, "staff_workspaces": {"3": False}}))
                        done, _ = await asyncio.wait({other}, timeout=0.3)
                        self.assertFalse(done, "the second save did not meet the first one's row")
                        await one.commit()
                        await other
                    async with maker() as s:
                        stored = await repository.stored_discord_dm(s, account.id)
                    staff = {"2": False, "3": False}
                    expected = {"matches": False, "favorites": True, "staff_workspaces": staff}
                    if name == "a stored row":
                        expected |= {"team": False, "staff_workspaces": {"1": False, **staff}}
                    self.assertEqual(expected, stored)
                finally:
                    async with maker() as s:
                        await s.execute(sa.delete(AuthUser).where(AuthUser.id == account.id))
                        await s.commit()


class AdminUserNotificationsRpcTests(_PostgresCase):
    """The one notification surface that acts on somebody else's account.

    Everything here is about the target rather than the caller: the switches
    read and written are the path id's, the badge count is the one that account
    sees, and what was sent is filtered to *their* Discord ids -- a
    missing filter would show an operator strangers' messages.
    """

    async def asyncSetUp(self) -> None:
        # The workspace set is cached per auth_user_id in a process-global
        # cashews backend that outlives one test's database.
        for auth_user_id in (ALICE, TARGET):
            await cache.delete(notification_service.WORKSPACE_IDS_CACHE_KEY.format(auth_user_id=auth_user_id))

    # -- builders ---------------------------------------------------------

    def account(self, auth_user_id: int = TARGET, username: str = "target") -> int:
        self.session.add(AuthUser(id=auth_user_id, email=f"{username}@example.test", username=username))
        self.session.flush()
        return auth_user_id

    def link_discord(self, auth_user_id: int, provider_user_id: str) -> None:
        self.session.add(
            OAuthConnection(
                auth_user_id=auth_user_id,
                provider="discord",
                provider_user_id=provider_user_id,
                username="linked",
            )
        )
        self.session.flush()

    def notify(self, auth_user_id: int) -> int:
        row = Notification(
            kind="registration.approved",
            audience="user",
            recipient_auth_user_id=auth_user_id,
            published_at=PAST,
        )
        self.session.add(row)
        self.session.flush()
        return row.id

    def delivered(self, target: str, *, channel: str = "discord_dm", created_at: datetime = PAST) -> int:
        row = DiscordMessage(
            channel=channel,
            target=target,
            dedupe_key=f"{channel}:{target}:{created_at.isoformat()}",
            subject="notification:1",
            slot="dm" if channel == "discord_dm" else "channel",
            kind="match.scheduled",
            status="posted",
            created_at=created_at,
        )
        self.session.add(row)
        self.session.flush()
        return row.id

    async def read(self, identity: dict, auth_user_id: int = TARGET) -> dict[str, Any]:
        return await self.call("rpc.app.admin_user_notifications_get", {"identity": identity, "id": auth_user_id})

    async def write(self, identity: dict, auth_user_id: int = TARGET, **groups: bool) -> dict[str, Any]:
        return await self.call(
            "rpc.app.admin_user_notification_preferences_update",
            {"identity": identity, "id": auth_user_id, "payload": {"discord_dm": groups}},
        )

    def stored(self, auth_user_id: int) -> dict[str, bool] | None:
        self.session.expire_all()
        row = self.session.get(NotificationPreference, auth_user_id)
        return dict(row.discord_dm) if row is not None else None

    # -- the gate ----------------------------------------------------------

    async def test_reading_another_account_needs_the_global_read_grant(self) -> None:
        """Without it this is an ordinary user reading a stranger's settings."""
        self.account()

        answer = await self.read(_ALICE)

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "forbidden")

    async def test_writing_another_account_needs_update_not_merely_read(self) -> None:
        """Read is a weaker grant; it must not carry the edit with it."""
        self.account()

        answer = await self.write(_READER, matches=False)

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "forbidden")
        self.assertIsNone(self.stored(TARGET))

    async def test_a_missing_account_is_a_404_on_both_subjects(self) -> None:
        """Nothing is stored for an id that never existed, and no 200 implies it was."""
        read = await self.read(_READER)
        write = await self.write(_EDITOR, team=False)

        self.assertEqual(read["error"]["code"], "not_found", read)
        self.assertEqual(write["error"]["code"], "not_found", write)
        self.assertIsNone(self.stored(TARGET))

    # -- the read ----------------------------------------------------------

    async def test_the_read_answers_the_targets_effective_switches_and_link(self) -> None:
        """The target's values, not the caller's, and defaults filled in."""
        self.account()
        self.link_discord(TARGET, DISCORD_TARGET)
        self.session.add(NotificationPreference(auth_user_id=TARGET, discord_dm={"matches": False}))
        # The operator's own row must not answer for the account they inspect.
        self.session.add(NotificationPreference(auth_user_id=READER, discord_dm={"team": False}))
        self.session.flush()

        answer = await self.read(_READER)

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(
            answer["data"]["discord_dm"],
            {"tournament": True, "matches": False, "team": True, "staff": True, **_NEWER_GROUPS},
        )
        self.assertTrue(answer["data"]["discord_linked"])

    async def test_the_unread_count_is_the_one_that_accounts_bell_shows(self) -> None:
        """Their inbox's audience, not a platform-wide total."""
        self.account()
        self.notify(TARGET)
        self.notify(TARGET)
        self.notify(ALICE)

        answer = await self.read(_READER)

        self.assertEqual(answer["data"]["unread_count"], 2, answer)

    async def test_deliveries_are_this_accounts_discord_dms_newest_first_capped_at_ten(self) -> None:
        """Three different ways ``discord_message`` could leak or mislead, in one pin.

        The table is keyed by Discord snowflake, so a target filter that let a
        stranger's id through, a channel filter that let a workspace broadcast
        through, or an unordered read would each put the wrong rows in front of
        an operator.
        """
        self.account()
        self.link_discord(TARGET, DISCORD_TARGET)
        mine = [self.delivered(DISCORD_TARGET, created_at=PAST + timedelta(minutes=index)) for index in range(12)]
        self.delivered(DISCORD_STRANGER)
        self.delivered(DISCORD_TARGET, channel="discord_channel")

        answer = await self.read(_READER)

        rows = answer["data"]["recent_deliveries"]
        self.assertEqual([row["id"] for row in rows], list(reversed(mine[2:])))
        self.assertEqual({row["channel"] for row in rows}, {"discord_dm"})
        self.assertEqual({row["status"] for row in rows}, {"posted"})

    async def test_an_account_with_no_discord_has_nothing_sent_to_it(self) -> None:
        """An unfiltered IN () would hand over every message on the platform."""
        self.account()
        self.delivered(DISCORD_STRANGER)

        answer = await self.read(_READER)

        self.assertEqual(answer["data"]["recent_deliveries"], [])
        self.assertFalse(answer["data"]["discord_linked"])

    # -- the write ---------------------------------------------------------

    async def test_the_write_edits_the_target_row_and_answers_the_full_payload(self) -> None:
        """The caller's own preferences must be untouched by an admin edit."""
        self.account()
        self.session.add(NotificationPreference(auth_user_id=EDITOR, discord_dm={"tournament": False}))
        self.session.flush()

        answer = await self.write(_EDITOR, matches=False)

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(
            answer["data"]["discord_dm"],
            {"tournament": True, "matches": False, "team": True, "staff": True, **_NEWER_GROUPS},
        )
        self.assertEqual(answer["data"]["unread_count"], 0)
        self.assertEqual(answer["data"]["recent_deliveries"], [])
        self.assertEqual(self.stored(TARGET), {"matches": False})
        self.assertEqual(self.stored(EDITOR), {"tournament": False})

    async def test_the_admin_edit_is_partial_like_the_self_service_one(self) -> None:
        """An operator fixing one group must not re-assert the other two."""
        self.account()

        await self.write(_EDITOR, matches=False)
        answer = await self.write(_EDITOR, team=False)

        self.assertEqual(
            answer["data"]["discord_dm"],
            {"tournament": True, "matches": False, "team": False, "staff": True, **_NEWER_GROUPS},
        )
        self.assertEqual(self.stored(TARGET), {"matches": False, "team": False})


class WorkspaceNotificationConfigRpcTests(_SettingsCase):
    def workspace(self, *, guild_id: str | None = GUILD) -> None:
        self.session.add(
            Workspace(
                id=WORKSPACE,
                slug="cup",
                name="Cup",
                created_at=PAST,
                is_active=True,
                is_hidden=False,
                timezone="UTC",
                branding_enabled=False,
                verification_status="verified",
                newcomer_scope="workspace",
                discord_guild_id=guild_id,
            )
        )
        self.session.flush()

    def stored(self) -> NotificationWorkspaceConfig | None:
        return self.session.get(NotificationWorkspaceConfig, WORKSPACE)

    async def update(self, body: dict[str, Any], *, channels: Any = None, identity: dict[str, Any] | None = None):
        """Call the update handler with ``DiscordClient.guild_channels`` stubbed.

        ``channels`` is the guild's channel listing, or the ``DiscordError`` the
        lookup raises. Patching the real method keeps the wiring under test --
        the handler binds it off a freshly built client.
        """
        listing = list(channels or []) if not isinstance(channels, BaseException) else None

        async def stub(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
            if listing is None:
                raise channels
            return listing

        with patch.object(DiscordClient, "guild_channels", stub):
            return await self.call(
                "rpc.app.workspaces.notification_config_update",
                {"workspace_id": str(WORKSPACE), "identity": identity or _OWNER, "payload": body},
            )

    async def test_an_unconfigured_workspace_reads_its_defaults(self) -> None:
        """The screen has to render before anybody saves anything."""
        self.workspace()

        answer = await self.call(
            "rpc.app.workspaces.notification_config_get",
            {"workspace_id": str(WORKSPACE), "identity": _OWNER},
        )

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(
            answer["data"],
            {
                "workspace_id": WORKSPACE,
                "discord_guild_id": GUILD,
                "discord_channel_id": None,
                "discord_channels": {},
                "locale": "ru",
                "broadcast_kinds": [
                    "registration.opened",
                    "check_in.opened",
                    "predictions.opened",
                    "tournament.finished",
                ],
                "broadcastable_kinds": [
                    "check_in.opened",
                    "encounter.scheduled",
                    "predictions.opened",
                    "registration.opened",
                    "tournament.finished",
                ],
            },
        )

    async def test_outsiders_cannot_read_or_write_the_config(self) -> None:
        """It names a private channel and it makes the bot speak."""
        self.workspace()

        read = await self.call(
            "rpc.app.workspaces.notification_config_get",
            {"workspace_id": str(WORKSPACE), "identity": _OUTSIDER},
        )
        write = await self.update({"broadcast_kinds": []}, identity=_OUTSIDER)

        self.assertEqual(read["error"]["code"], "forbidden", read)
        self.assertEqual(write["error"]["code"], "forbidden", write)

    async def test_a_channel_of_this_guild_is_stored_as_an_integer(self) -> None:
        """Snowflakes cross the wire as strings and are stored as bigints."""
        self.workspace()

        answer = await self.update(
            {"discord_channel_id": CHANNEL, "locale": "en", "broadcast_kinds": ["check_in.opened"]},
            channels=[{"id": CHANNEL, "name": "general", "type": "text"}],
        )

        self.assertTrue(answer["ok"], answer)
        self.assertEqual(answer["data"]["discord_channel_id"], CHANNEL)
        self.assertEqual(answer["data"]["locale"], "en")
        self.assertEqual(answer["data"]["broadcast_kinds"], ["check_in.opened"])
        self.assertEqual(self.stored().discord_channel_id, int(CHANNEL))

    async def test_a_games_own_channel_is_checked_stored_and_kept_by_a_form_that_does_not_know_it(self) -> None:
        self.workspace()
        guild = [{"id": CHANNEL, "name": "general", "type": "text"}, {"id": "5", "name": "lol", "type": "text"}]
        body = {"discord_channel_id": CHANNEL, "broadcast_kinds": []}

        foreign = await self.update({**body, "discord_channels": {"lol": "6"}}, channels=guild)
        self.assertEqual(foreign["error"]["message"], "discord_channel_not_in_guild", foreign)
        unknown = await self.update({**body, "discord_channels": {"chess": "5"}}, channels=guild)
        self.assertEqual(unknown["error"]["code"], "unprocessable", unknown)
        self.assertIsNone(self.stored())

        saved = await self.update({**body, "discord_channels": {"lol": "5", "deadlock": ""}}, channels=guild)
        self.assertEqual(saved["data"]["discord_channels"], {"lol": "5"}, saved)
        self.assertEqual((await self.update(body, channels=guild))["data"]["discord_channels"], {"lol": "5"})
        cleared = await self.update({**body, "discord_channels": {}}, channels=guild)
        self.assertEqual(cleared["data"]["discord_channels"], {})

    async def test_a_channel_outside_the_guild_is_refused(self) -> None:
        """Otherwise workspace A points the bot at workspace B's server."""
        self.workspace()

        answer = await self.update(
            {"discord_channel_id": CHANNEL, "broadcast_kinds": []},
            channels=[{"id": "333333333333333333", "name": "elsewhere", "type": "text"}],
        )

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "unprocessable")
        self.assertIsNone(self.stored())

    async def test_a_voice_channel_is_refused(self) -> None:
        """The listing carries voices now, and the bot cannot post in one."""
        self.workspace()

        answer = await self.update(
            {"discord_channel_id": CHANNEL, "broadcast_kinds": []},
            channels=[{"id": CHANNEL, "name": "Team 1", "type": "voice"}],
        )

        self.assertEqual(answer["error"]["code"], "unprocessable")
        self.assertIsNone(self.stored())

    async def test_a_channel_without_a_linked_guild_is_refused(self) -> None:
        """Nothing to check the channel against means nothing may be stored."""
        self.workspace(guild_id=None)

        answer = await self.update({"discord_channel_id": CHANNEL, "broadcast_kinds": []})

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "conflict")
        self.assertIn("discord_guild_not_linked", str(answer["error"]))
        self.assertIsNone(self.stored())

    async def test_an_unreachable_discord_does_not_store_an_unchecked_channel(self) -> None:
        self.workspace()

        answer = await self.update(
            {"discord_channel_id": CHANNEL, "broadcast_kinds": []},
            channels=DiscordUnavailable("bot is down"),
        )

        self.assertEqual(answer["error"]["code"], "unavailable", answer)
        self.assertIsNone(self.stored())

    async def test_clearing_the_channel_needs_no_discord_round_trip(self) -> None:
        """Turning delivery off must work while the bot is offline."""
        self.workspace()

        answer = await self.update(
            {"discord_channel_id": None, "broadcast_kinds": ["registration.opened"]},
            channels=DiscordUnavailable("bot is down"),
        )

        self.assertTrue(answer["ok"], answer)
        self.assertIsNone(answer["data"]["discord_channel_id"])

    async def test_a_kind_that_cannot_be_broadcast_is_refused(self) -> None:
        """Personal kinds in a channel would publish one person's business."""
        self.workspace()

        answer = await self.update({"broadcast_kinds": ["team_invite.received"]})

        self.assertFalse(answer["ok"], answer)
        self.assertEqual(answer["error"]["code"], "unprocessable")

    async def test_an_unknown_locale_is_refused(self) -> None:
        self.workspace()

        answer = await self.update({"locale": "de", "broadcast_kinds": []})

        self.assertEqual(answer["error"]["code"], "unprocessable", answer)

    async def test_a_missing_workspace_is_a_404(self) -> None:
        answer = await self.call(
            "rpc.app.workspaces.notification_config_get",
            {"workspace_id": str(WORKSPACE), "identity": _OWNER},
        )

        self.assertEqual(answer["error"]["code"], "not_found", answer)


class ContractTests(IsolatedAsyncioTestCase):
    """Registered, documented and typed: an unregistered subject only shows up
    as a gateway timeout, and one missing from ``OPERATIONS`` degrades to a
    generic ``object`` in the published manifest."""

    _SUBJECTS = (
        "rpc.app.notification_preferences_get",
        "rpc.app.notification_preferences_update",
        "rpc.app.notification_discord_dm_get",
        "rpc.app.notification_discord_dm_check",
        "rpc.app.admin_user_notifications_get",
        "rpc.app.admin_user_notification_preferences_update",
        "rpc.app.workspaces.notification_config_get",
        "rpc.app.workspaces.notification_config_update",
    )

    def test_registered_documented_and_typed(self) -> None:
        from src import openapi_docs, openapi_schemas

        registered: dict[str, object] = {}
        broker = MagicMock()

        def capture(subject: str, *args: Any, **kwargs: Any):
            def decorator(fn):
                registered[subject] = fn
                return fn

            return decorator

        broker.subscriber = capture
        notifications_rpc.register(broker, MagicMock())
        notifications_admin_rpc.register(broker, MagicMock())
        workspaces_rpc.register(broker, MagicMock())

        for subject in self._SUBJECTS:
            with self.subTest(subject=subject):
                self.assertIn(subject, registered)
                self.assertTrue(openapi_docs.DOCS[subject]["summary"])
                self.assertIn(subject, openapi_schemas.OPERATIONS)
