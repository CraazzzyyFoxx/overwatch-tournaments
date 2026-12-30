"""The match-log admin RPC handlers, driven through ``rpc.logs.register`` on a fake broker: uploads queue each file
with its attached encounter, history and stats filter the scope. The cross-tournament encounter rejection is
exercised directly against ``admin_reads._validate_attached_encounter``.
"""

from __future__ import annotations

import base64
import importlib
import logging
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from shared.core.errors import BaseAPIException as HTTPException

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "stats-service"))


from tests._fakes import FakeBroker as _FakeBroker
from tests._fakes import active_identity as _active_identity
from tests._fakes import session_factory as _session_factory

rpc_logs = importlib.import_module("src.rpc.logs")
admin_reads = importlib.import_module("src.services.match_logs.admin_reads")
uploads = importlib.import_module("src.services.match_logs.uploads")
CUP = SimpleNamespace(id=42, name="Cup", workspace_id=5)

FINISHED_LOG = b"0,match_start,0,Ilios,Control,Home,Away\n0,match_end,100,Home,2,0\n"
# Still being written: rows exist, but no match_end yet.
UNFINISHED_LOG = b"0,match_start,0,Ilios,Control,Home,Away\n0,round_start,5,1\n"
FINISHED_B64 = base64.b64encode(FINISHED_LOG).decode()
UNFINISHED_B64 = base64.b64encode(UNFINISHED_LOG).decode()


class _Result:
    def __init__(self, value=None, values=None, row=None) -> None:
        self._value = value
        self._values = [] if values is None else values
        self._row = row

    def scalar_one_or_none(self):
        return self._value

    def scalars(self):
        return SimpleNamespace(all=lambda: self._values)

    def one(self):
        return self._row

    def all(self):
        return self._values


