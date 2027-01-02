"""The registration admin handlers must append to the platform audit log.

Registrations are driven by bespoke lifecycle services rather than the shared
CRUD dispatcher, and nothing here called ``record_audit`` -- so every edit an
admin made left the feed and the per-entity trail empty. These tests pin the
three properties that made the gap invisible:

* an edit stages exactly one ``registration.update`` row, with a before/after
  image of the fields that really changed;
* a save that changes nothing stages no row, so the journal stays a record of
  changes rather than a transcript of the form;
* the row is staged BEFORE the service that owns the ``commit()`` runs, which is
  what keeps a rejected edit from leaving a trail of having happened.
"""

from __future__ import annotations

import importlib
import sys
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from tests._rpc_fakes import CapturingBroker, FakeSessionMaker, make_identity

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))


registration_admin = importlib.import_module("src.rpc.registration_admin")
helpers = importlib.import_module("src.rpc._helpers")
audit = importlib.import_module("src.services.registration.audit")

from shared.models.registration.registration import Registration  # noqa: E402

WORKSPACE_ID = 1
REGISTRATION_ID = 55
NODE_ID = 9
CURRENT_FORM_VERSION_ID = 4

#: Grants the "registration" gates the handlers check on workspace 1 (moved off
#: the legacy blanket "team" resource these handlers used to share with the
#: regteam_* endpoints).
IDENTITY = make_identity(
    username="organizer",
    workspaces=[
        {
            "workspace_id": WORKSPACE_ID,
            "rbac_roles": [],
            "rbac_permissions": [
                {"resource": "registration", "action": "update"},
                {"resource": "registration", "action": "approve"},
                {"resource": "registration", "action": "reject"},
                {"resource": "registration", "action": "check_in"},
                {"resource": "registration", "action": "roles"},
            ],
        }
    ],
)

#: The ``referee`` system role's registration grants: everything above except
#: roles and ranks.
REFEREE = make_identity(
    username="referee",
    workspaces=[
        {
            "workspace_id": WORKSPACE_ID,
            "rbac_roles": ["referee"],
            "rbac_permissions": [
                {"resource": "registration", "action": "update"},
                {"resource": "registration", "action": "approve"},
                {"resource": "registration", "action": "check_in"},
            ],
        }
    ],
)


class _FakeSession:
    """Records the ordered trace of audit writes and commits.

    ``add`` is the only write ``record_audit`` performs, so the rows it collects
    are exactly the journal this suite is about; ``trace`` also carries the
    service call, which is how the staging-order test tells the two apart.
    """

    def __init__(self, trace: list[str]) -> None:
        self.rows: list[Any] = []
        self.trace = trace

    async def scalar(self, _statement: Any) -> int:
        """The registration's tournament id (the registration node is checked against it)."""
        return 3

    def add(self, row: Any) -> None:
        self.rows.append(row)
        self.trace.append("audit")

    async def commit(self) -> None:
        self.trace.append("commit")

    async def flush(self) -> None:  # pragma: no cover - not reached by these paths
        pass


def _role(role: str, rank_value: int | None):
    from shared.testing.roles import registration_role

    return registration_role(role=role, rank_value=rank_value, is_primary=True, is_active=True, priority=0)


def _identity(provider: str, handle: str, position: int = 0) -> SimpleNamespace:
    return SimpleNamespace(provider=provider, handle=handle, position=position)


