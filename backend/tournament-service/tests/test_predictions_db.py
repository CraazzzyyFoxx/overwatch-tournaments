"""Podium predictions on the real Postgres: the state, the save, the points, both tables, both
notifications and who may see any of it."""

from __future__ import annotations

import asyncio
import itertools
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.domain.flow.validate import FlowEdgeSpec, FlowNodeSpec
from shared.services.encounter.participants import active_teams
from shared.services.encounter.result import reopen
from shared.services.participant_result import write_participant_results
from src.rpc import _helpers as rpc_helpers
from src.rpc import predictions
from src.services.flow.engine import flow_engine
from src.services.flow.lifecycle import flow_node_service
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.prediction import _first_playoff, prediction_service
from tests._encounter_layer import EncounterLayerCase
from tests._rpc_fakes import CapturingBroker, make_identity

NOW = datetime(2026, 12, 1, tzinfo=UTC)


class PredictionCase(EncounterLayerCase):
    """Four tournament-wide teams ``t0``..``t3`` and the accounts ``a``..``e``, only ``a`` linked to a player."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        broker = CapturingBroker()
        predictions.register(broker, SimpleNamespace(exception=self._unexpected))
        self.handlers = broker.handlers
        self.tag = f"prediction-{self.tournament_id}"
        async with self.Session() as s:
            accounts = {
                key: models.AuthUser(email=f"{key}-{self.tag}@example.test", username=f"{key}-{self.tag}")
                for key in "abcde"
            }
            s.add_all(accounts.values())
            await s.flush()
            self.users = {key: account.id for key, account in accounts.items()}
            players = [models.User(name=f"{self.tag}-p{index}") for index in range(4)]
            players[0].auth_user_id = self.users["a"]
            s.add_all(players)
            await s.flush()
            self.player_ids = [player.id for player in players]
            members = [models.WorkspaceMember(workspace_id=self.workspace_id, player_id=p.id) for p in players]
            s.add_all(members)
            await s.flush()
            self.members = [member.id for member in members]
            await s.commit()

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(
                sa.delete(models.Notification).where(models.Notification.source_workspace_id == self.workspace_id)
            )
            await s.execute(sa.delete(models.EventOutbox).where(self._about_this_tournament()))
            await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == self.workspace_id))
            await s.execute(sa.delete(models.User).where(models.User.id.in_(self.player_ids)))
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(self.users.values())))
            await s.commit()
        await super().asyncTearDown()

    @staticmethod
    def _unexpected(*args: object, **kwargs: object) -> None:
        raise  # noqa: PLE0704 -- called from the handler's ``except``: an unmapped error is the test's failure

    def _about_this_tournament(self) -> sa.ColumnElement[bool]:
        payload = models.EventOutbox.payload_json
        return sa.or_(
            payload["tournament_id"].as_string() == str(self.tournament_id),
            payload["workspace_id"].as_string() == str(self.workspace_id),
        )

    async def call(self, subject: str, *, user: str | None = None, member: bool = False, **data: object) -> dict:
        workspaces = [{"workspace_id": self.workspace_id, "rbac_roles": [], "rbac_permissions": []}] if member else []
        if user is not None:
            data["identity"] = make_identity(user_id=self.users[user], workspaces=workspaces)
        data.setdefault("id", str(self.tournament_id))
        with patch.object(rpc_helpers.db, "async_session_maker", self.Session):
            return await self.handlers[f"rpc.tournament.{subject}"](data, None)

    async def read(self, user: str | None = None) -> dict:
        answer = await self.call("predictions_get", user=user)
        self.assertTrue(answer["ok"], answer)
        return answer["data"]

    async def put(self, user: str, *teams: int, **payload: int) -> dict:
        payload["team_ids"] = [self.teams[index] for index in teams]
        return await self.call("predictions_put_mine", user=user, payload=payload)

    async def predict(self, user: str, *teams: int, **payload: int) -> None:
        answer = await self.put(user, *teams, **payload)
        self.assertTrue(answer["ok"], answer)

    async def table(self, subject: str = "predictions_leaderboard", **query: list[str]) -> dict:
        ids = {} if subject == "predictions_leaderboard" else {"id": str(self.workspace_id)}
        answer = await self.call(subject, query=query, **ids)
        self.assertTrue(answer["ok"], answer)
        return answer["data"]

    async def change(self, *statements: sa.Executable) -> None:
        async with self.Session() as s:
            for statement in statements:
                await s.execute(statement)
            await s.commit()

    async def set_tournament(self, **values: object) -> None:
        await self.change(
            sa.update(models.Tournament).where(models.Tournament.id == self.tournament_id).values(**values)
        )

    async def _broadcasts(self) -> list[dict]:
        async with self.Session() as s:
            payloads = await s.scalars(
                sa.select(models.EventOutbox.payload_json).where(
                    self._about_this_tournament(),
                    models.EventOutbox.payload_json["kind"].as_string() == "predictions.opened",
                )
            )
            return list(payloads)

    async def finish(self, places: dict[int, int | None], **values: object) -> None:
        """Finish the tournament with ``places``: team index to place, one member per team."""
        await self.change(
            sa.delete(models.ParticipantResult).where(models.ParticipantResult.tournament_id == self.tournament_id),
            sa.insert(models.ParticipantResult).values(
                [
                    {
                        "tournament_id": self.tournament_id,
                        "workspace_member_id": self.members[index],
                        "final_team_id": self.teams[index],
                        "placement": place,
                        "field_size": 4,
                    }
                    for index, place in places.items()
                ]
            ),
        )
        await self.set_tournament(is_finished=True, status=enums.TournamentStatus.COMPLETED, **values)

    async def formation(self, status: str, *, completed_at: datetime | None = None, teams: tuple[int, ...] = ()) -> int:
        """A formation node owning ``teams`` (their indexes)."""
        async with self.Session() as s:
            node = models.FlowNode(
                tournament_id=self.tournament_id, kind="formation", name="F", status=status, completed_at=completed_at
            )
            s.add(node)
            await s.flush()
            await s.execute(
                sa.update(models.Team)
                .where(models.Team.id.in_([self.teams[index] for index in teams]))
                .values(formation_node_id=node.id)
            )
            await s.commit()
            return node.id


class StateTests(PredictionCase):
    async def test_open_until_a_match_of_these_teams_starts(self) -> None:
        """Every start signal closes the predictions; everything short of a start leaves them open."""

        async def ready(encounter_id: int, seats: int) -> None:
            async with self.Session() as s:
                for seat in (await active_teams(s, encounter_id))[:seats]:
                    s.add(models.EncounterReadiness(encounter_id=encounter_id, encounter_team_id=seat.id))
                await s.commit()

        async def pick_ban(encounter_id: int, started_at: datetime | None) -> None:
            async with self.Session() as s:
                s.add(
                    models.PickBanSession(
                        encounter_id=encounter_id,
                        kind=enums.PickBanKind.MAP,
                        pool_json={},
                        seed_source=enums.VetoSeedSource.FALLBACK_FIRST_SLOT,
                        resolved_sequence_json=[],
                        ruleset_json={},
                        started_at=started_at,
                    )
                )
                await s.commit()

        async def revert(encounter_id: int) -> None:
            async with self.Session() as s:
                encounter = await s.get_one(models.Encounter, encounter_id)
                await reopen(s, encounter, actor_user_id=None, reason="test")
                await s.commit()

        cases = {
            "nothing yet": ("open", {}, None),
            "only scheduled": ("open", {"scheduled_at": NOW - timedelta(days=1)}, None),
            "one captain ready": ("open", {}, lambda e: ready(e, 1)),
            "both captains ready": ("closed", {}, lambda e: ready(e, 2)),
            "a pick-ban that has not started": ("open", {}, lambda e: pick_ban(e, None)),
            "a running pick-ban": ("closed", {}, lambda e: pick_ban(e, NOW)),
            "started": ("closed", {"started_at": NOW}, None),
            "completed": (
                "closed",
                {
                    "status": enums.EncounterStatus.COMPLETED,
                    "result_status": enums.EncounterResultStatus.CONFIRMED,
                    "result_source": enums.EncounterResultSource.IMPORT,
                },
                None,
            ),
            "a reverted result": ("closed", {"scores": (2, 0)}, revert),
        }
        for name, (expected, columns, act) in cases.items():
            with self.subTest(name):
                encounter_id = await self.encounter(0, 1, **columns)
                if act is not None:
                    await act(encounter_id)
                self.assertEqual(expected, (await self.read())["state"])
                await self.change(sa.delete(models.Encounter).where(models.Encounter.id == encounter_id))

    async def test_a_match_without_these_teams_does_not_close(self) -> None:
        await self.encounter(None, None, started_at=NOW)
        self.assertEqual("open", (await self.read())["state"])

    async def test_three_places_or_as_many_as_there_are_teams(self) -> None:
        body = await self.read()
        self.assertEqual((3, self.teams), (body["places"], body["team_ids"]))
        await self.change(sa.delete(models.Team).where(models.Team.id.in_(self.teams[2:])))
        self.assertEqual(2, (await self.read())["places"])
        await self.predict("a", 1, 0)
        await self.change(sa.delete(models.Team).where(models.Team.id == self.teams[1]))
        body = await self.read("a")
        self.assertEqual(("unavailable", 0, [], None), (body["state"], body["places"], body["team_ids"], body["mine"]))

    async def test_the_last_completed_formation_decides_the_teams(self) -> None:
        await self.formation("completed", completed_at=NOW, teams=(0, 1))
        self.assertEqual("open", (await self.read())["state"])
        await self.predict("a", 0, 1, 2)
        await self.predict("b", 2, 3, 0)

        second = await self.formation("forming", teams=(2,))
        self.assertEqual("unavailable", (await self.read())["state"])
        self.assertEqual("conflict", (await self.put("a", 0, 1, 2))["error"]["code"])

        await self.change(
            sa.update(models.FlowNode)
            .where(models.FlowNode.id == second)
            .values(status="completed", completed_at=NOW + timedelta(hours=1))
        )
        body = await self.read("a")
        # The second formation's own team and the one added by hand, which belongs to no formation.
        self.assertEqual(("open", self.teams[2:]), (body["state"], body["team_ids"]))
        self.assertEqual([(3, self.teams[2])], [(p["place"], p["team_id"]) for p in body["mine"]["picks"]])
        self.assertEqual("unprocessable", (await self.put("a", 0, 1))["error"]["code"])
        await self.predict("a", 3, 2)

    async def test_a_formation_completed_without_a_time_is_the_earlier_one(self) -> None:
        await self.formation("completed", completed_at=NOW, teams=(0, 1))
        await self.formation("completed", teams=(2, 3))
        self.assertEqual(self.teams[:2], (await self.read())["team_ids"])

    async def test_finished_needs_final_places(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.set_tournament(is_finished=True, status=enums.TournamentStatus.COMPLETED)
        body = await self.read("a")
        self.assertEqual(("closed", None, None), (body["state"], body["mine"]["points"], body["mine"]["rank"]))
        await self.finish({0: 1})
        self.assertEqual("finished", (await self.read())["state"])

    async def test_an_archived_tournament_nobody_predicted_has_no_predictions(self) -> None:
        await self.finish({0: 1})
        await self.set_tournament(status=enums.TournamentStatus.ARCHIVED)
        self.assertEqual("unavailable", (await self.read())["state"])

    async def test_a_personal_final_is_not_predicted(self) -> None:
        async with self.Session() as s:
            table = models.FlowNode(
                tournament_id=self.tournament_id,
                kind="aggregate",
                name="A",
                status="pending",
                config={"unit": "players", "score": {"preset": "stage_points"}, "mode": "sum_all"},
            )
            board = models.FlowNode(tournament_id=self.tournament_id, kind="leaderboard", name="L", status="pending")
            s.add_all([table, board])
            await s.flush()
            s.add(
                models.FlowEdge(
                    tournament_id=self.tournament_id,
                    source_node_id=table.id,
                    source_port="ranking",
                    target_node_id=board.id,
                    target_port="ranking",
                )
            )
            await s.commit()
        self.assertEqual("unavailable", (await self.read())["state"])

    async def test_a_scrim_container_is_not_predicted(self) -> None:
        encounter_id = await self.encounter(0, 1)
        self.assertEqual("open", (await self.read())["state"])
        async with self.Session() as s:
            s.add(
                models.ScrimRoom(
                    token=self.tag[:32],
                    label="room",
                    workspace_id=self.workspace_id,
                    tournament_id=self.tournament_id,
                    stage_id=self.stage_id,
                    encounter_id=encounter_id,
                    created_by_auth_user_id=self.users["a"],
                )
            )
            await s.commit()
        self.assertEqual("unavailable", (await self.read())["state"])
        self.assertEqual("conflict", (await self.put("a", 0, 1, 2))["error"]["code"])


class SaveTests(PredictionCase):
    async def test_a_save_replaces_the_whole_prediction(self) -> None:
        await self.predict("a", 0, 1, 2)
        answer = await self.put("a", 1, 0, 3)
        self.assertEqual(
            [(1, self.teams[1], None), (2, self.teams[0], None), (3, self.teams[3], None)],
            [(pick["place"], pick["team_id"], pick["points"]) for pick in answer["data"]["mine"]["picks"]],
        )
        self.assertEqual(1, answer["data"]["total"])

    async def test_only_the_right_number_of_different_teams_of_this_tournament(self) -> None:
        async with self.Session() as s:
            other = models.Tournament(workspace_id=self.workspace_id, name="other", slug=f"{self.tag}-other")
            s.add(other)
            await s.flush()
            stranger = models.Team(tournament_id=other.id, name="x", balancer_name="x")
            s.add(stranger)
            await s.commit()
        a, b, c, d = self.teams
        for team_ids in ([], [a, b], [a, b, c, d], [a, b, b], [a, b, stranger.id], [a, b, 10**30]):
            with self.subTest(team_ids):
                answer = await self.call("predictions_put_mine", user="a", payload={"team_ids": team_ids})
                self.assertEqual("unprocessable", answer["error"]["code"])
                self.assertEqual("invalid_prediction", answer["error"]["details"]["fields"][0]["code"])
        self.assertIsNone((await self.read("a"))["mine"])

    async def test_closed_predictions_refuse_a_save(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.encounter(0, 1, started_at=NOW)
        answer = await self.put("a", 3, 2, 1)
        self.assertEqual("conflict", answer["error"]["code"])
        self.assertEqual("predictions_closed", answer["error"]["details"]["fields"][0]["code"])
        self.assertEqual(self.teams[0], (await self.read("a"))["mine"]["picks"][0]["team_id"])

    async def test_a_guest_cannot_save(self) -> None:
        answer = await self.call("predictions_put_mine", payload={"team_ids": self.teams[:3]})
        self.assertEqual("unauthorized", answer["error"]["code"])

    async def test_parallel_saves_of_one_account_keep_one_whole_prediction(self) -> None:
        orders = [(0, 1, 2), (2, 1, 0), (1, 3, 0), (3, 2, 1)] * 3
        answers = await asyncio.gather(*(self.put("a", *order) for order in orders))
        self.assertEqual([True] * len(orders), [answer["ok"] for answer in answers])
        body = await self.read("a")
        index = {team_id: position for position, team_id in enumerate(self.teams)}
        self.assertIn(tuple(index[pick["team_id"]] for pick in body["mine"]["picks"]), orders)

    async def test_a_save_and_an_account_merge_do_not_deadlock(self) -> None:
        """A merge locks the account, then its predictions; a save that took them the other way round would lose."""
        await self.predict("a", 0, 1, 2)
        async with self.Session() as merging:
            account = models.AuthUser.id == self.users["a"]
            await merging.execute(sa.select(models.AuthUser.id).where(account).with_for_update())
            save = asyncio.create_task(self.put("a", 2, 1, 0))
            await asyncio.wait({save}, timeout=0.5)
            await merging.execute(
                sa.select(models.Prediction.id)
                .where(models.Prediction.auth_user_id == self.users["a"])
                .with_for_update()
            )
            await merging.commit()
        self.assertTrue((await save)["ok"])


class PointsTests(PredictionCase):
    async def test_points_follow_the_final_places_and_their_corrections(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.predict("b", 1, 0, 3)
        await self.predict("c", 3, 1, 2)
        await self.encounter(0, 1, started_at=NOW)
        # Teams 2 and 3 share the third place.
        await self.finish({0: 1, 1: 2, 2: 3, 3: 3})

        async def earned(user: str) -> tuple[list[int], int, int]:
            mine = (await self.read(user))["mine"]
            return [pick["points"] for pick in mine["picks"]], mine["points"], mine["rank"]

        self.assertEqual(([5, 3, 2], 10, 1), await earned("a"))
        self.assertEqual(([1, 1, 2], 4, 3), await earned("b"))
        self.assertEqual(([1, 3, 2], 6, 2), await earned("c"))

        await self.finish({0: 2, 1: 1, 2: 4, 3: 3})
        self.assertEqual(([1, 1, 0], 2, 2), await earned("a"))
        self.assertEqual(([5, 3, 2], 10, 1), await earned("b"))
        self.assertEqual(([1, 1, 0], 2, 2), await earned("c"))

    async def test_a_place_of_an_earlier_formation_earns_nothing(self) -> None:
        """A qualifier team whose members were not drafted keeps its qualifier place in ``participant_result``."""
        await self.formation("completed", completed_at=NOW, teams=(0, 1))
        await self.predict("a", 0, 2, 3)
        await self.formation("completed", completed_at=NOW + timedelta(hours=1), teams=(2,))
        await self.finish({0: 1, 2: 2, 3: 1})
        self.assertEqual(
            [(2, self.teams[2], 3), (3, self.teams[3], 1)],
            [(p["place"], p["team_id"], p["points"]) for p in (await self.read("a"))["mine"]["picks"]],
        )

    async def test_equal_points_share_a_rank(self) -> None:
        for user in "bc":
            await self.predict(user, 0, 1, 2)
        await self.predict("a", 1, 0, 3)
        await self.finish({0: 1, 1: 2, 2: 3})
        rows = (await self.table())["results"]
        self.assertEqual([(1, 10), (1, 10), (3, 2)], [(row["rank"], row["points"]) for row in rows])
        second, third = [(await self.table(page=[page], per_page=["1"]))["results"] for page in "23"]
        self.assertEqual([1, 3], [row["rank"] for row in (*second, *third)])


class VisibilityTests(PredictionCase):
    async def test_shares_and_the_table_stay_hidden_while_open(self) -> None:
        await self.predict("b", 0, 1, 2)
        await self.predict("a", 0, 2, 1)
        guest = await self.read()
        self.assertEqual((2, None, None), (guest["total"], guest["mine"], guest["shares"]))
        self.assertIsNone((await self.read("c"))["shares"])
        self.assertIn({"place": 1, "team_id": self.teams[0], "count": 2}, (await self.read("a"))["shares"])
        self.assertEqual((0, []), ((await self.table())["total"], (await self.table())["results"]))

        await self.encounter(0, 1, started_at=NOW)
        self.assertEqual(5, len((await self.read())["shares"]))
        rows = (await self.table())["results"]
        self.assertEqual([(None, None)] * 2, [(row["rank"], row["points"]) for row in rows])
        # By the shown name: the unlinked account's username before the player's own name.
        self.assertEqual([f"b-{self.tag}", f"{self.tag}-p0"], [row["person"]["name"] for row in rows])
        self.assertEqual([None, f"{self.tag}-p0"], [row["person"]["canonical"] for row in rows])
        self.assertEqual([1, 2, 3], [pick["place"] for pick in rows[0]["picks"]])
        self.assertEqual({None}, {pick["points"] for row in rows for pick in row["picks"]})

    async def test_an_e_mail_name_is_never_shown(self) -> None:
        """Neither as the username of an unlinked account, whole or split at a ``#``, nor as the name of the player
        made from it."""
        for user, username in (("b", f"b-{self.tag}@example.test"), ("c", f"c-{self.tag}#private@example.org")):
            await self.change(
                sa.update(models.AuthUser).where(models.AuthUser.id == self.users[user]).values(username=username)
            )
        await self.change(
            sa.update(models.User).where(models.User.id == self.player_ids[0]).values(name=f"a-{self.tag}@example.test")
        )
        for user in "abc":
            await self.predict(user, 0, 1, 2)
        await self.finish({0: 1})
        for subject in ("predictions_leaderboard", "predictions_workspace_leaderboard"):
            rows = (await self.table(subject))["results"]
            self.assertEqual(
                {(f"user{self.users[user]}", None, None, None) for user in "abc"},
                {tuple(row["person"][key] for key in ("name", "tag", "canonical", "snapshot")) for row in rows},
            )

    async def test_a_hidden_tournament_is_404_and_out_of_the_community_table(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.finish({0: 1, 1: 2, 2: 3})
        row = (await self.table("predictions_workspace_leaderboard"))["results"][0]
        self.assertEqual((1, 10, 1, 1), (row["rank"], row["points"], row["tournaments"], row["champions"]))

        await self.set_tournament(is_hidden=True)
        for subject, data in (
            ("predictions_get", {}),
            ("predictions_leaderboard", {}),
            ("predictions_put_mine", {"payload": {"team_ids": self.teams[:3]}}),
        ):
            answer = await self.call(subject, user="a", **data)
            self.assertEqual("not_found", answer["error"]["code"], subject)
        self.assertEqual(0, (await self.table("predictions_workspace_leaderboard"))["total"])

    async def test_a_hidden_workspace_is_for_its_members(self) -> None:
        await self.change(
            sa.update(models.Workspace).where(models.Workspace.id == self.workspace_id).values(is_hidden=True)
        )
        for subject, target in (
            ("predictions_get", self.tournament_id),
            ("predictions_workspace_leaderboard", self.workspace_id),
        ):
            outsider = await self.call(subject, user="a", id=str(target))
            guest = await self.call(subject, id=str(target))
            member = await self.call(subject, user="a", member=True, id=str(target))
            self.assertEqual(("not_found", "not_found"), (outsider["error"]["code"], guest["error"]["code"]))
            self.assertTrue(member["ok"], member)
        self.assertEqual("not_found", (await self.call("predictions_workspace_leaderboard", id="0"))["error"]["code"])

    async def test_the_community_table_sums_finished_tournaments_only(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.predict("b", 1, 0, 2)
        self.assertEqual(0, (await self.table("predictions_workspace_leaderboard"))["total"])
        await self.finish({0: 1, 1: 2, 2: 3})
        first, teams = self.tournament_id, self.teams
        async with self.Session() as s:
            other = models.Tournament(
                workspace_id=self.workspace_id,
                name="second",
                slug=f"{self.tag}-second",
                status=enums.TournamentStatus.LIVE,
            )
            s.add(other)
            await s.flush()
            more = [models.Team(tournament_id=other.id, name=f"s{i}", balancer_name=f"s{i}") for i in range(4)]
            s.add_all(more)
            await s.flush()
            self.tournament_id, self.teams = other.id, [team.id for team in more]
            await s.commit()
        await self.predict("b", 0, 1, 2)
        await self.finish({0: 1, 1: 3, 2: 2})
        self.tournament_id, self.teams = first, teams
        rows = (await self.table("predictions_workspace_leaderboard"))["results"]
        self.assertEqual(
            [(1, 11, 2, 1), (2, 10, 1, 1)],
            [(row["rank"], row["points"], row["tournaments"], row["champions"]) for row in rows],
        )


class NotificationTests(PredictionCase):
    async def _complete(self, node_id: int) -> None:
        async with self.Session() as s:
            await flow_node_service.transition(s, node_id, enums.FlowNodeStatus.COMPLETED, actor=None)
            await s.commit()

    async def test_the_last_formation_opens_the_predictions(self) -> None:
        first = await self.formation("forming", teams=(0, 1))
        second = await self.formation("forming", teams=(2, 3))
        await self._complete(first)
        self.assertEqual([], await self._broadcasts())
        await self._complete(second)
        (post,) = await self._broadcasts()
        self.assertEqual(f"tournament:{self.tournament_id}", post["dedupe_key"])
        self.assertEqual(
            {
                "tournament_id": self.tournament_id,
                "tournament_name": f"{post['payload']['tournament_name']}",
                "teams": 2,
            },
            post["payload"],
        )

    async def test_no_post_when_hidden_switched_off_or_already_started(self) -> None:
        for values in ({"is_hidden": True}, {"is_hidden": False, "discord_broadcasts_enabled": False}):
            await self.set_tournament(**values)
            await self._complete(await self.formation("forming"))
        await self.set_tournament(discord_broadcasts_enabled=True)
        await self.encounter(0, 1, started_at=NOW)
        await self._complete(await self.formation("forming"))
        self.assertEqual([], await self._broadcasts())

    async def _finish_for_real(self, *, placed: bool = True) -> None:
        """Rosters and standings behind the places, then the finish the last stage brings."""
        async with self.Session() as s:
            for index, place in enumerate((1, 2, 3)):
                s.add(
                    models.Player(
                        tournament_id=self.tournament_id,
                        team_id=self.teams[index],
                        workspace_member_id=self.members[index],
                        name=f"p{index}",
                    )
                )
                s.add(
                    models.Standing(
                        tournament_id=self.tournament_id,
                        stage_id=self.stage_id,
                        team_id=self.teams[index],
                        position=place,
                        overall_position=place if placed else 0,
                        matches=1,
                        win=1,
                        draw=0,
                        lose=0,
                        points=1,
                    )
                )
            await s.execute(
                sa.update(models.FlowNode).where(models.FlowNode.stage_id == self.stage_id).values(status="completed")
            )
            await s.flush()
            await flow_node_service.sync_tournament_status(s, self.tournament_id)
            await s.commit()

    async def _settled(self) -> dict[int, dict]:
        async with self.Session() as s:
            rows = (
                await s.scalars(
                    sa.select(models.Notification).where(
                        models.Notification.kind == "predictions.settled",
                        models.Notification.source_workspace_id == self.workspace_id,
                    )
                )
            ).all()
        self.assertEqual(len(rows), len({row.recipient_auth_user_id for row in rows}))
        return {row.recipient_auth_user_id: row.payload_json for row in rows}

    async def test_the_finish_tells_everybody_once_what_they_earned(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.predict("b", 1, 0, 3)
        await self._finish_for_real()
        settled = await self._settled()
        self.assertEqual({self.users["a"], self.users["b"]}, set(settled))
        self.assertEqual((10, 1, 2), tuple(settled[self.users["a"]][key] for key in ("points", "rank", "total")))
        self.assertEqual((2, 2, 2), tuple(settled[self.users["b"]][key] for key in ("points", "rank", "total")))

        # A corrected result moves the table and leaves the notification as it was.
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Standing).where(models.Standing.team_id == self.teams[0]).values(overall_position=4)
            )
            await write_participant_results(s, self.tournament_id)
            await lifecycle_notifier.on_results_written(s, await s.get_one(models.Tournament, self.tournament_id))
            await s.commit()
        self.assertEqual(settled, await self._settled())
        self.assertEqual(5, (await self.read("a"))["mine"]["points"])

    async def test_a_leaderboard_added_after_the_finish_brings_the_first_places(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self._finish_for_real(placed=False)
        self.assertEqual(("closed", {}), ((await self.read())["state"], await self._settled()))
        async with self.Session() as s:
            stage = await s.scalar(sa.select(models.FlowNode.id).where(models.FlowNode.stage_id == self.stage_id))
            board = models.FlowNode(tournament_id=self.tournament_id, kind="leaderboard", name="L", status="pending")
            s.add(board)
            await s.flush()
            s.add(
                models.FlowEdge(
                    tournament_id=self.tournament_id,
                    source_node_id=stage,
                    source_port="ranking",
                    target_node_id=board.id,
                    target_port="ranking",
                )
            )
            await s.flush()
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()
        settled = await self._settled()
        self.assertEqual({self.users["a"]: 10}, {user: payload["points"] for user, payload in settled.items()})

    async def test_a_hidden_tournament_tells_nobody(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.set_tournament(is_hidden=True)
        await self._finish_for_real()
        self.assertEqual({}, await self._settled())


class SecondPredictionTests(PredictionCase):
    """A round robin of all four teams whose first three go, through a filter, to the fixture's playoff stage."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        async with self.Session() as s:
            group = models.Stage(
                tournament_id=self.tournament_id,
                scoring_rule_id=self.rule_id,
                name="Group",
                stage_type=enums.StageType.ROUND_ROBIN,
                order=0,
            )
            s.add(group)
            await s.flush()
            item = models.StageItem(stage_id=group.id, name="A", type=enums.StageItemType.GROUP, order=0)
            node = models.FlowNode(
                tournament_id=self.tournament_id, kind="stage", name="Group", status="live", stage_id=group.id
            )
            top = models.FlowNode(
                tournament_id=self.tournament_id,
                kind="filter",
                name="Top 3",
                status="pending",
                config={"mode": "top", "n": 3},
            )
            s.add_all([item, node, top])
            await s.flush()
            self.group_id, self.group_item_id, self.group_node_id = group.id, item.id, node.id
            self.playoff_node_id = await s.scalar(
                sa.select(models.FlowNode.id).where(models.FlowNode.stage_id == self.stage_id)
            )
            for source, source_port, target, target_port in (
                (node.id, "ranking", top.id, "ranking"),
                (top.id, "passed", self.playoff_node_id, "participants"),
            ):
                s.add(
                    models.FlowEdge(
                        tournament_id=self.tournament_id,
                        source_node_id=source,
                        source_port=source_port,
                        target_node_id=target,
                        target_port=target_port,
                    )
                )
            for place, team_id in enumerate(self.teams, 1):
                s.add(
                    models.Standing(
                        tournament_id=self.tournament_id,
                        stage_id=group.id,
                        stage_item_id=item.id,
                        team_id=team_id,
                        position=place,
                        matches=3,
                        points=float(4 - place),
                    )
                )
            await s.commit()

    async def move(self, node_id: int, *targets: str) -> None:
        async with self.Session() as s:
            for target in targets:
                await flow_node_service.transition(s, node_id, enums.FlowNodeStatus(target), actor=None)
            await s.commit()

    async def play_group(self) -> None:
        await self.encounter(0, 1, stage_id=self.group_id, item_id=self.group_item_id, scores=(2, 0))

    async def open_second(self) -> None:
        await self.play_group()
        await self.move(self.group_node_id, "completed")
        await self.move(self.playoff_node_id, "ready")

    async def second(self, user: str | None = None) -> dict | None:
        return (await self.read(user))["second"]

    async def second_state(self) -> str | None:
        second = await self.second()
        return second and second["state"]

    async def set_seat(self, slot: int, **values: object) -> None:
        seat = models.StageItemInput
        await self.change(sa.update(seat).where(seat.stage_item_id == self.item_id, seat.slot == slot).values(**values))

    async def test_open_from_the_seated_playoff_to_its_first_match(self) -> None:
        self.assertIsNone(await self.second_state())
        await self.play_group()
        self.assertEqual(("closed", "expected"), ((await self.read())["state"], await self.second_state()))
        await self.move(self.group_node_id, "completed")
        self.assertEqual("expected", await self.second_state())
        refused = await self.put("a", 0, 1, 2, round=2)
        self.assertEqual("predictions_closed", refused["error"]["details"]["fields"][0]["code"])

        await self.move(self.playoff_node_id, "ready")
        second = await self.second()
        self.assertEqual(("open", 3, self.teams[:3]), (second["state"], second["places"], second["team_ids"]))
        await self.predict("a", 0, 1, 2, round=2)

        # A correction reopens the group: the teams may change, and nobody sees the predictions made so far.
        await self.move(self.group_node_id, "live")
        second = await self.second()
        self.assertEqual(("expected", None), (second["state"], second["shares"]))
        await self.move(self.group_node_id, "completed")
        self.assertEqual("open", await self.second_state())

        async with self.Session() as s:
            match = await s.get_one(models.Encounter, await self.encounter(0, 1, scores=(2, 0)))
            self.assertEqual("closed", await self.second_state())
            await reopen(s, match, actor_user_id=None, reason="test")
            await s.commit()
        self.assertEqual("closed", await self.second_state())
        self.assertEqual("conflict", (await self.put("a", 2, 1, 0, round=2))["error"]["code"])

    async def test_a_cleared_seat_closes_and_a_bye_does_not(self) -> None:
        await self.open_second()
        async with self.Session() as s:
            s.add(models.StageItemInput(stage_item_id=self.item_id, slot=4, input_type="empty"))
            await s.commit()
        self.assertEqual("open", await self.second_state())
        await self.set_seat(2, input_type="empty", team_id=None)
        self.assertEqual("expected", await self.second_state())
        self.assertEqual("conflict", (await self.put("a", 0, 2, round=2))["error"]["code"])
        # Somebody else plays for the team that left.
        await self.set_seat(2, input_type="final", team_id=self.teams[3], seat_source="manual")
        self.assertEqual("open", await self.second_state())
        await self.predict("a", 3, 0, 2, round=2)

    async def test_nobody_predicted_and_it_is_over(self) -> None:
        await self.open_second()
        await self.encounter(0, 1, started_at=NOW)
        self.assertIsNone(await self.second_state())

    async def test_no_second_prediction_without_a_group_before_the_playoff(self) -> None:
        await self.change(
            sa.update(models.Stage)
            .where(models.Stage.id == self.group_id)
            .values(stage_type=enums.StageType.SINGLE_ELIMINATION)
        )
        await self.open_second()
        self.assertEqual(("closed", None), ((await self.read())["state"], await self.second_state()))
        self.assertEqual("conflict", (await self.put("a", 0, 1, 2, round=2))["error"]["code"])

    async def test_the_two_predictions_are_apart(self) -> None:
        await self.predict("a", 3, 1, 0)
        await self.open_second()
        # A client that names no round saves the first one, which is closed.
        self.assertEqual("conflict", (await self.put("a", 0, 1, 2))["error"]["code"])
        for outsider in ((3, 1, 0), (0, 1)):
            answer = await self.put("a", *outsider, round=2)
            self.assertEqual("invalid_prediction", answer["error"]["details"]["fields"][0]["code"])
        self.assertEqual("unprocessable", (await self.put("a", 0, 1, 2, round=3))["error"]["code"])
        await self.predict("a", 0, 1, 2, round=2)
        await self.predict("a", 1, 0, 2, round=2)
        body = await self.read("a")
        for mine, teams in ((body["mine"], (3, 1, 0)), (body["second"]["mine"], (1, 0, 2))):
            self.assertEqual([self.teams[index] for index in teams], [pick["team_id"] for pick in mine["picks"]])

    async def test_the_second_ones_stay_hidden_while_open(self) -> None:
        await self.predict("a", 0, 1, 2)
        await self.open_second()
        await self.predict("a", 1, 0, 2, round=2)
        await self.predict("b", 0, 1, 2, round=2)
        guest = await self.read()
        self.assertEqual((1, 3), (guest["total"], len(guest["shares"])))
        self.assertEqual((2, None, None), tuple(guest["second"][key] for key in ("total", "mine", "shares")))
        self.assertIn({"place": 3, "team_id": self.teams[2], "count": 2}, (await self.second("b"))["shares"])
        (row,) = (await self.table())["results"]
        self.assertEqual((3, []), (len(row["picks"]), row["second_picks"]))

        await self.encounter(0, 1, started_at=NOW)
        self.assertEqual(5, len((await self.second())["shares"]))
        rows = (await self.table())["results"]
        self.assertEqual([(0, 3), (3, 3)], [(len(row["picks"]), len(row["second_picks"])) for row in rows])

    async def test_a_total_is_the_sum_of_both(self) -> None:
        await self.predict("a", 0, 1, 3)
        await self.predict("c", 0, 1, 2)
        await self.open_second()
        await self.predict("a", 0, 1, 2, round=2)
        await self.predict("b", 0, 2, 1, round=2)
        await self.encounter(0, 1, started_at=NOW)
        await self.finish({0: 1, 1: 2, 2: 3, 3: 4})

        body = await self.read("a")
        self.assertEqual(("finished", "finished"), (body["state"], body["second"]["state"]))
        self.assertEqual([5, 3, 0], [pick["points"] for pick in body["mine"]["picks"]])
        self.assertEqual([2, 1, 1], [pick["points"] for pick in body["second"]["mine"]["picks"]])
        for mine in (body["mine"], body["second"]["mine"]):
            self.assertEqual((12, 1), (mine["points"], mine["rank"]))
        # In the top three on another place: nothing, unlike in the first prediction.
        self.assertEqual([2, 0, 0], [pick["points"] for pick in (await self.second("b"))["mine"]["picks"]])

        self.assertEqual(
            [(1, 12), (2, 10), (3, 2)], [(r["rank"], r["points"]) for r in (await self.table())["results"]]
        )
        rows = (await self.table("predictions_workspace_leaderboard"))["results"]
        # Naming the champion twice in one tournament is one champion named.
        self.assertEqual(
            [(1, 12, 1, 1), (2, 10, 1, 1), (3, 2, 1, 1)],
            [(row["rank"], row["points"], row["tournaments"], row["champions"]) for row in rows],
        )
        async with self.Session() as s:
            settled = await prediction_service.settled(s, self.tournament_id)
        self.assertEqual(
            {(self.users[user], *won) for user, *won in (("a", 12, 1), ("c", 10, 2), ("b", 2, 3))}, set(settled)
        )

    async def test_the_seated_playoff_is_posted_under_one_key(self) -> None:
        await self.open_second()
        await self.move(self.playoff_node_id, "draft", "ready")
        posts = await self._broadcasts()
        self.assertEqual({f"tournament:{self.tournament_id}:playoff"}, {post["dedupe_key"] for post in posts})
        self.assertEqual((3, True), (posts[0]["payload"]["teams"], posts[0]["payload"]["playoff"]))

    async def test_a_playoff_seated_after_its_start_is_not_posted(self) -> None:
        await self.play_group()
        await self.encounter(0, 1, started_at=NOW)
        await self.move(self.group_node_id, "completed")
        await self.move(self.playoff_node_id, "ready")
        self.assertEqual([], await self._broadcasts())


