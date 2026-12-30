"""Permission coverage for the analytics mutation RPC handlers.

The HTTP routes were decommissioned (FastAPI removed from analytics-service);
the mutations now run as ``rpc.analytics.*`` FastStream subscribers in
``serve_rpc.py``. This test drives the real ``src.rpc.mutations.register``
through a fake broker and asserts that the ``shift`` handler still gates on the
global ``analytics.update`` permission — the same contract the old
``POST /analytics/shift`` route enforced — and that ``feedback_submit`` asks for
it in the tournament's own workspace, once the caller may see the tournament. No
database is queried: the sessions are stand-ins.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import AsyncMock, patch

# Ensure the analytics-service ``src`` package resolves regardless of pytest
# collection order / invocation cwd (matches how the suite is run).
_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(_SERVICE_ROOT))


from shared.models.identity.auth_user import AuthUser
from src.core import db
from src.rpc import mutations


class _FakeBroker:
    """Capture FastStream subscribers by subject so we can invoke them directly."""

    def __init__(self) -> None:
        self.handlers: dict[str, object] = {}

    def subscriber(self, subject: str):
        def _decorator(fn):
            self.handlers[subject] = fn
            return fn

        return _decorator


class _NoopSession:
    """A dummy async session context. ``envelope`` opens the session factory
    before running the handler body, but the ``shift`` permission gate raises
    before the session is ever queried — so a no-op session keeps this DB-free.
    """

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def refresh(self, row: object) -> None: ...

    async def commit(self) -> None: ...


class _TournamentSession(_NoopSession):
    """Knows tournament 1 of workspace 7; nobody is on its preview list, and it holds no scrim rooms."""

    def __init__(self, *, hidden: bool) -> None:
        row = SimpleNamespace(id=1, workspace_id=7, is_hidden=hidden, workspace_is_hidden=False)
        found = SimpleNamespace(one_or_none=lambda: row, scalars=lambda: SimpleNamespace(all=list))
        self.execute = AsyncMock(return_value=found)
        self.scalar = AsyncMock(return_value=None)


def _no_permission_user() -> AuthUser:
    user = AuthUser(email="x@example.com", username="x", is_active=True, is_superuser=False)
    user.set_rbac_cache(role_names=[], permissions=[])
    return user


class AnalyticsMutationPermissionTests(TestCase):
    def setUp(self) -> None:
        self._original_sf = db.async_session_maker
        # The permission gate raises before the session factory is entered; the
        # noop factory asserts that invariant instead of touching a real DB.
        db.async_session_maker = lambda: _NoopSession()
        self.broker = _FakeBroker()
        mutations.register(self.broker, logging.getLogger("test"))

    def tearDown(self) -> None:
        db.async_session_maker = self._original_sf

    def test_shift_handler_is_registered(self) -> None:
        self.assertIn("rpc.analytics.shift", self.broker.handlers)

    def test_shift_requires_analytics_update_permission(self) -> None:
        handler = self.broker.handlers["rpc.analytics.shift"]
        identity = {
            "user_id": 1,
            "sub": "1",
            "is_active": True,
            "is_superuser": False,
            "roles": [],
            "permissions": [],
        }
        data = {"identity": identity, "payload": {"player_id": 1, "shift": 0}}

        envelope = asyncio.run(handler(data, msg=None))

        self.assertFalse(envelope["ok"])
        self.assertEqual(envelope["error"]["code"], "forbidden")

    def test_feedback_needs_the_permission_in_the_workspace_of_the_tournament(self) -> None:
        """The tournament is in workspace 7. A hidden one does not exist for those who may not see it, whatever they may
        change in its workspace."""
        answer = {"tournament_id": 1, "player_id": 42, "kind": "underrated", "verdict": "confirmed"}
        grant = [{"resource": "analytics", "action": "update"}]
        for workspace_id, roles, is_active, hidden, refusal in (
            (8, [], True, False, "forbidden"),
            (7, [], False, False, "forbidden"),
            (7, [], True, False, None),
            (7, [], True, True, "not_found"),
            (8, ["admin"], True, True, "not_found"),
            (7, ["admin"], True, True, None),
        ):
            identity = {
                "user_id": 1,
                "is_active": is_active,
                "workspaces": [{"workspace_id": workspace_id, "rbac_roles": roles, "rbac_permissions": grant}],
            }
            row = SimpleNamespace(id=5, reviewer_user_id=1, note=None, **answer)
            write = AsyncMock(return_value=row)
            with (
                self.subTest(workspace=workspace_id, roles=roles, active=is_active, hidden=hidden),
                patch.object(db, "async_session_maker", lambda hidden=hidden: _TournamentSession(hidden=hidden)),
                patch.object(mutations, "get_tournament_workspace_id", AsyncMock(return_value=7)),
                patch.object(mutations.flows_service, "upsert_feedback", write),
            ):
                broker = _FakeBroker()
                mutations.register(broker, logging.getLogger("test"))
                handler = broker.handlers["rpc.analytics.feedback_submit"]
                envelope = asyncio.run(handler({"identity": identity, "payload": answer}, msg=None))

                self.assertEqual(refusal is None, envelope["ok"], envelope)
                self.assertEqual(int(refusal is None), write.await_count)
                if refusal is not None:
                    self.assertEqual(refusal, envelope["error"]["code"])