def _registration(**overrides: Any) -> SimpleNamespace:
    identities = overrides.pop("identities", None) or [
        _identity("battlenet", "Ferz#2100"),
        _identity("discord", "ferz"),
    ]
    base: dict[str, Any] = {
        "id": REGISTRATION_ID,
        "tournament_id": 3,
        # Loaded by ``get_registration_by_id``; the admin handlers read the owner provider off it.
        "tournament": SimpleNamespace(discipline="overwatch"),
        "display_name": "Ferz",
        "identities": identities,
        "stream_pov": False,
        "public_notes": None,
        "organizer_notes": None,
        "admin_notes": None,
        "custom_fields_json": None,
        "roles": [_role("damage", 30)],
    }
    entry_fields = {
        "status": "pending",
        "balancer_status": "not_in_balancer",
        "exclude_reason": None,
        "status_reason": None,
        "checked_in": False,
        "is_reserve": False,
    }
    for field in entry_fields:
        if field in overrides:
            entry_fields[field] = overrides.pop(field)
    base.update(overrides)
    registration = SimpleNamespace(**base)
    #: The participation the admin handlers read status, balancer status and check-in from.
    registration.entry = SimpleNamespace(
        id=1, registration_node_id=NODE_ID, registration=registration, reviewer=None, **entry_fields
    )
    # The model's own algorithm, run against the stub's rows.
    registration.primary_game_identity = partial(Registration.primary_game_identity, registration)
    return registration


def _update_payload(**overrides: Any) -> dict[str, Any]:
    """The whole form, the way the admin editor submits it on every save."""
    payload: dict[str, Any] = {
        "display_name": "Ferz",
        "answers": {
            "identity_battlenet": ["Ferz#2100"],
            "identity_discord": ["ferz"],
            "stream_pov": False,
        },
        "status": "pending",
        "balancer_status": "not_in_balancer",
        "roles": [
            {
                "role": {"dimension": "player_role", "role": "damage"},
                "priority": 0,
                "is_primary": True,
                "rank_value": 30,
                "is_active": True,
                "top_heroes": None,
            }
        ],
    }
    payload.update(overrides)
    return payload