class FirstPlayoffTests(TestCase):
    """Which elimination stages the second prediction is about; a stage's id is its node's."""

    def check(self, expected: str, wires: str, formation: str = "F") -> None:
        """``wires``: ``a>b`` pairs. ``F``/``G`` are formations, ``g…`` groups, ``p…`` playoffs, ``f…`` filters."""
        edges = [wire.split(">") for wire in wires.split()]
        ids = {name: index for index, name in enumerate(dict.fromkeys(itertools.chain(*edges)), 1)}
        kinds = {"F": "formation", "G": "formation", "g": "stage", "p": "stage", "f": "filter"}
        types = {"g": enums.StageType.SWISS, "p": enums.StageType.DOUBLE_ELIMINATION}
        nodes = [
            FlowNodeSpec(index, enums.FlowNodeKind(kinds[name[0]]), {}, index, types.get(name[0]))
            for name, index in ids.items()
        ]
        specs = [FlowEdgeSpec(index, ids[a], "", ids[b], "") for index, (a, b) in enumerate(edges)]
        found = _first_playoff(nodes, specs, ids.get(formation))
        names = {index: name for name, index in ids.items()}
        self.assertEqual(expected.split(), sorted(names[index] for index in found))

    def test_the_stages_the_group_feeds(self) -> None:
        for expected, wires in (
            ("p1", "F>g1 g1>f1 f1>p1"),
            ("p1", "F>g1 g1>g2 g2>p1"),
            ("p1 p2", "F>g1 g1>f1 g1>f2 f1>p1 f2>p2"),
            ("p1", "F>g1 g1>p1 p1>f1 f1>p2"),
            ("p1", "F>g1 g1>p1 p1>g2 g2>p2"),
            ("", "F>p1"),
            ("", "F>p1 p1>g1"),
            # A play-in: the group's best wait in p2 for the winners of p1.
            ("", "F>g1 g1>f1 g1>f2 f1>p1 f2>p2 p1>p2"),
        ):
            with self.subTest(wires):
                self.check(expected, wires)

    def test_only_the_playoff_of_the_last_formation(self) -> None:
        wires = "F>g1 g1>p1 p1>G G>g2 g2>p2"
        self.check("p2", wires, "G")
        self.check("p1", wires, "F")
        self.check("", "F>g1 g1>p1 p1>G G>p2", "G")
