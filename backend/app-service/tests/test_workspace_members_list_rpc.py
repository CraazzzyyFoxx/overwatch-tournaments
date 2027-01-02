import sys
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shared.models.identity.auth_user import AuthUser
from shared.rpc.identity import rehydrate_user
from src.rpc import workspaces as workspaces_rpc
from src.rpc.workspaces import register

_IDENTITY = {"user_id": 1, "is_superuser": True, "is_active": True}


def _register(fake_broker):
    registered: dict[str, object] = {}

    def fake_sub(topic):
        def dec(fn):
            registered[topic] = fn
            return fn

        return dec

    fake_broker.subscriber = fake_sub
    register(fake_broker, MagicMock())
    return registered


class WorkspaceMembersListRPCTests(IsolatedAsyncioTestCase):
    """Regression for OWT-TOURNAMENTS-242.

    ``sort not in workspace_service.MEMBERS_SORT_FIELDS`` read the sort
    allow-list off the ``WorkspaceService`` *instance*, but the constant only
    ever lived at module scope -- every call raised ``AttributeError``
    regardless of the requested sort value.
    """

    async def _call(self, data: dict) -> dict:
        fake_broker = MagicMock()
        handler = _register(fake_broker)["rpc.app.workspaces.members_list"]
        with (
            patch("src.rpc.workspaces.ensure_workspace_permission", MagicMock()),
            patch("src.rpc.workspaces.workspace_service.get_by_id", AsyncMock(return_value=MagicMock(id=1))),
            patch("src.rpc.workspaces.workspace_service.list_members_page", AsyncMock(return_value=(0, []))),
        ):
            return await handler(data, MagicMock())

    async def test_default_sort_does_not_crash(self) -> None:
        result = await self._call({"workspace_id": 1, "identity": _IDENTITY})
        self.assertNotIn("error", result)
        self.assertEqual(result["data"]["total"], 0)

    async def test_unknown_sort_falls_back_to_username(self) -> None:
        page = AsyncMock(return_value=(0, []))
        with (
            patch("src.rpc.workspaces.ensure_workspace_permission", MagicMock()),
            patch("src.rpc.workspaces.workspace_service.get_by_id", AsyncMock(return_value=MagicMock(id=1))),
            patch("src.rpc.workspaces.workspace_service.list_members_page", page),
        ):
            fake_broker = MagicMock()
            handler = _register(fake_broker)["rpc.app.workspaces.members_list"]
            result = await handler(
                {"workspace_id": 1, "identity": _IDENTITY, "query": {"sort": ["bogus"]}}, MagicMock()
            )
        self.assertNotIn("error", result)
        self.assertEqual(page.call_args.kwargs["sort"], "username")


class MemberContactsTests(IsolatedAsyncioTestCase):
    """An owner adds any account by id, or hands the workspace over to it, without asking that person."""

    async def _contacts(self, viewer: dict) -> list[tuple]:
        """Username, email and names as every producer of an account's row answers them to ``viewer``."""
        account = AuthUser(id=22, username="ada", email="ada@example.com", first_name="Ada", last_name="Lovelace")
        member = SimpleNamespace(id=1, workspace_id=7, created_at=datetime.now(UTC), updated_at=None)
        user = rehydrate_user(viewer)
        with (
            patch.object(workspaces_rpc._auth_user_repo, "get_identity", AsyncMock(return_value=account)),
            patch.object(workspaces_rpc.workspace_service, "get_member_auth_user_id", AsyncMock(return_value=22)),
            patch.object(workspaces_rpc.workspace_service, "get_member_workspace_roles", AsyncMock(return_value=[])),
        ):
            rows = (
                await workspaces_rpc._member_payload(MagicMock(), member, user),
                workspaces_rpc._member_read(member, account, [], user),
                await workspaces_rpc._owner_payload(MagicMock(), SimpleNamespace(owner_id=22), user),
            )
        return [(row.username, row.email, row.first_name, row.last_name) for row in rows]

    async def test_a_workspace_owner_is_not_shown_an_accounts_contacts(self) -> None:
        owner = {
            "user_id": 42,
            "workspaces": [
                {"workspace_id": 7, "rbac_roles": ["owner"], "rbac_permissions": [{"resource": "*", "action": "*"}]}
            ],
        }
        self.assertEqual([("ada", None, None, None)] * 3, await self._contacts(owner))

    async def test_a_platform_operator_is(self) -> None:
        shown = [("ada", "ada@example.com", "Ada", "Lovelace")] * 3
        self.assertEqual(shown, await self._contacts(_IDENTITY))
        reader = {"user_id": 42, "permissions": [{"resource": "auth_user", "action": "read"}]}
        self.assertEqual(shown, await self._contacts(reader))
