from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))


# Patch targets must be the module that OWNS these functions (lifecycle), not the
# `admin` facade: the lifecycle functions resolve collaborators from their own
# module globals, so patching the facade would not intercept them.
registration_service = importlib.import_module("src.services.registration.lifecycle")

#: The reviewer-account read finds nothing: only the event-vs-commit order is under test.
_NO_ROWS = MagicMock(**{"unique.return_value.scalars.return_value.first.return_value": None})


class RegistrationEventOutboxTests(IsolatedAsyncioTestCase):
    async def test_approve_registration_enqueues_event_before_commit(self) -> None:
        calls: list[str] = []
        registration = SimpleNamespace(
            id=7,
            tournament_id=42,
            workspace_id=3,
            auth_user_id=11,
            user_id=None,
            primary_handle=lambda _provider: "Player#1234",
        )
        entry = SimpleNamespace(
            registration=registration, status="pending", reviewed_at=None, reviewed_by=None, exclude_reason="manual"
        )
        session = SimpleNamespace(
            commit=AsyncMock(side_effect=lambda: calls.append("commit")), execute=AsyncMock(return_value=_NO_ROWS)
        )

        async def fake_enqueue(_session, _registration, *, registration_node_id):
            calls.append("enqueue")

        with (
            patch.object(
                registration_service.lifecycle_service,
                "get_entry",
                AsyncMock(return_value=entry),
            ),
            patch.object(
                registration_service,
                "enqueue_registration_approved",
                AsyncMock(side_effect=fake_enqueue),
            ) as enqueue_approved,
        ):
            result = await registration_service.lifecycle_service.approve_registration(session, 5, 7, reviewed_by=99)

        self.assertIs(result, entry)
        self.assertEqual("approved", entry.status)
        enqueue_approved.assert_awaited_once_with(session, registration, registration_node_id=5)
        self.assertLess(calls.index("enqueue"), calls.index("commit"))

    async def test_reject_registration_notifies_before_commit(self) -> None:
        calls: list[str] = []
        registration = SimpleNamespace(
            id=8,
            tournament_id=42,
            workspace_id=3,
            auth_user_id=12,
            user_id=None,
            primary_handle=lambda _provider: "Player#5678",
        )
        entry = SimpleNamespace(registration=registration, status="pending", reviewed_at=None, reviewed_by=None)
        session = SimpleNamespace(
            commit=AsyncMock(side_effect=lambda: calls.append("commit")), execute=AsyncMock(return_value=_NO_ROWS)
        )

        async def fake_notify(_session, _registration, *, registration_node_id, reason):
            calls.append("notify")

        with (
            patch.object(
                registration_service.lifecycle_service,
                "get_entry",
                AsyncMock(return_value=entry),
            ),
            patch.object(
                registration_service,
                "notify_registration_rejected",
                AsyncMock(side_effect=fake_notify),
            ) as notify_rejected,
        ):
            result = await registration_service.lifecycle_service.reject_registration(
                session, 5, 8, reviewed_by=99, reason="No rank"
            )

        self.assertIs(result, entry)
        self.assertEqual(("rejected", "No rank"), (entry.status, entry.status_reason))
        notify_rejected.assert_awaited_once_with(session, registration, registration_node_id=5, reason="No rank")
        self.assertLess(calls.index("notify"), calls.index("commit"))