class AdminLogUploadRpcTests(IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.broker = _FakeBroker()
        rpc_logs.register(self.broker, logging.getLogger("test"))
        self._original_sf = rpc_logs._SF

    def tearDown(self) -> None:
        rpc_logs._SF = self._original_sf

    async def test_upload_queues_each_file_with_attached_encounter(self) -> None:
        audit_rows: list = []
        session = SimpleNamespace(add=audit_rows.append, rollback=AsyncMock())
        rpc_logs._SF = _session_factory(session)

        async def store_uploaded_log_bytes(*args, **kwargs):
            return SimpleNamespace(
                id=100,
                discipline="overwatch",
                filename=kwargs["filename"],
                hint_encounter_id=kwargs["attached_encounter_id"],
            )

        with (
            patch.object(rpc_logs.auth, "require_tournament_id_permission", AsyncMock()),
            patch.object(uploads.upload_service._tournaments, "get", AsyncMock(return_value=CUP)),
            patch.object(uploads, "_validate_attached_encounter", AsyncMock(return_value=SimpleNamespace(id=9))),
            patch.object(uploads.upload_service, "validate_log_filename", side_effect=lambda name: name),
            patch.object(uploads.upload_service, "resolve_auth_uploader_id", AsyncMock(return_value=777)),
            patch.object(
                uploads.upload_service,
                "store_uploaded_log_bytes",
                AsyncMock(side_effect=store_uploaded_log_bytes),
            ) as store_mock,
            patch.object(uploads, "quota", SimpleNamespace(charge=AsyncMock())) as quota_mock,
        ):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": _active_identity(),
                    "tournament_id": 42,
                    "encounter_id": 9,
                    "files": [
                        {"filename": "one.log", "content_b64": FINISHED_B64},
                        {"filename": "two.log", "content_b64": FINISHED_B64},
                    ],
                },
                msg=None,
            )

        self.assertTrue(envelope["ok"], envelope)
        data = envelope["data"]
        self.assertEqual([], data["errors"])
        self.assertEqual(["one.log", "two.log"], [item["filename"] for item in data["uploaded"]])
        self.assertEqual([9, 9], [item["attached_encounter_id"] for item in data["uploaded"]])
        self.assertEqual(2, store_mock.await_count)
        for call in store_mock.await_args_list:
            self.assertEqual(42, call.kwargs["tournament_id"])
            self.assertEqual(777, call.kwargs["uploader_id"])
            self.assertEqual(9, call.kwargs["attached_encounter_id"])
            self.assertEqual("upload", call.kwargs["source"])

        # One audit row for the call — file names only, never the uploaded bytes.
        self.assertEqual(1, len(audit_rows))
        row = audit_rows[0]
        self.assertEqual("match_log.upload", row.action)
        self.assertEqual(5, row.workspace_id)
        self.assertEqual("tournament", row.entity_type)
        self.assertEqual(42, row.entity_id)
        self.assertEqual({"filenames": ["one.log", "two.log"]}, row.after_json)

        # One charge for the whole batch, carrying both dimensions the per-request
        # caps are compared against — not one charge per file.
        quota_mock.charge.assert_awaited_once()
        charge = quota_mock.charge.await_args
        self.assertEqual("stats.logs.upload", charge.args[1])
        self.assertEqual(5, charge.kwargs["workspace_id"])
        self.assertEqual(2, charge.kwargs["item_count"])
        self.assertEqual(2 * len(FINISHED_B64), charge.kwargs["size_bytes"])

    async def test_upload_rejects_unfinished_log_without_storing_it(self) -> None:
        rpc_logs._SF = _session_factory(SimpleNamespace(add=lambda row: None, rollback=AsyncMock()))

        with (
            patch.object(rpc_logs.auth, "require_tournament_id_permission", AsyncMock()),
            patch.object(uploads.upload_service._tournaments, "get", AsyncMock(return_value=CUP)),
            patch.object(uploads, "_validate_attached_encounter", AsyncMock(return_value=None)),
            patch.object(uploads.upload_service, "validate_log_filename", side_effect=lambda name: name),
            patch.object(uploads.upload_service, "resolve_auth_uploader_id", AsyncMock(return_value=777)),
            patch.object(
                uploads.upload_service,
                "store_uploaded_log_bytes",
                AsyncMock(
                    return_value=SimpleNamespace(
                        id=1, discipline="overwatch", filename="done.log", hint_encounter_id=None
                    )
                ),
            ) as store_mock,
            patch.object(uploads, "quota", SimpleNamespace(charge=AsyncMock())),
        ):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": _active_identity(),
                    "tournament_id": 42,
                    "files": [
                        {"filename": "done.log", "content_b64": FINISHED_B64},
                        {"filename": "live.log", "content_b64": UNFINISHED_B64},
                    ],
                },
                msg=None,
            )

        self.assertTrue(envelope["ok"], envelope)
        data = envelope["data"]
        self.assertEqual(["done.log"], [item["filename"] for item in data["uploaded"]])
        self.assertEqual(
            [
                {
                    "filename": "live.log",
                    "error": uploads.MATCH_NOT_FINISHED_MESSAGE,
                    "status": 400,
                    "fields": [
                        {
                            "field": None,
                            "msg": uploads.MATCH_NOT_FINISHED_MESSAGE,
                            "code": "log_match_not_finished",
                        }
                    ],
                }
            ],
            data["errors"],
        )
        self.assertEqual(["done.log"], [call.kwargs["filename"] for call in store_mock.await_args_list])

    async def test_upload_names_what_each_log_lacks_and_still_takes_it(self) -> None:
        rpc_logs._SF = _session_factory(SimpleNamespace(add=lambda row: None, rollback=AsyncMock()))
        kill = b"[00:01:00],kill,60,Home,Ana,Ana,Away,Bob,Genji,0,75,False,False\n"
        ultimate = b"[00:02:00],ultimate_charged,120,Home,Ana,Ana,0,1\n"
        job = SimpleNamespace(id=1, discipline="overwatch", filename="m.log", hint_encounter_id=None)
        with (
            patch.object(rpc_logs.auth, "require_tournament_id_permission", AsyncMock()),
            patch.object(uploads.upload_service._tournaments, "get", AsyncMock(return_value=CUP)),
            patch.object(uploads, "_validate_attached_encounter", AsyncMock(return_value=None)),
            patch.object(uploads.upload_service, "resolve_auth_uploader_id", AsyncMock(return_value=777)),
            patch.object(uploads.upload_service, "store_uploaded_log_bytes", AsyncMock(return_value=job)),
            patch.object(uploads, "quota", SimpleNamespace(charge=AsyncMock())),
        ):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": _active_identity(),
                    "tournament_id": 42,
                    "files": [
                        {"filename": f"{index}.log", "content_b64": base64.b64encode(FINISHED_LOG + rows).decode()}
                        for index, rows in enumerate((b"", kill, ultimate, kill + ultimate))
                    ],
                },
                msg=None,
            )

        self.assertEqual([], envelope["data"]["errors"])
        self.assertEqual(
            [["kills", "ultimates"], ["ultimates"], ["kills"], []],
            [item["missing_events"] for item in envelope["data"]["uploaded"]],
        )
        # The stored job keeps the name its bytes first came under; the answer names the file that was sent.
        self.assertEqual(
            ["0.log", "1.log", "2.log", "3.log"], [item["filename"] for item in envelope["data"]["uploaded"]]
        )

    async def _upload_without_log_create(
        self, *, captain: bool = False, caster_of: int | None = None, encounter_id: int | None = 9
    ) -> tuple[dict, AsyncMock]:
        rpc_logs._SF = _session_factory(SimpleNamespace(add=lambda row: None, rollback=AsyncMock()))
        refused = AsyncMock(side_effect=HTTPException(status_code=403, detail="Permission denied"))
        with (
            patch.object(rpc_logs.auth, "require_tournament_id_permission", refused),
            patch.object(rpc_logs.auth, "_get_tournament_workspace_id", AsyncMock(return_value=CUP.workspace_id)),
            patch.object(rpc_logs, "captains_tournament_encounter", AsyncMock(return_value=captain)) as check,
            patch.object(uploads.upload_service._tournaments, "get", AsyncMock(return_value=CUP)),
            patch.object(uploads, "_validate_attached_encounter", AsyncMock(return_value=SimpleNamespace(id=9))),
            patch.object(uploads.upload_service, "validate_log_filename", side_effect=lambda name: name),
            patch.object(uploads.upload_service, "resolve_auth_uploader_id", AsyncMock(return_value=777)),
            patch.object(
                uploads.upload_service,
                "store_uploaded_log_bytes",
                AsyncMock(
                    return_value=SimpleNamespace(id=1, discipline="overwatch", filename="m.log", hint_encounter_id=9)
                ),
            ),
            patch.object(uploads, "quota", SimpleNamespace(charge=AsyncMock())),
        ):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": _member_identity(caster_of, "cast", "control"),
                    "tournament_id": 42,
                    "encounter_id": encounter_id,
                    "files": [{"filename": "m.log", "content_b64": FINISHED_B64}],
                },
                msg=None,
            )
        return envelope, check

    async def test_captain_without_log_create_uploads_their_match(self) -> None:
        envelope, check = await self._upload_without_log_create(captain=True)
        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual(["m.log"], [item["filename"] for item in envelope["data"]["uploaded"]])
        self.assertEqual({"tournament_id": 42, "encounter_id": 9}, check.await_args.kwargs)

    async def test_non_captain_without_log_create_is_refused(self) -> None:
        envelope, _check = await self._upload_without_log_create()
        self.assertFalse(envelope["ok"], envelope)
        self.assertEqual("forbidden", envelope["error"]["code"])

    async def test_a_caster_uploads_a_match_of_his_community_and_nothing_wider(self) -> None:
        envelope, _check = await self._upload_without_log_create(caster_of=CUP.workspace_id)
        self.assertTrue(envelope["ok"], envelope)
        for refused in ({"caster_of": 6}, {"caster_of": CUP.workspace_id, "encounter_id": None}):
            with self.subTest(refused):
                envelope, _check = await self._upload_without_log_create(**refused)
                self.assertEqual("forbidden", envelope["error"]["code"])

    async def test_history_rejects_unknown_status(self) -> None:
        rpc_logs._SF = _session_factory(SimpleNamespace())

        with patch.object(rpc_logs.auth, "require_tournament_id_permission", AsyncMock()):
            envelope = await self.broker.handlers["rpc.stats.logs.history"](
                {
                    "identity": _active_identity(),
                    "query": {"tournament_id": ["42"], "status": ["burning"]},
                },
                msg=None,
            )

        self.assertFalse(envelope["ok"], envelope)
        self.assertEqual("unprocessable", envelope["error"]["code"])
        self.assertIn("status must be one of", envelope["error"]["message"])

    async def test_stats_returns_scope_wide_aggregate(self) -> None:
        """KPIs come from one aggregate over the whole scope, not the visible page."""
        session = SimpleNamespace(
            execute=AsyncMock(return_value=_Result(row=(11, 1, 2, 6, 1, 1, 3.5, "2026-07-30T10:00:00+00:00")))
        )
        rpc_logs._SF = _session_factory(session)

        with patch.object(rpc_logs.auth, "require_tournament_id_permission", AsyncMock()):
            envelope = await self.broker.handlers["rpc.stats.logs.stats"](
                {"identity": _active_identity(), "query": {"tournament_id": ["42"]}},
                msg=None,
            )

        self.assertTrue(envelope["ok"], envelope)
        data = envelope["data"]
        self.assertEqual(11, data["total"])
        self.assertEqual((1, 2, 6, 1), (data["pending"], data["processing"], data["done"], data["failed"]))
        self.assertEqual(1, data["awaiting_link"])
        self.assertEqual(3.5, data["avg_duration_seconds"])


