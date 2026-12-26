"""Self-service workspace creation: ``provision``'s ``owner_id`` stamp, the
reserved-slug denylist and the reopened ``rpc.app.workspaces.create`` gate
(workspace self-service design
``docs/superpowers/specs/2026-08-26-workspace-self-service-design.md`` §4.4).

``create`` used to be superuser-only; it is now open to any ACTIVE
authenticated user, which makes three things load-bearing and each is pinned
here: the per-account cap runs before the write, the platform's own slugs stay
unclaimable, and a new workspace is stamped with an accountable owner while
staying ``unverified``.

The RPC cases reuse ``test_audit_workspace``'s capture harness (``_handler`` +
``_RecordingSession``), like ``test_audit_workspace_members.py`` does; the
audit row itself is that module's subject, not this one's.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import sqlalchemy as sa  # noqa: E402

from shared import models  # noqa: E402
from shared.testing import real_db_sessionmaker  # noqa: E402
from tests.test_audit_workspace import _handler, _RecordingSession, _workspace  # noqa: E402

workspace_service = importlib.import_module("src.services.workspace.service")
workspaces_rpc = importlib.import_module("src.rpc.workspaces")
workspaces = workspace_service.workspaces

_ACTIVE = {"user_id": 1, "username": "ada", "is_active": True, "is_superuser": False}
_INACTIVE = {"user_id": 1, "username": "ada", "is_active": False, "is_superuser": False}
_SUPERUSER = {"user_id": 42, "username": "kate", "is_active": True, "is_superuser": True}
_REVOKED = {"resource": "workspace", "action": "self_create", "workspace_id": None}


class ReservedSlugTests(IsolatedAsyncioTestCase):
    def test_rejects_a_platform_slug(self) -> None:
        for slug in ("admin", "api", "www", "app", "static", "docs", "player", "status", "support"):
            with self.subTest(slug=slug), self.assertRaises(workspace_service.HTTPException) as ctx:
                workspace_service.reject_reserved_slug(slug)
            self.assertEqual(400, ctx.exception.status_code)
            self.assertEqual("slug_reserved", ctx.exception.detail)

    def test_rejects_regardless_of_casing_or_padding(self) -> None:
        """``WorkspaceCreate`` already lowercases nothing -- its pattern only
        permits lowercase -- but the denylist must not be the thing that a
        future looser pattern slips past."""
        with self.assertRaises(workspace_service.HTTPException):
            workspace_service.reject_reserved_slug(" ADMIN ")

    def test_allows_an_ordinary_slug(self) -> None:
        workspace_service.reject_reserved_slug("acme-cup")


class ProvisionOwnerTests(IsolatedAsyncioTestCase):
    async def _provision(self, session, *, broker=None, rpc=None):
        created: list[object] = []

        async def _capture(_session, obj):
            created.append(obj)
            return obj

        with (
            patch.object(workspaces, "get_by_slug", AsyncMock(return_value=None)),
            patch.object(workspaces.workspace_repo, "create", AsyncMock(side_effect=_capture)),
            patch.object(workspaces.workspace_repo, "load_effective_grid_versions", AsyncMock()),
            patch.object(workspace_service, "provision_default_grids", AsyncMock()),
            patch.object(workspace_service, "ensure_workspace_system_roles", AsyncMock()),
            patch.object(workspaces, "add_member", AsyncMock()),
            patch.object(workspace_service, "assign_workspace_system_role", AsyncMock()) as grant,
            patch.object(workspace_service, "enqueue_outbox_event", AsyncMock()),
            patch.object(workspace_service, "optional_broker", MagicMock(return_value=broker)),
            patch.object(workspace_service, "request_rpc", rpc or AsyncMock()),
        ):
            workspace = await workspaces.provision(
                session, payload={"slug": "acme", "name": "Acme Cup"}, owner_auth_user_id=42
            )
        return workspace, created, grant

    async def test_stamps_owner_id_and_still_grants_the_rbac_owner_role(self) -> None:
        """Two distinct writes for two distinct concerns, in one transaction:
        ``owner_id`` is accountability (the create cap), the RBAC role is
        permission. Neither replaces the other."""
        session = SimpleNamespace(commit=AsyncMock(), refresh=AsyncMock())

        workspace, created, grant = await self._provision(session)

        self.assertIs(created[0], workspace)
        self.assertEqual(42, workspace.owner_id)
        # Never stamped in Python: the column's server_default ("unverified") is
        # what a new workspace gets, so no actor -- superuser included -- can be
        # born verified.
        self.assertIsNone(workspace.verification_status)
        grant.assert_awaited_once()
        self.assertEqual(
            {"user_id": 42, "workspace_id": workspace.id, "role_name": "owner"},
            grant.await_args.kwargs,
        )
        session.commit.assert_awaited_once()

    async def test_the_creator_is_an_owner_on_their_very_next_request(self) -> None:
        """The /get-workspace wizard saves the profile straight after creating.
        The outbox copy of the event reaches identity up to a second later, so
        provision waits -- after its commit -- for identity to drop the
        creator's cached RBAC (and the gateway's cached principal) itself."""
        order: list[object] = []
        session = SimpleNamespace(commit=AsyncMock(side_effect=lambda: order.append("commit")), refresh=AsyncMock())

        async def _rpc(_broker, payload, subject, *, timeout):
            order.append((subject, payload["auth_user_ids"], payload["change"]))
            return SimpleNamespace(ok=True)

        await self._provision(session, broker=object(), rpc=AsyncMock(side_effect=_rpc))

        self.assertEqual(["commit", ("rpc.identity.workspace_member_changed", [42], "added")], order)

    async def test_an_unreachable_identity_does_not_fail_the_committed_create(self) -> None:
        session = SimpleNamespace(commit=AsyncMock(), refresh=AsyncMock())

        workspace, _, _ = await self._provision(
            session, broker=object(), rpc=AsyncMock(side_effect=TimeoutError("identity is slow"))
        )

        self.assertEqual(42, workspace.owner_id)
        session.commit.assert_awaited_once()


class CreateRPCTests(IsolatedAsyncioTestCase):
    async def _call(self, identity, payload, *, limit_error=None):
        session = _RecordingSession()
        handler = _handler(workspaces_rpc, "rpc.app.workspaces.create")

        async def _provision(_session, **kwargs):
            await _session.commit()
            return _workspace()

        provision = AsyncMock(side_effect=_provision)
        limit = AsyncMock(side_effect=limit_error)
        with (
            patch.object(workspaces_rpc, "_SF", lambda: session),
            patch.object(workspaces_rpc.workspace_service, "ensure_create_limit", limit),
            patch.object(workspaces_rpc.workspace_service, "provision", provision),
            patch.object(workspaces_rpc._recipient_repo, "superuser_auth_user_ids", AsyncMock(return_value=[])),
        ):
            envelope = await handler({"identity": identity, "payload": payload}, MagicMock())
        return envelope, provision, limit

    async def test_an_active_non_superuser_may_create_a_workspace(self) -> None:
        envelope, provision, limit = await self._call(_ACTIVE, {"slug": "acme", "name": "Acme Cup"})

        self.assertEqual("acme", envelope["data"]["slug"])
        self.assertEqual("unverified", envelope["data"]["verification_status"])
        limit.assert_awaited_once()
        self.assertEqual(1, provision.await_args.kwargs["owner_auth_user_id"])

    async def test_a_superuser_may_still_create_a_workspace(self) -> None:
        envelope, provision, _ = await self._call(_SUPERUSER, {"slug": "acme", "name": "Acme Cup"})

        self.assertIn("data", envelope)
        self.assertEqual(42, provision.await_args.kwargs["owner_auth_user_id"])

    async def test_an_inactive_user_is_still_rejected(self) -> None:
        envelope, provision, _ = await self._call(_INACTIVE, {"slug": "acme", "name": "Acme Cup"})

        self.assertEqual("forbidden", envelope["error"]["code"])
        provision.assert_not_awaited()

    async def test_a_reserved_slug_is_rejected_before_the_write(self) -> None:
        envelope, provision, _ = await self._call(_ACTIVE, {"slug": "admin", "name": "Admin"})

        self.assertEqual("bad_request", envelope["error"]["code"])
        self.assertEqual("slug_reserved", envelope["error"]["message"])
        provision.assert_not_awaited()

    async def test_the_create_cap_propagates_and_blocks_the_write(self) -> None:
        from shared.core.errors import BaseAPIException

        envelope, provision, _ = await self._call(
            _ACTIVE,
            {"slug": "acme", "name": "Acme Cup"},
            limit_error=BaseAPIException(status_code=403, detail="workspace_create_limit_reached"),
        )

        self.assertEqual("forbidden", envelope["error"]["code"])
        self.assertEqual("workspace_create_limit_reached", envelope["error"]["message"])
        provision.assert_not_awaited()

    # --- the revocable capability (negative RBAC) ---------------------------

    async def test_a_denied_account_may_not_create_and_is_never_counted(self) -> None:
        """``workspace.self_create`` is allow-by-default, so a deny row is the
        only way to revoke self-service creation from one account. It is checked
        before the cap: a revoked account has no business learning how full it
        is."""
        envelope, provision, limit = await self._call(
            dict(_ACTIVE, denies=[_REVOKED]), {"slug": "acme", "name": "Acme Cup"}
        )

        self.assertEqual("forbidden", envelope["error"]["code"])
        self.assertEqual("You are not allowed to create workspaces", envelope["error"]["message"])
        limit.assert_not_awaited()
        provision.assert_not_awaited()

    async def test_the_deny_beats_the_superuser_bypass(self) -> None:
        """``UserPermissionDeny`` overrides every grant including that bypass —
        and a superuser can always lift their own deny, so this loses nobody
        their platform."""
        envelope, provision, _ = await self._call(
            dict(_SUPERUSER, denies=[_REVOKED]), {"slug": "acme", "name": "Acme Cup"}
        )

        self.assertEqual("forbidden", envelope["error"]["code"])
        provision.assert_not_awaited()

    async def test_a_deny_on_another_capability_leaves_creation_alone(self) -> None:
        """Exact ``(resource, action)`` match only — no wildcard expansion, and
        the workspace-scoped ``workspace.create`` grant is a different
        permission from this platform-wide one."""
        envelope, provision, _ = await self._call(
            dict(_ACTIVE, denies=[{"resource": "workspace", "action": "create", "workspace_id": None}]),
            {"slug": "acme", "name": "Acme Cup"},
        )

        self.assertIn("data", envelope)
        provision.assert_awaited_once()

    async def test_a_workspace_scoped_deny_cannot_revoke_a_platform_wide_right(self) -> None:
        """Creating a workspace happens outside any workspace, so only a global
        deny (``workspace_id=None``) can revoke it."""
        envelope, provision, _ = await self._call(
            dict(_ACTIVE, denies=[{"resource": "workspace", "action": "self_create", "workspace_id": 5}]),
            {"slug": "acme", "name": "Acme Cup"},
        )

        self.assertIn("data", envelope)
        provision.assert_awaited_once()


class SuperusersHearOfItTests(IsolatedAsyncioTestCase):
    async def test_every_active_superuser_but_the_creator_is_told_once(self) -> None:
        tag = uuid4().hex[:12]
        async with real_db_sessionmaker() as sessions:
            async with sessions() as s:
                accounts = {
                    name: models.AuthUser(
                        email=f"{name}-{tag}@example.test",
                        username=f"{name}-{tag}",
                        is_superuser=root,
                        is_active=active,
                    )
                    for name, root, active in (
                        ("creator", True, True),
                        ("root", True, True),
                        ("retired", True, False),
                        ("player", False, True),
                    )
                }
                s.add_all(accounts.values())
                await s.commit()
            ids = {name: account.id for name, account in accounts.items()}
            notification = models.Notification
            told = notification.kind == "workspace.created"
            try:
                identity = {**_SUPERUSER, "user_id": ids["creator"], "username": f"creator-{tag}"}
                handler = _handler(workspaces_rpc, "rpc.app.workspaces.create")
                with (
                    patch.object(workspaces_rpc, "_SF", sessions),
                    patch.object(workspace_service, "optional_broker", MagicMock(return_value=None)),
                ):
                    envelope = await handler(
                        {"identity": identity, "payload": {"slug": f"ws-{tag}", "name": "Acme Cup"}}, MagicMock()
                    )
                self.assertIn("data", envelope, envelope)
                workspace_id = envelope["data"]["id"]
                async with sessions() as s:
                    rows = (
                        await s.scalars(
                            sa.select(notification).where(told, notification.recipient_auth_user_id.in_(ids.values()))
                        )
                    ).all()
                self.assertEqual([ids["root"]], [row.recipient_auth_user_id for row in rows])
                self.assertEqual(f"workspace:{workspace_id}", rows[0].dedupe_key)
                self.assertEqual(
                    {
                        "workspace_id": workspace_id,
                        "workspace_name": "Acme Cup",
                        "workspace_slug": f"ws-{tag}",
                        "owner_name": f"creator-{tag}",
                    },
                    rows[0].payload_json,
                )
            finally:
                async with sessions() as s:
                    mine = sa.and_(told, notification.payload_json["workspace_slug"].as_string() == f"ws-{tag}")
                    row_ids = [str(row_id) for row_id in await s.scalars(sa.select(notification.id).where(mine))]
                    await s.execute(
                        sa.delete(models.EventOutbox).where(
                            models.EventOutbox.routing_key == "notification.created",
                            models.EventOutbox.payload_json["notification_id"].as_string().in_(row_ids),
                        )
                    )
                    await s.execute(sa.delete(notification).where(mine))
                    await s.execute(sa.delete(models.Workspace).where(models.Workspace.slug == f"ws-{tag}"))
                    await s.execute(sa.delete(models.User).where(models.User.auth_user_id.in_(ids.values())))
                    await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(ids.values())))
                    await s.commit()
