from __future__ import annotations

import sys
from pathlib import Path
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import MagicMock, patch

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from shared.core.errors import BaseAPIException as HTTPException  # noqa: E402
from shared.rpc.identity import rehydrate_user  # noqa: E402
from src.rpc import custom  # noqa: E402
from src.rpc.custom import _require_mix, _require_workspace_admin  # noqa: E402


def _user(is_member: bool = True, is_admin: bool = False) -> MagicMock:
    user = MagicMock()
    user.is_workspace_member.return_value = is_member
    user.is_workspace_admin.return_value = is_admin
    return user


class RequireMixTests(TestCase):
    """``update``/``delete`` stop at membership: ``CustomGameService._writable``
    holds the per-game host-or-co-host grant, and the coarse workspace-level
    ``custom_game`` permission would 403 a co-host with only the plain ``member``
    role before it runs. Only ``create`` checks the role permission, since a
    brand-new mix has no per-game grant yet.
    """

    def test_read_needs_only_membership(self) -> None:
        with patch("src.rpc.custom.ensure_workspace_permission") as perm:
            _require_mix(_user(True), 1, "read")
        perm.assert_not_called()

    def test_read_rejects_a_non_member(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            _require_mix(_user(False), 1, "read")
        self.assertEqual(ctx.exception.status_code, 403)

    def test_create_still_checks_the_workspace_role(self) -> None:
        user = _user(True)
        with patch("src.rpc.custom.ensure_workspace_permission") as perm:
            _require_mix(user, 1, "create")
        perm.assert_called_once_with(user, 1, "custom_game", "create")

    def test_create_rejects_a_non_member_before_checking_the_role(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            _require_mix(_user(False), 1, "create")
        self.assertEqual(ctx.exception.status_code, 403)

    def test_update_skips_the_workspace_role_check(self) -> None:
        with patch("src.rpc.custom.ensure_workspace_permission") as perm:
            _require_mix(_user(True), 1, "update")
        perm.assert_not_called()

    def test_delete_skips_the_workspace_role_check(self) -> None:
        with patch("src.rpc.custom.ensure_workspace_permission") as perm:
            _require_mix(_user(True), 1, "delete")
        perm.assert_not_called()

    def test_update_still_rejects_a_non_member(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            _require_mix(_user(False), 1, "update")
        self.assertEqual(ctx.exception.status_code, 403)


class RequireWorkspaceAdminTests(TestCase):
    """``hard_delete`` needs more than host-or-co-host: it destroys the mix row
    and every match it ever recorded.
    """

    def test_admin_passes(self) -> None:
        _require_workspace_admin(_user(is_admin=True), 1)

    def test_plain_host_is_rejected(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            _require_workspace_admin(_user(is_admin=False), 1)
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.detail, "Workspace admin required")


def _identity(credential: str, *scopes: str) -> dict:
    permissions = [dict(zip(("resource", "action"), scope.split("."), strict=True)) for scope in scopes]
    return {
        "user_id": 7,
        "is_active": True,
        "credential_type": credential,
        "workspaces": [{"workspace_id": 1, "rbac_permissions": permissions}],
    }


class ApiKeyScopeTests(TestCase):
    """Who hosts a mix is the account's standing, so a key needs the scope besides; nobody else does."""

    def test_a_key_needs_the_scope_of_the_action(self) -> None:
        for action in ("create", "update", "delete"):
            with self.subTest(action=action):
                _require_mix(rehydrate_user(_identity("api_key", f"custom_game.{action}")), 1, action)
                with self.assertRaises(HTTPException) as ctx:
                    _require_mix(rehydrate_user(_identity("api_key", "stats.ingest")), 1, action)
                self.assertEqual(ctx.exception.status_code, 403)

    def test_an_update_scope_does_not_delete(self) -> None:
        with self.assertRaises(HTTPException):
            _require_mix(rehydrate_user(_identity("api_key", "custom_game.update")), 1, "delete")

    def test_the_admin_scope_covers_every_action(self) -> None:
        _require_mix(rehydrate_user(_identity("api_key", "*.*")), 1, "update")

    def test_a_session_and_the_bot_need_no_grant_to_host(self) -> None:
        for credential in ("access_token", "discord"):
            for action in ("update", "delete"):
                with self.subTest(credential=credential, action=action):
                    _require_mix(rehydrate_user(_identity(credential)), 1, action)


class EveryWriteAsksForTheScopeTests(IsolatedAsyncioTestCase):
    """A new mix write that forgets ``_require_mix`` would answer a key by who owns it."""

    #: Reads, what the gateway keeps from keys (``self_*``: ``SessionOnly``) and what has no route at all.
    OPEN = {
        "list", "get", "stats", "match_history", "rotation", "player_record", "ingest_status",
        "self_get", "self_current", "self_join", "self_leave", "self_update", "self_away",
        "open_active", "hosted_active", "discord_view", "bot_lobby_callback",
    }  # fmt: skip

    async def test_a_key_without_the_scope_is_refused(self) -> None:
        handlers: dict = {}
        broker = MagicMock()
        broker.subscriber.side_effect = lambda subject: lambda function: handlers.setdefault(subject, function)
        custom.register(broker, MagicMock())
        writes = {s: h for s, h in handlers.items() if s.removeprefix("rpc.balancer.custom.") not in self.OPEN}
        self.assertGreater(len(writes), 35)
        with patch.object(custom, "_SF", MagicMock()):
            for subject, handler in writes.items():
                with self.subTest(subject):
                    reply = await handler(
                        {"workspace_id": 1, "id": 5, "identity": _identity("api_key", "stats.ingest")}, None
                    )
                    self.assertFalse(reply["ok"])
                    self.assertEqual(reply["error"]["code"], "forbidden")