MIX = SimpleNamespace(id=77, name="Friday mix", workspace_id=5, discipline="overwatch")


def _member_identity(workspace_id: int | None, resource: str, action: str) -> dict:
    """A signed-in non-superuser with one permission in ``workspace_id``, or none at all."""
    return {
        "user_id": 9,
        "sub": "9",
        "is_active": True,
        "is_superuser": False,
        "roles": [],
        "permissions": [],
        "workspaces": [
            {
                "workspace_id": workspace_id,
                "rbac_roles": [],
                "rbac_permissions": [{"resource": resource, "action": action}],
            }
        ]
        if workspace_id is not None
        else [],
    }


def _mix_identity(*, log_create: bool = False) -> dict:
    """``log_create`` grants workspace ``log.create`` on the mix's workspace."""
    return _member_identity(MIX.workspace_id if log_create else None, "log", "create")


class MixUploadRpcTests(IsolatedAsyncioTestCase):
    """The mix variant of ``rpc.stats.logs.upload`` (C1/D1/D11), against a stubbed store."""

    def setUp(self) -> None:
        self.broker = _FakeBroker()
        rpc_logs.register(self.broker, logging.getLogger("test"))
        self._original_sf = rpc_logs._SF
        self.audit_rows: list = []
        rpc_logs._SF = _session_factory(SimpleNamespace(add=self.audit_rows.append, rollback=AsyncMock()))

    def tearDown(self) -> None:
        rpc_logs._SF = self._original_sf

    async def _upload(self, data: dict, *, identity: dict | None = None, host: bool = False, lobby: int | None = None):
        """Returns ``(envelope, store_mock)``; ``host`` is what ``is_mix_host`` answers, ``lobby`` the resolved id."""

        async def store(*args, **kwargs):
            return SimpleNamespace(
                id=100,
                discipline="overwatch",
                filename=kwargs["filename"],
                hint_encounter_id=kwargs["attached_encounter_id"],
            )

        async def validate(session, *, custom_game_id=None, tournament_id=None, encounter_id):
            return None if encounter_id is None else SimpleNamespace(id=encounter_id)

        with (
            patch.object(uploads.upload_service._mixes, "get", AsyncMock(return_value=MIX)),
            patch.object(uploads, "is_mix_host", AsyncMock(return_value=host)),
            patch.object(uploads, "_validate_attached_encounter", AsyncMock(side_effect=validate)),
            patch.object(
                uploads.upload_service, "_resolve_lobby_encounter", AsyncMock(return_value=lobby)
            ) as resolve_mock,
            patch.object(uploads.upload_service, "resolve_auth_uploader_id", AsyncMock(return_value=777)),
            patch.object(
                uploads.upload_service, "store_uploaded_log_bytes", AsyncMock(side_effect=store)
            ) as store_mock,
            patch.object(uploads, "quota", SimpleNamespace(charge=AsyncMock())) as quota_mock,
        ):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": identity or _mix_identity(),
                    "files": [{"filename": "one.log", "content_b64": FINISHED_B64}],
                    **data,
                },
                msg=None,
            )
        self.resolve_mock, self.quota_mock = resolve_mock, quota_mock
        return envelope, store_mock

    async def test_host_uploads_to_a_mix_encounter(self) -> None:
        envelope, store_mock = await self._upload({"custom_game_id": "77", "encounter_id": "9"}, host=True)

        self.assertTrue(envelope["ok"], envelope)
        self.assertEqual([9], [item["attached_encounter_id"] for item in envelope["data"]["uploaded"]])
        kwargs = store_mock.await_args.kwargs
        self.assertEqual((77, 9), (kwargs["custom_game_id"], kwargs["attached_encounter_id"]))
        self.assertNotIn("tournament_id", kwargs)
        # Audit and quota are the mix's, in the mix's workspace.
        row = self.audit_rows[0]
        self.assertEqual(("custom_game", 77, 5), (row.entity_type, row.entity_id, row.workspace_id))
        self.assertEqual("Friday mix", row.entity_label)
        self.assertEqual(5, self.quota_mock.charge.await_args.kwargs["workspace_id"])
        self.resolve_mock.assert_not_awaited()

    async def test_lobby_index_resolves_server_side(self) -> None:
        envelope, store_mock = await self._upload({"custom_game_id": 77, "lobby_index": "1"}, host=True, lobby=31)

        self.assertTrue(envelope["ok"], envelope)
        self.resolve_mock.assert_awaited_once()
        self.assertEqual((77, 1), self.resolve_mock.await_args.args[1:])
        self.assertEqual(31, store_mock.await_args.kwargs["attached_encounter_id"])
        self.assertEqual([31], [item["attached_encounter_id"] for item in envelope["data"]["uploaded"]])

    async def test_workspace_log_create_holder_uploads_without_hosting(self) -> None:
        envelope, _ = await self._upload(
            {"custom_game_id": 77, "encounter_id": 9}, identity=_mix_identity(log_create=True), host=False
        )
        self.assertTrue(envelope["ok"], envelope)

    async def test_stranger_is_refused_and_nothing_is_charged_or_stored(self) -> None:
        envelope, store_mock = await self._upload({"custom_game_id": 77, "encounter_id": 9}, host=False)

        self.assertFalse(envelope["ok"], envelope)
        self.assertEqual("forbidden", envelope["error"]["code"])
        store_mock.assert_not_awaited()
        self.quota_mock.charge.assert_not_awaited()

    async def test_unknown_mix_is_404(self) -> None:
        with patch.object(uploads.upload_service._mixes, "get", AsyncMock(return_value=None)):
            envelope = await self.broker.handlers["rpc.stats.logs.upload"](
                {
                    "identity": _mix_identity(),
                    "custom_game_id": 1,
                    "encounter_id": 9,
                    "files": [{"filename": "one.log", "content_b64": FINISHED_B64}],
                },
                msg=None,
            )
        self.assertEqual(("not_found", "Mix not found"), (envelope["error"]["code"], envelope["error"]["message"]))

    async def test_owner_and_target_arguments_must_be_exactly_one_each(self) -> None:
        for data in (
            {},  # no owner
            {"tournament_id": 42, "custom_game_id": 77, "encounter_id": 9},  # two owners
            {"custom_game_id": 77},  # no target
            {"custom_game_id": 77, "encounter_id": 9, "lobby_index": 0},  # two targets
            {"custom_game_id": 77, "lobby_index": -1},
            {"custom_game_id": 77, "lobby_index": "x"},
        ):
            with self.subTest(data=data):
                envelope, store_mock = await self._upload(data, host=True)
                self.assertEqual("unprocessable", envelope["error"]["code"], envelope)
                store_mock.assert_not_awaited()


