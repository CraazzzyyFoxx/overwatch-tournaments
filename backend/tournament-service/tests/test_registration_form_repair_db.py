"""A form and a template saved with a pattern the server no longer runs: both open, take the repair and work again.

Through the real handlers on the test Postgres: the read, the repair and the save each parse the stored document.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import sqlalchemy as sa

from shared.models.identity.auth_user import AuthUser
from shared.models.registration.registration import (
    RegistrationForm,
    RegistrationFormTemplate,
    RegistrationFormVersion,
)
from src.rpc import _helpers as rpc_helpers
from src.rpc import registration_admin
from tests._encounter_layer import EncounterLayerCase
from tests._rpc_fakes import CapturingBroker, make_identity

#: Python's ``re`` ran it until the patterns moved to RE2, which has no lookahead.
OLD_PATTERN = "(?!0).+"


def _document(regex: str) -> dict[str, Any]:
    field = {"key": "phone", "kind": "text", "label": "Phone", "validation": {"regex": regex}}
    return {"sections": [{"key": "details", "fields": [field]}]}


def _pattern(read: dict[str, Any]) -> str:
    return read["form_schema"]["sections"][0]["fields"][0]["validation"]["regex"]


class StoredPatternRepairTests(EncounterLayerCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        broker = CapturingBroker()
        registration_admin.register(broker, SimpleNamespace(exception=lambda *a, **k: None))
        self.handlers = broker.handlers
        async with self.Session() as s:
            form = RegistrationForm(tournament_id=self.tournament_id, workspace_id=self.workspace_id)
            template = RegistrationFormTemplate(
                workspace_id=self.workspace_id,
                discipline="overwatch",
                name="Old",
                schema_json=_document(OLD_PATTERN),
            )
            tag = f"repair-{self.workspace_id}"
            organizer = AuthUser(email=f"{tag}@example.com", username=tag, hashed_password="x")
            s.add_all([form, template, organizer])
            await s.flush()
            form.current_version = RegistrationFormVersion(
                form_id=form.id, number=1, schema_json=_document(OLD_PATTERN)
            )
            await s.commit()
            self.template_id, self.organizer_id = template.id, organizer.id

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(AuthUser).where(AuthUser.id == self.organizer_id))
            await s.commit()
        await super().asyncTearDown()

    async def _call(self, method: str, **data: Any) -> dict[str, Any]:
        data |= {
            "identity": make_identity(user_id=self.organizer_id, is_superuser=True),
            "workspace_id": self.workspace_id,
        }
        with patch.object(rpc_helpers.db, "async_session_maker", self.Session):
            return await self.handlers[f"rpc.tournament.{method}"](data, None)

    async def _form(self, method: str, **payload: Any) -> dict[str, Any]:
        return await self._call(method, id=self.tournament_id, tournament_id=self.tournament_id, payload=payload)

    def _assert_pattern_refused(self, reply: dict[str, Any]) -> None:
        self.assertEqual("unprocessable", reply["error"]["code"], reply)
        (field,) = reply["error"]["details"]["fields"]
        self.assertEqual(("sections[0].fields[0].validation.regex", "schema_invalid"), (field["field"], field["code"]))

    async def test_a_form_is_read_repaired_and_saved(self) -> None:
        read = await self._form("reg_form_get")
        self.assertTrue(read["ok"], read)
        self.assertEqual(OLD_PATTERN, _pattern(read["data"]))

        self._assert_pattern_refused(await self._form("reg_form_upsert", form_schema=read["data"]["form_schema"]))

        saved = await self._form("reg_form_upsert", form_schema=_document("[1-9].*"))
        self.assertTrue(saved["ok"], saved)
        self.assertEqual((2, "[1-9].*"), (saved["data"]["version_number"], _pattern(saved["data"])))

    async def test_a_template_is_read_repaired_and_applied(self) -> None:
        listed = await self._call("regform_template_list")
        self.assertTrue(listed["ok"], listed)
        self.assertEqual([OLD_PATTERN], [_pattern(row) for row in listed["data"]])

        apply = {"template_id": self.template_id}
        self._assert_pattern_refused(await self._form("regform_template_apply", **apply))

        fixed = {"name": "Old", "form_schema": _document("[1-9].*")}
        saved = await self._call("regform_template_update", template_id=self.template_id, payload=fixed)
        self.assertTrue(saved["ok"], saved)
        applied = await self._form("regform_template_apply", **apply)
        self.assertTrue(applied["ok"], applied)
        self.assertEqual("[1-9].*", _pattern(applied["data"]))