class RegistrationAuditTests(IsolatedAsyncioTestCase):
    async def _invoke(
        self,
        subject: str,
        data: dict[str, Any],
        *,
        stored: SimpleNamespace,
        service_attr: str,
    ) -> tuple[dict[str, Any], _FakeSession, list[str]]:
        broker = CapturingBroker()
        registration_admin.register(broker, SimpleNamespace(exception=lambda *a, **k: None))
        self.assertIn(subject, broker.handlers, "subject is not registered")

        trace: list[str] = []
        session = _FakeSession(trace)

        async def fake_ws_id(_session, _registration_id):
            return WORKSPACE_ID

        async def fake_get(_session, _registration_id):
            return stored

        async def fake_get_entry(_session, _node_id, _registration_id):
            return stored.entry

        async def fake_node_id(_session, _data, _tournament_id):
            return NODE_ID

        async def fake_service(*_args, **_kwargs):
            trace.append("service")
            return stored.entry

        async def fake_status_metas(_session, *, workspace_id):
            return {}

        async def fake_emit(*_args, **_kwargs):
            return None

        async def fake_rosters(*_args, **_kwargs):
            return {}

        async def fake_form(_session, _tournament_id):
            return SimpleNamespace(current_version_id=CURRENT_FORM_VERSION_ID)

        def fake_serialize(registration, _entry, **kwargs):
            # The one field of the answer these paths decide; the rest is the serializer's own.
            return {"current_form_version_id": kwargs["current_form_version_id"]}

        with (
            patch.object(helpers.db, "async_session_maker", FakeSessionMaker(session)),
            patch.object(registration_admin.auth, "get_registration_workspace_id", fake_ws_id),
            patch.object(registration_admin, "_registration_node_id", fake_node_id),
            patch.object(registration_admin.lifecycle.lifecycle_service, "get_registration_by_id", fake_get),
            patch.object(registration_admin.lifecycle.lifecycle_service, "get_entry", fake_get_entry),
            patch.object(registration_admin.lifecycle.lifecycle_service, service_attr, fake_service),
            patch.object(registration_admin, "get_status_metas_map", fake_status_metas),
            patch.object(registration_admin, "emit_balancer_registrations_changed", fake_emit),
            patch.object(registration_admin, "serialize_registration", fake_serialize),
            patch.object(registration_admin.form_service, "get_form", fake_form),
            patch.object(registration_admin.roster_engine, "resolve", fake_rosters),
        ):
            envelope = await broker.handlers[subject](data, None)
        return envelope, session, trace

    async def test_edit_records_one_row_with_the_fields_that_changed(self):
        envelope, session, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {
                "identity": IDENTITY,
                "id": REGISTRATION_ID,
                "payload": _update_payload(
                    admin_notes="smurf suspected",
                    roles=[
                        {
                            "role": {"dimension": "player_role", "role": "damage"},
                            "priority": 0,
                            "is_primary": True,
                            "rank_value": 42,
                            "is_active": True,
                            "top_heroes": None,
                        }
                    ],
                ),
            },
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual(1, len(session.rows))
        row = session.rows[0]
        self.assertEqual("registration.update", row.action)
        self.assertEqual("registration", row.entity_type)
        self.assertEqual(REGISTRATION_ID, row.entity_id)
        self.assertEqual(WORKSPACE_ID, row.workspace_id)
        self.assertEqual(7, row.actor_auth_user_id)
        self.assertEqual("organizer", row.actor_label)
        # The name is snapshotted, not joined: nothing points at the row later.
        self.assertEqual("Ferz", row.entity_label)

        # Only what moved: the untouched half of the form must not appear.
        self.assertEqual({"admin_notes", "roles"}, set(row.after_json))
        self.assertIsNone(row.before_json["admin_notes"])
        self.assertEqual("smurf suspected", row.after_json["admin_notes"])
        self.assertEqual(30, row.before_json["roles"][0]["rank_value"])
        self.assertEqual(42, row.after_json["roles"][0]["rank_value"])

    async def test_an_edit_answers_against_the_current_form_version(self):
        """Without it the answer would say "not stale", and the table would drop the warning it was showing."""
        envelope, _, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {"identity": IDENTITY, "id": REGISTRATION_ID, "payload": _update_payload()},
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        self.assertEqual({"current_form_version_id": CURRENT_FORM_VERSION_ID}, envelope["data"])

    async def test_edit_that_changes_nothing_records_nothing(self):
        envelope, session, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {"identity": IDENTITY, "id": REGISTRATION_ID, "payload": _update_payload()},
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual([], session.rows)

    async def test_a_handle_resave_in_other_spacing_is_not_a_change(self):
        """A handle is stored in its display form (a BattleTag loses the spacing
        around '#'); without applying that to the requested value first, a resave
        of the same account reads as an edit."""
        envelope, session, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {
                "identity": IDENTITY,
                "id": REGISTRATION_ID,
                "payload": _update_payload(
                    answers={
                        "identity_battlenet": ["Ferz #2100"],
                        "identity_discord": ["ferz"],
                        "stream_pov": False,
                    }
                ),
            },
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual([], session.rows)

    async def test_an_answer_change_is_recorded_under_its_own_key(self):
        """The feed names the QUESTION, not the column: the wire says
        ``public_notes``/``identity_discord``, and an identity is diffed against
        the row for its provider rather than against a nick column that is gone."""
        _, session, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {
                "identity": IDENTITY,
                "id": REGISTRATION_ID,
                "payload": _update_payload(
                    answers={
                        "identity_battlenet": ["Ferz#2100"],
                        "identity_discord": ["ferz_new"],
                        "public_notes": "please seed me low",
                        "stream_pov": False,
                    }
                ),
            },
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        row = session.rows[0]
        self.assertEqual({"identity_discord", "public_notes"}, set(row.after_json))
        self.assertEqual(["ferz"], row.before_json["identity_discord"])
        self.assertEqual(["ferz_new"], row.after_json["identity_discord"])
        self.assertIsNone(row.before_json["public_notes"])

    async def test_a_custom_answer_is_diffed_against_the_merged_document(self):
        """A PATCH names only the questions it changes, so the image has to be the
        document the writer will actually store -- not the fragment that arrived."""
        _, session, _ = await self._invoke(
            "rpc.tournament.reg_update",
            {
                "identity": IDENTITY,
                "id": REGISTRATION_ID,
                "payload": _update_payload(
                    answers={
                        "identity_battlenet": ["Ferz#2100"],
                        "identity_discord": ["ferz"],
                        "stream_pov": False,
                        "vk": "new",
                    }
                ),
            },
            stored=_registration(custom_fields_json={"vk": "old", "tg": "kept"}),
            service_attr="update_registration_profile",
        )

        row = session.rows[0]
        self.assertEqual({"vk": "old", "tg": "kept"}, row.before_json["custom_fields_json"])
        self.assertEqual({"vk": "new", "tg": "kept"}, row.after_json["custom_fields_json"])

    async def test_row_is_staged_before_the_service_commits(self):
        _, _, trace = await self._invoke(
            "rpc.tournament.reg_update",
            {
                "identity": IDENTITY,
                "id": REGISTRATION_ID,
                "payload": _update_payload(admin_notes="checked"),
            },
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        # Staged first, so the row rides the transaction the service commits:
        # reversed, a rejected edit would keep its audit trail. The trailing
        # commit is the realtime rail's: the handler stages the admin-tool
        # signal after the service has already committed, so releasing it needs
        # a commit of its own.
        self.assertEqual(["audit", "service", "commit"], trace)

    async def test_referee_edits_a_registration_the_editor_sent_without_roles(self):
        payload = _update_payload(admin_notes="late, ping on discord")
        del payload["roles"]
        envelope, session, trace = await self._invoke(
            "rpc.tournament.reg_update",
            {"identity": REFEREE, "id": REGISTRATION_ID, "payload": payload},
            stored=_registration(),
            service_attr="update_registration_profile",
        )

        self.assertTrue(envelope["ok"], envelope)
        self.assertIn("service", trace)
        self.assertEqual({"admin_notes"}, set(session.rows[0].after_json))

    async def test_referee_cannot_write_roles_ranks_or_the_pin(self):
        # Presence is the write: an unchanged roles list resent is refused too.
        for label, payload in (
            ("roles", _update_payload()),
            ("answers.roles", {"answers": {"roles": [{"role": "damage", "is_primary": True}]}}),
            ("unpin", {"pin": False}),
        ):
            with self.subTest(label):
                envelope, session, trace = await self._invoke(
                    "rpc.tournament.reg_update",
                    {"identity": REFEREE, "id": REGISTRATION_ID, "payload": payload},
                    stored=_registration(),
                    service_attr="update_registration_profile",
                )

                self.assertFalse(envelope["ok"], envelope)
                self.assertIn("registration.roles", envelope["error"]["message"])
                self.assertEqual([], session.rows)
                self.assertNotIn("service", trace)

    async def test_approve_records_the_status_transition(self):
        _, session, _ = await self._invoke(
            "rpc.tournament.reg_approve",
            {"identity": IDENTITY, "id": REGISTRATION_ID},
            stored=_registration(),
            service_attr="approve_registration",
        )

        self.assertEqual(1, len(session.rows))
        row = session.rows[0]
        self.assertEqual("registration.approve", row.action)
        self.assertEqual({"registration_node_id": NODE_ID, "status": "pending"}, row.before_json)
        self.assertEqual({"registration_node_id": NODE_ID, "status": "approved"}, row.after_json)

    async def test_reject_records_the_reason_and_a_restore_that_it_went(self):
        for subject, service_attr, stored, payload, before, after in (
            (
                "reg_reject",
                "reject_registration",
                {},
                {"reason": " No rank "},
                {"status": "pending", "status_reason": None},
                {"status": "rejected", "status_reason": "No rank"},
            ),
            (
                "reg_restore",
                "restore_registration",
                {"status": "rejected", "status_reason": "No rank"},
                {},
                {"status": "rejected", "status_reason": "No rank"},
                {"status": "approved", "status_reason": None},
            ),
        ):
            with self.subTest(subject):
                _, session, _ = await self._invoke(
                    f"rpc.tournament.{subject}",
                    {"identity": IDENTITY, "id": REGISTRATION_ID, "payload": payload},
                    stored=_registration(**stored),
                    service_attr=service_attr,
                )
                (row,) = session.rows
                self.assertEqual({"registration_node_id": NODE_ID, **before}, row.before_json)
                self.assertEqual({"registration_node_id": NODE_ID, **after}, row.after_json)

    async def test_check_in_undo_is_a_distinct_action(self):
        _, session, _ = await self._invoke(
            "rpc.tournament.reg_check_in",
            {"identity": IDENTITY, "id": REGISTRATION_ID, "payload": {"checked_in": False}},
            stored=_registration(checked_in=True),
            service_attr="uncheck_in_registration",
        )

        self.assertEqual(1, len(session.rows))
        row = session.rows[0]
        self.assertEqual("registration.check_in_undo", row.action)
        self.assertEqual({"registration_node_id": NODE_ID, "checked_in": True}, row.before_json)
        self.assertEqual({"registration_node_id": NODE_ID, "checked_in": False}, row.after_json)

    async def test_bulk_approve_is_filed_on_the_tournament(self):
        broker = CapturingBroker()
        registration_admin.register(broker, SimpleNamespace(exception=lambda *a, **k: None))
        trace: list[str] = []
        session = _FakeSession(trace)

        async def fake_ws_id(_session, _tournament_id):
            return WORKSPACE_ID

        async def fake_bulk(*_args, **_kwargs):
            trace.append("service")
            return 2, 1

        async def fake_emit(*_args, **_kwargs):
            return None

        async def fake_node_id(_session, _data, _tournament_id):
            return NODE_ID

        with (
            patch.object(helpers.db, "async_session_maker", FakeSessionMaker(session)),
            patch.object(registration_admin, "_registration_node_id", fake_node_id),
            patch.object(registration_admin.auth, "get_tournament_workspace_id", fake_ws_id),
            patch.object(registration_admin.lifecycle.lifecycle_service, "bulk_approve_registrations", fake_bulk),
            patch.object(registration_admin, "emit_balancer_registrations_changed", fake_emit),
        ):
            envelope = await broker.handlers["rpc.tournament.reg_bulk_approve"](
                {"identity": IDENTITY, "id": 3, "payload": {"registration_ids": [1, 2, 9]}},
                None,
            )

        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual(1, len(session.rows), "a bulk request must not fan out one row per registration")
        row = session.rows[0]
        self.assertEqual("registration.bulk_approve", row.action)
        self.assertEqual("tournament", row.entity_type)
        self.assertEqual(3, row.entity_id)
        self.assertEqual([1, 2, 9], row.after_json["registration_ids"])
        # Trailing commit: see test_row_is_staged_before_the_service_commits.
        self.assertEqual(["audit", "service", "commit"], trace)


class LabelOwnerProviderTests(IsolatedAsyncioTestCase):
    """The feed's snapshot name is the OWNING game's handle, never another game's."""

    def _unnamed(self) -> SimpleNamespace:
        return _registration(
            display_name=None,
            identities=[_identity("battlenet", "Ferz#2100"), _identity("riot", "Ferz#EUW")],
        )

    def test_a_game_picks_its_own_handle_when_the_row_has_no_display_name(self):
        registration = self._unnamed()

        self.assertEqual("Ferz#2100", audit.label(registration, provider="battlenet"))
        self.assertEqual("Ferz#EUW", audit.label(registration, provider="riot"))

    def test_a_missing_owner_handle_is_unnamed_not_another_games_handle(self):
        registration = _registration(display_name=None)  # battlenet + discord only

        self.assertIsNone(audit.label(registration, provider="riot"))

    def test_a_display_name_always_wins(self):
        self.assertEqual("Ferz", audit.label(_registration(), provider="riot"))