class MixLobbyResolutionTests(IsolatedAsyncioTestCase):
    """D11: the lobby's live encounter, else the newest recorded one, else ``no_mix_match``."""

    async def _resolve(self, *, live: int | None, newest: int | None) -> int:
        service = uploads.UploadService(rounds=SimpleNamespace(newest_id_for_lobby=AsyncMock(return_value=newest)))
        session = SimpleNamespace(scalar=AsyncMock(return_value=live))
        return await service._resolve_lobby_encounter(session, 77, 0)

    async def test_live_encounter_wins_over_a_recorded_one(self) -> None:
        self.assertEqual(5, await self._resolve(live=5, newest=4))

    async def test_recorded_encounter_serves_once_record_cleared_the_live_pointer(self) -> None:
        self.assertEqual(4, await self._resolve(live=None, newest=4))

    async def test_a_lobby_with_neither_is_422_no_mix_match(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            await self._resolve(live=None, newest=None)
        self.assertEqual((422, "no_mix_match"), (ctx.exception.status_code, ctx.exception.detail))


class ValidateAttachedEncounterTests(IsolatedAsyncioTestCase):
    async def test_rejects_encounter_from_another_tournament(self) -> None:
        session = SimpleNamespace(
            execute=AsyncMock(return_value=_Result(SimpleNamespace(id=9, tournament_id=99, name="A vs B")))
        )

        with self.assertRaises(HTTPException) as ctx:
            await admin_reads._validate_attached_encounter(session, tournament_id=42, encounter_id=9)

        self.assertEqual(400, ctx.exception.status_code)
        self.assertIn("does not belong", ctx.exception.detail)

    async def test_returns_none_when_no_encounter_attached(self) -> None:
        session = SimpleNamespace(execute=AsyncMock())
        result = await admin_reads._validate_attached_encounter(session, tournament_id=42, encounter_id=None)
        self.assertIsNone(result)
        session.execute.assert_not_awaited()

    async def test_mix_path_accepts_only_that_mixs_encounter(self) -> None:
        encounters = SimpleNamespace(get_any_owner=AsyncMock(return_value=SimpleNamespace(id=9, custom_game_id=77)))
        with patch.object(admin_reads, "EncounterRepository", return_value=encounters):
            found = await admin_reads._validate_attached_encounter(SimpleNamespace(), custom_game_id=77, encounter_id=9)
            self.assertEqual(9, found.id)
            for other in (SimpleNamespace(id=9, custom_game_id=78), SimpleNamespace(id=9, custom_game_id=None), None):
                encounters.get_any_owner.return_value = other
                with self.assertRaises(HTTPException) as ctx:
                    await admin_reads._validate_attached_encounter(SimpleNamespace(), custom_game_id=77, encounter_id=9)
                self.assertEqual((404, "Encounter not found"), (ctx.exception.status_code, ctx.exception.detail))


class MatchLogOversizeMessageTests(IsolatedAsyncioTestCase):
    def test_under_cap_is_silent(self) -> None:
        from src.services.match_logs.limits import match_log_oversize_message

        self.assertIsNone(match_log_oversize_message(10, 10))

    def test_over_cap_names_the_file_when_given(self) -> None:
        from src.services.match_logs.limits import match_log_oversize_message

        self.assertEqual(
            "Log file exceeds the maximum size of 10 bytes",
            match_log_oversize_message(11, 10),
        )
        self.assertEqual(
            "Log file a.log exceeds the maximum size of 10 bytes",
            match_log_oversize_message(11, 10, filename="a.log"),
        )


class MissingEventsTests(IsolatedAsyncioTestCase):
    async def test_a_stored_upload_tells_its_ingest_request_what_the_log_lacks(self) -> None:
        cup = SimpleNamespace(id=42, workspace_id=5, discipline="overwatch")
        job = SimpleNamespace(id=100, discipline="overwatch")
        service = uploads.UploadService(
            repo=SimpleNamespace(create_or_get=AsyncMock(return_value=(job, False))),
            tournaments=SimpleNamespace(get=AsyncMock(return_value=cup)),
        )
        with (
            patch.object(uploads, "lock_object", AsyncMock()),
            patch.object(uploads, "enqueue_ingest_request", AsyncMock()) as request,
        ):
            await service.store_uploaded_log_bytes(
                SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock()),
                s3=SimpleNamespace(put_object=AsyncMock(return_value=True)),
                tournament_id=42,
                filename="m.log",
                content=FINISHED_LOG,
                source="discord",
                message_id=6,
            )
        self.assertEqual(["kills", "ultimates"], request.await_args.kwargs["missing_events"])

    async def test_the_console_asks_only_about_recent_done_raw_logs(self) -> None:
        from src.services.ingest.jobs import raw_ref_for

        now = datetime.now(UTC)

        def job(job_id: int, **changes: object) -> SimpleNamespace:
            row = {
                "discipline": "overwatch",
                "status": "done",
                "source_kind": "upload",
                "raw_ref": "logs/42/hash",
                "created_at": now,
            }
            return SimpleNamespace(id=job_id, **{**row, **changes})

        silent = [
            job(1, created_at=now - timedelta(days=15)),
            job(2, status="failed"),
            job(3, source_kind="external"),
            job(4, source_kind="historical_reference"),
            job(7, raw_ref=raw_ref_for(5, "hash")),
        ]
        session = SimpleNamespace(execute=AsyncMock(return_value=[(5, [None]), (6, ["kill", "ultimate_end"])]))
        self.assertEqual({}, await admin_reads.missing_events(session, silent))
        session.execute.assert_not_awaited()

        found = await admin_reads.missing_events(session, [*silent, job(5), job(6, source_kind="discord")])
        self.assertEqual({5: ["kills", "ultimates"]}, found)
        asked = session.execute.await_args.args[0].compile().params["ingest_job_id_1"]
        self.assertEqual([5, 6], sorted(asked))


