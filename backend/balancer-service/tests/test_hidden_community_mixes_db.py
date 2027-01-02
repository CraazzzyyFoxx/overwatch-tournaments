"""A hidden community's mixes are read by its members only, against a real Postgres.

Everyone else gets an empty list and scoreboard, and the 404 of a missing mix from every read that names one. Joining
makes a player a member, so the site's own join is closed to outsiders too; the bot's calls stay open, because its card
stands in the community's Discord.
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
for candidate in (str(REPO_BACKEND_ROOT), str(REPO_BACKEND_ROOT / "balancer-service")):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

import sqlalchemy as sa  # noqa: E402

from shared import models  # noqa: E402
from shared.core.errors import BaseAPIException  # noqa: E402
from shared.models.identity.oauth import OAuthConnection  # noqa: E402
from shared.services import team_format  # noqa: E402
from shared.services.chat import ChatRoom  # noqa: E402
from shared.tests.encounter_writer_case import EncounterWriterCase  # noqa: E402
from src.rpc import custom  # noqa: E402
from src.rpc import draft as draft_rpc  # noqa: E402
from src.services.account_links import required_link_providers  # noqa: E402
from src.services.draft.chat_access import draft_chat_service  # noqa: E402
from src.services.draft.lifecycle import lifecycle_service  # noqa: E402
from src.services.mix_rounds import (  # noqa: E402
    MixMatchDraft,
    MixMatchSeat,
    MixResultDraft,
    record_mix_result,
    start_mix_match,
)

MISSING = 2_000_000_000


class _Broker:
    def __init__(self) -> None:
        self.handlers: dict = {}

    def subscriber(self, subject: str):
        def decorator(function):
            self.handlers[subject] = function
            return function

        return decorator


class _Quiet:
    def warning(self, *args, **kwargs) -> None:
        return None

    def exception(self, *args, **kwargs) -> None:
        return None


class HiddenCommunityMixesTests(EncounterWriterCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.handlers: dict = {}
        for module in (custom, draft_rpc):
            self.addCleanup(setattr, module, "_SF", module._SF)
            module._SF = self.Session
            broker = _Broker()
            module.register(broker, _Quiet())
            self.handlers |= broker.handlers
        async with self.Session() as s:
            self.mix_id = (await self.mix_encounter(s)).custom_game_id  # brings the mix and its rule
            mix = await s.get_one(models.CustomGame, self.mix_id)
            mix.self_signup = "pool"
            await s.execute(sa.delete(models.Encounter).where(models.Encounter.custom_game_id == self.mix_id))
            s.add(models.CustomGameLobby(custom_game_id=self.mix_id, lobby_index=0))
            # One recorded match: the scoreboard and the history have something to hide.
            m0, m1 = self.ids["m0"], self.ids["m1"]
            played = await start_mix_match(
                s,
                MixMatchDraft(
                    custom_game_id=self.mix_id,
                    workspace_id=self.ids["ws"],
                    discipline="overwatch",
                    scoring_rule_id=mix.scoring_rule_id,
                    map_id=None,
                    names=("A", "B"),
                    seats=(
                        (MixMatchSeat(m0, "P0", "tank", 3000, is_captain=True),),
                        (MixMatchSeat(m1, "P1", "tank", 2900, is_captain=True),),
                    ),
                ),
            )
            await record_mix_result(
                s,
                MixResultDraft(
                    encounter_id=played.id,
                    lobby_index=0,
                    names=("A", "B"),
                    lineup_first_team=frozenset({m0}),
                    winner=1,
                    points_per_win_applied=None,
                    rank_deltas={},
                    busy=frozenset(),
                    recorder_player_id=self.users[0],
                ),
            )
            draft = await lifecycle_service.create_session(
                s,
                custom_game_id=self.mix_id,
                lobby_index=0,
                workspace_id=self.ids["ws"],
                shape=await team_format.custom_game_slot_shape(s, mix),
            )
            self.draft_id = draft.id
            # A newcomer: an account with a player and every link a signup asks for, but no membership here.
            player = await s.get_one(models.User, self.users[3])
            account = models.AuthUser(username=player.name, email=f"{player.name}@example.test", is_active=True)
            s.add(account)
            await s.flush()
            player.auth_user_id = account.id
            await s.execute(sa.delete(models.WorkspaceMember).where(models.WorkspaceMember.id == self.ids["m3"]))
            s.add_all(
                OAuthConnection(
                    auth_user_id=account.id,
                    provider=provider,
                    provider_user_id=f"{provider}-{account.id}",
                    username=f"{provider}-{account.id}",
                )
                for provider in required_link_providers("overwatch")
            )
            await s.commit()
            self.newcomer = account.id
        await self._hide()

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(
                sa.text("DELETE FROM event_outbox WHERE payload_json->>'custom_game_id' = :id"),
                {"id": str(self.mix_id)},
            )
            await s.execute(
                sa.text("DELETE FROM event_outbox WHERE payload_json->>'workspace_id' = :id"),
                {"id": str(self.ids["ws"])},
            )
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id == self.newcomer))
            await s.commit()
        await super().asyncTearDown()

    async def _hide(self, hidden: bool = True) -> None:
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Workspace).where(models.Workspace.id == self.ids["ws"]).values(is_hidden=hidden)
            )
            await s.commit()

    def _identity(self, **extra) -> dict:
        return {"user_id": self.newcomer, "is_active": True, **extra}

    def _viewers(self) -> dict[str, dict | None]:
        return {"anonymous": None, "outsider": self._identity(workspaces=[{"workspace_id": MISSING}])}

    def _insiders(self) -> dict[str, dict]:
        return {
            "member": self._identity(workspaces=[{"workspace_id": self.ids["ws"]}]),
            "superuser": self._identity(is_superuser=True),
        }

    async def _ask(self, subject: str, identity: dict | None, **data) -> dict:
        return await self.handlers[subject]({"workspace_id": self.ids["ws"], **data, "identity": identity}, None)

    def _named_reads(self) -> dict[str, dict]:
        return {
            "rpc.balancer.custom.get": {"workspace_id": None, "custom_game_id": self.mix_id},
            "rpc.balancer.custom.match_history": {"id": self.mix_id},
            "rpc.balancer.custom.rotation": {"id": self.mix_id},
            "rpc.balancer.draft.session_get": {"id": self.draft_id},
            "rpc.balancer.draft.session_board": {"id": self.draft_id},
        }

    async def _missing(self, subject: str, identity: dict | None, data: dict) -> dict:
        """What a visible community answers for an id that does not exist."""
        await self._hide(False)
        reply = await self._ask(subject, identity, **{key: value and MISSING for key, value in data.items()})
        await self._hide()
        return reply["error"]

    async def test_an_outsider_gets_the_answer_of_a_missing_mix(self) -> None:
        for subject, data in self._named_reads().items():
            for who, identity in self._viewers().items():
                with self.subTest(subject=subject, viewer=who):
                    refused = await self._ask(subject, identity, **data)
                    self.assertEqual("not_found", refused["error"]["code"], refused)
                    self.assertEqual(await self._missing(subject, identity, data), refused["error"])

    async def test_the_signed_in_reads_answer_an_outsider_the_same(self) -> None:
        """Not a 403: it would tell that the mix, the draft or the pick exists."""
        async with self.Session() as s:
            team = models.DraftTeam(session_id=self.draft_id, name="A", draft_position=1)
            s.add(team)
            await s.flush()
            pick = models.DraftPick(
                session_id=self.draft_id, draft_team_id=team.id, round_no=1, pick_in_round=1, overall_no=1
            )
            s.add(pick)
            await s.commit()
        outsider = self._viewers()["outsider"]
        draft = {"id": self.draft_id}
        for subject, data in {
            "rpc.balancer.custom.ingest_status": {"id": self.mix_id},
            "rpc.balancer.draft.feasibility": draft,
            "rpc.balancer.draft.suggestions": draft,
            "rpc.balancer.draft.journal": draft,
            "rpc.balancer.draft.team_fit": {**draft, "team_id": team.id},
            "rpc.balancer.draft.queue_get": {**draft, "team_id": team.id},
            "rpc.balancer.draft.pick_options": {"id": pick.id},
        }.items():
            with self.subTest(subject=subject):
                refused = await self._ask(subject, outsider, **data)
                self.assertEqual("not_found", refused["error"]["code"], refused)
                self.assertEqual(await self._missing(subject, outsider, data), refused["error"])

    async def test_a_member_and_a_superuser_read_everything(self) -> None:
        for subject, data in self._named_reads().items():
            for who, identity in self._insiders().items():
                with self.subTest(subject=subject, viewer=who):
                    self.assertTrue((reply := await self._ask(subject, identity, **data))["ok"], reply)

    async def test_the_list_and_the_scoreboard_are_empty_for_an_outsider(self) -> None:
        for who, identity in self._viewers().items():
            with self.subTest(viewer=who):
                page = await self._ask("rpc.balancer.custom.list", identity)
                board = await self._ask("rpc.balancer.custom.stats", identity)
                self.assertEqual({"items": [], "next_before_id": None}, page["data"])
                self.assertEqual({"since": None, "members": [], "mixes": 0, "matches": 0}, board["data"])
        member = self._insiders()["member"]
        page = await self._ask("rpc.balancer.custom.list", member)
        board = await self._ask("rpc.balancer.custom.stats", member)
        self.assertEqual([self.mix_id], [item["id"] for item in page["data"]["items"]])
        self.assertEqual((1, 1), (board["data"]["mixes"], board["data"]["matches"]))

    async def test_a_visible_communitys_mixes_stay_public(self) -> None:
        await self._hide(False)
        for subject, data in self._named_reads().items():
            with self.subTest(subject=subject):
                self.assertTrue((reply := await self._ask(subject, None, **data))["ok"], reply)
        self.assertEqual(1, len((await self._ask("rpc.balancer.custom.list", None))["data"]["items"]))
        self.assertEqual(1, (await self._ask("rpc.balancer.custom.stats", None))["data"]["matches"])

    async def test_the_draft_chat_is_closed_to_outsiders(self) -> None:
        room = ChatRoom.draft(self.draft_id)
        async with self.Session() as s:
            with self.assertRaises(BaseAPIException) as refused:
                await draft_chat_service.envelope(s, None, room, after_id=None, limit=50)
        self.assertEqual(404, refused.exception.status_code)
        await self._hide(False)
        async with self.Session() as s:
            await draft_chat_service.envelope(s, None, room, after_id=None, limit=50)

    async def test_the_site_refuses_every_self_service_call_of_an_outsider(self) -> None:
        outsider = self._viewers()["outsider"]
        for action, payload in (
            ("self_get", None),
            ("self_join", None),
            ("self_leave", None),
            ("self_update", {"is_flex": True}),
            ("self_away", {"away": True}),
        ):
            # Naming no workspace does not make a caller the bot.
            for workspace_id in (self.ids["ws"], None):
                with self.subTest(action=action, workspace_id=workspace_id):
                    reply = await self._ask(
                        f"rpc.balancer.custom.{action}",
                        outsider,
                        workspace_id=workspace_id,
                        id=self.mix_id,
                        payload=payload or {},
                    )
                    self.assertEqual("not_found", reply["error"]["code"], reply)
        self.assertEqual(0, await self._memberships())

    async def test_the_bot_still_serves_a_newcomer(self) -> None:
        """``/mix seat`` names the guild's workspace, the card's button none; signing up makes the newcomer a member."""
        newcomer = {"custom_game_id": self.mix_id, "identity": self._identity(credential_type="discord")}
        seat = await self.handlers["rpc.balancer.custom.self_get"]({**newcomer, "workspace_id": self.ids["ws"]}, None)
        self.assertTrue(seat["ok"], seat)
        self.assertIsNone(seat["data"]["seat"])
        reply = await self.handlers["rpc.balancer.custom.self_join"](newcomer, None)
        self.assertTrue(reply["ok"], reply)
        self.assertIsNotNone(reply["data"]["seat"])
        self.assertEqual(1, await self._memberships())

    async def test_an_api_key_runs_its_owners_mix_only_with_the_scope(self) -> None:
        """Through both host checks: ``_require_mix`` for the mix's own writes, ``is_mix_host`` for its draft."""
        async with self.Session() as s:
            (await s.get_one(models.CustomGame, self.mix_id)).host_user_id = self.newcomer
            await s.commit()

        def host(credential: str, *actions: str) -> dict:
            permissions = [{"resource": "custom_game", "action": action} for action in actions]
            workspace = {"workspace_id": self.ids["ws"], "rbac_permissions": permissions}
            return self._identity(credential_type=credential, workspaces=[workspace])

        requests = {
            "rpc.balancer.custom.rename": {"custom_game_id": self.mix_id, "payload": {"name": "Renamed"}},
            "rpc.balancer.draft.journal": {"id": self.draft_id},
        }
        for who, identity, allowed in (
            ("session", host("access_token"), True),
            ("bot", host("discord"), True),
            ("key with the scope", host("api_key", "update"), True),
            ("key without it", host("api_key", "create"), False),
        ):
            for subject, data in requests.items():
                with self.subTest(who=who, subject=subject):
                    reply = await self._ask(subject, identity, **data)
                    self.assertEqual(allowed, reply["ok"], reply)
                    if not allowed:
                        self.assertEqual("forbidden", reply["error"]["code"])

    async def _memberships(self) -> int:
        async with self.Session() as s:
            return await s.scalar(
                sa.select(sa.func.count())
                .select_from(models.WorkspaceMember)
                .where(
                    models.WorkspaceMember.workspace_id == self.ids["ws"],
                    models.WorkspaceMember.player_id == self.users[3],
                )
            )