class MatchLogRowTypesTests(IsolatedAsyncioTestCase):
    def test_reads_the_event_column_only(self) -> None:
        from src.services.match_logs.limits import match_log_row_types

        self.assertEqual({"match_start", "match_end"}, match_log_row_types(FINISHED_LOG))
        self.assertEqual({"match_start", "round_start"}, match_log_row_types(UNFINISHED_LOG))
        self.assertEqual(set(), match_log_row_types(b""))
        # A player literally named "match_end" is data, not the event.
        self.assertEqual({"player_joined"}, match_log_row_types(b"0,player_joined,1,Home,match_end\n"))


def _numbered_log(*cells: str) -> bytes:
    """A finished log whose ``owt_match`` row carries ``cells`` after the match time."""
    row = ",".join(["[00:00:00] ", "owt_match", "0", *cells])
    return FINISHED_LOG.replace(b"0,match_end", f"{row}\n0,match_end".encode())


class LobbyMatchNumberTests(IsolatedAsyncioTestCase):
    def test_reads_the_number_our_lobby_code_wrote(self) -> None:
        from src.services.match_logs.limits import lobby_match_number

        self.assertEqual(812, lobby_match_number(_numbered_log("1.0", "812")))
        self.assertEqual(812, lobby_match_number(_numbered_log("1.0", " 812 ").replace(b"\n", b"\r\n")))
        self.assertEqual(2**31 - 1, lobby_match_number(_numbered_log("1.0", str(2**31 - 1))))

    def test_anything_else_is_no_number(self) -> None:
        from src.services.match_logs.limits import lobby_match_number

        self.assertIsNone(lobby_match_number(FINISHED_LOG))
        self.assertIsNone(lobby_match_number(_numbered_log("1.0")))
        for text in ("", "0", "812a", "8.12", "-812", "+812", "٨١٢", str(2**31), "9" * 20, "9" * 5000):
            with self.subTest(text[:20]):
                self.assertIsNone(lobby_match_number(_numbered_log("1.0", text)))
        # A player literally named "owt_match" is data, not the row.
        self.assertIsNone(lobby_match_number(FINISHED_LOG + b"0,kill,9,Home,owt_match,0,1.0,812\n"))

    async def test_the_upload_keeps_the_number_and_takes_a_log_with_a_broken_one(self) -> None:
        owner = SimpleNamespace(id=42, workspace_id=5, discipline="overwatch")
        job = SimpleNamespace(id=100, discipline="overwatch")
        for text, number in (("812", 812), ("x", None)):
            repo = SimpleNamespace(create_or_get=AsyncMock(return_value=(job, False)))
            service = uploads.UploadService(repo=repo, tournaments=SimpleNamespace(get=AsyncMock(return_value=owner)))
            with (
                self.subTest(text),
                patch.object(uploads, "lock_object", AsyncMock()),
                patch.object(uploads, "enqueue_ingest_request", AsyncMock()),
            ):
                stored = await service.store_uploaded_log_bytes(
                    SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock()),
                    s3=SimpleNamespace(put_object=AsyncMock(return_value=True)),
                    tournament_id=42,
                    filename="one.log",
                    content=_numbered_log("1.0", text),
                    source="upload",
                )
                self.assertIs(job, stored)
                self.assertEqual(number, repo.create_or_get.await_args.kwargs["lobby_encounter_id"])
