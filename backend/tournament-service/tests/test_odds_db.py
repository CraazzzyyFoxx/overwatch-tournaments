"""The title odds on the real Postgres: when their numbers leave, and to whom."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.repository import AnalyticsTournamentOddsRepository
from shared.services.stage_encounters import load_results
from src.rpc import odds
from src.services.prediction import prediction_service
from tests._rpc_fakes import CapturingBroker, make_identity
from tests.test_predictions_db import NOW, GroupCase


class OddsTests(GroupCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        broker = CapturingBroker()
        odds.register(broker, SimpleNamespace(exception=self._unexpected))
        self.handlers |= broker.handlers

    async def store(self, status: str = "ready", *, start: bool = True, generation: int = 1) -> None:
        """What the worker writes: the first team leads, the last one is out."""
        titles = (0.6, 0.3, 0.1, 0.0)
        ready = status == "ready"
        async with self.Session() as s:
            await AnalyticsTournamentOddsRepository().upsert(
                s,
                {
                    "tournament_id": self.tournament_id,
                    "generation": generation,
                    "status": status,
                    "teams": [
                        {
                            "team_id": team_id,
                            "title": title,
                            "place_low": 1 if title else 4,
                            "place_high": 3 if title else 4,
                            "place": None if title else 4,
                        }
                        for team_id, title in zip(self.teams, titles, strict=True)
                    ]
                    if ready
                    else [],
                    "start": {str(team_id): 0.25 for team_id in self.teams} if ready and start else None,
                },
            )
            await s.commit()

    async def step(self, number: int, *titles: float) -> None:
        """What the worker adds after the ``number``-th change of the results."""
        async with self.Session() as s:
            await AnalyticsTournamentOddsRepository().record_step(
                s,
                self.tournament_id,
                number,
                results=await load_results(s, self.tournament_id),
                title={str(team_id): title for team_id, title in zip(self.teams, titles, strict=True)},
            )
            await s.commit()

    async def group_match(self, *teams: int, scores: tuple[int, int]) -> int:
        return await self.encounter(*teams, stage_id=self.group_id, item_id=self.group_item_id, scores=scores)

    def line(self, body: dict[str, Any]) -> list[tuple[list[int], list[float]]]:
        """``(series, chance of each team)`` per step."""
        return [
            (step["encounter_ids"], [step["title"][str(team_id)] for team_id in self.teams]) for step in body["steps"]
        ]

    async def odds(self, **data: object) -> dict[str, Any]:
        answer = await self.call("odds_get", **data)
        self.assertTrue(answer["ok"], answer)
        return answer["data"]

    async def state(self) -> str:
        return (await self.odds())["state"]

    async def test_no_number_leaves_while_a_prediction_is_open(self) -> None:
        hidden = {"state": "hidden", "teams": [], "updated_at": None, "steps": [], "turning_point": None}
        self.assertEqual(hidden, await self.odds())
        await self.store()
        self.assertEqual(hidden, await self.odds())
        # Not for those who run the tournament either.
        self.assertEqual(hidden, await self.odds(identity=self.admin()))

        await self.play_group()
        await self.step(1, 0.6, 0.3, 0.1, 0.0)
        body = await self.odds()
        self.assertEqual("live", body["state"])
        self.assertEqual(2, len(body["steps"]))
        self.assertIsNotNone(body["turning_point"])
        self.assertIsNotNone(body["updated_at"])
        self.assertEqual(
            {
                "team_id": self.teams[0],
                "title": 0.6,
                "title_start": 0.25,
                "place_low": 1,
                "place_high": 3,
                "place": None,
            },
            body["teams"][0],
        )
        self.assertEqual((0.0, 4), (body["teams"][3]["title"], body["teams"][3]["place"]))

        await self.move(self.group_node_id, "completed")
        self.assertEqual(hidden, await self.odds())
        await self.move(self.playoff_node_id, "ready")
        # A run that ends inside the window changes nothing.
        await self.store(generation=2)
        self.assertEqual(hidden, await self.odds())

        await self.encounter(0, 1, started_at=NOW)
        self.assertEqual("live", await self.state())

    async def test_a_change_during_the_read_does_not_free_the_numbers(self) -> None:
        """The second prediction is open. Then the group loses its matches and is live again, in one transaction: the first
        one opens and the second one closes, so a prediction is open before and after, whichever half a read sees."""
        await self.store()
        await self.play_group()
        await self.move(self.group_node_id, "completed")
        await self.move(self.playoff_node_id, "ready")
        self.assertEqual("hidden", await self.state())
        standing, node = prediction_service._standing, models.FlowNode

        async def then_change(session: Any, tournament_id: int) -> Any:
            found = await standing(session, tournament_id)
            await self.change(
                sa.delete(models.Encounter).where(models.Encounter.tournament_id == tournament_id),
                sa.update(node).where(node.id == self.group_node_id).values(status="live", completed_at=None),
                sa.update(node).where(node.id == self.playoff_node_id).values(status="pending"),
            )
            return found

        with patch.object(prediction_service, "_standing", then_change):
            self.assertEqual("hidden", await self.state())
        self.assertEqual("hidden", await self.state())

    async def test_nothing_to_show(self) -> None:
        await self.play_group()
        await self.store()
        await self.step(1, 0.6, 0.3, 0.1, 0.0)
        none = {"state": "none", "teams": [], "updated_at": None, "steps": [], "turning_point": None}
        for generation, status in enumerate(("failed", "unsupported"), 2):
            await self.store(status, generation=generation)
            self.assertEqual(none, await self.odds(), status)
        await self.store("waiting", generation=4)
        self.assertEqual({**none, "state": "waiting"}, await self.odds())

    async def test_odds_stored_without_a_start(self) -> None:
        await self.play_group()
        await self.store(start=False)
        self.assertEqual({None}, {team["title_start"] for team in (await self.odds())["teams"]})

    async def test_finished_shows_the_final_places_and_the_start(self) -> None:
        await self.play_group()
        await self.store()
        await self.finish({0: 2, 1: 1, 2: 3, 3: 4})
        body = await self.odds()
        self.assertEqual("finished", body["state"])
        self.assertEqual(
            [(self.teams[1], 1), (self.teams[0], 2), (self.teams[2], 3), (self.teams[3], 4)],
            [(team["team_id"], team["place"]) for team in body["teams"]],
        )
        self.assertEqual(
            {(None, 0.25, None, None)},
            {tuple(team[key] for key in ("title", "title_start", "place_low", "place_high")) for team in body["teams"]},
        )
        # The last run before the finish failed: what was frozen at the start still stands.
        await self.store("failed", generation=2)
        self.assertEqual(body["teams"], (await self.odds())["teams"])

    async def test_the_steps_and_the_series_that_turned_them(self) -> None:
        await self.store()
        first = await self.group_match(0, 1, scores=(2, 0))
        self.assertEqual(([], None), ((body := await self.odds())["steps"], body["turning_point"]))
        await self.step(1, 0.4, 0.1, 0.25, 0.25)
        second = await self.group_match(2, 1, scores=(1, 2))
        await self.step(2, 0.3, 0.3, 0.1, 0.3)
        third, fourth = await self.group_match(0, 2, scores=(2, 0)), await self.group_match(3, 1, scores=(0, 2))
        await self.step(3, 0.6, 0.3, 0.1, 0.0)
        body = await self.odds()
        start = ([], [0.25] * 4)
        self.assertEqual(
            [
                start,
                ([first], [0.4, 0.1, 0.25, 0.25]),
                ([second], [0.3, 0.3, 0.1, 0.3]),
                ([third, fourth], [0.6, 0.3, 0.1, 0.0]),
            ],
            self.line(body),
        )
        turn = {
            "encounter_id": second,
            "team_id": self.teams[1],
            "opponent_id": self.teams[2],
            "team_score": 2,
            "opponent_score": 1,
            "before": 0.1,
            "after": 0.3,
        }
        self.assertEqual(turn, body["turning_point"])

        # Corrected, and the worker has not run since: what rests on the old score is not shown.
        seat = models.EncounterTeam
        await self.change(
            sa.update(seat).where(seat.encounter_id == second, seat.team_id == self.teams[2]).values(score=0)
        )
        body = await self.odds()
        self.assertEqual([start, ([first], [0.4, 0.1, 0.25, 0.25])], self.line(body))
        self.assertEqual(first, body["turning_point"]["encounter_id"])

    async def test_a_finished_line_ends_with_the_champion(self) -> None:
        await self.store()
        first = await self.group_match(0, 1, scores=(2, 0))
        await self.step(1, 0.4, 0.1, 0.25, 0.25)
        # The finish came before the worker's next run.
        last = await self.group_match(1, 0, scores=(2, 1))
        await self.finish({0: 2, 1: 1, 2: 3, 3: 4})
        body = await self.odds()
        self.assertEqual(
            [([], [0.25] * 4), ([first], [0.4, 0.1, 0.25, 0.25]), ([last], [0.0, 1.0, 0.0, 0.0])], self.line(body)
        )
        self.assertEqual(
            (last, 0.1, 1.0), tuple(body["turning_point"][key] for key in ("encounter_id", "before", "after"))
        )

        # Nobody is the only champion: the line stays open.
        await self.finish({0: 1, 1: 1, 2: 3, 3: 4})
        self.assertEqual(2, len((await self.odds())["steps"]))
        # Nothing is added to a line that ends with the champion already.
        await self.step(2, 0.0, 1.0, 0.0, 0.0)
        await self.finish({0: 2, 1: 1, 2: 3, 3: 4})
        self.assertEqual(body["steps"], (await self.odds())["steps"])

    async def test_a_tournament_that_kept_no_steps_has_no_line(self) -> None:
        await self.play_group()
        await self.store()
        await self.finish({0: 1, 1: 2, 2: 3, 3: 4})
        body = await self.odds()
        self.assertEqual(("finished", [], None), (body["state"], body["steps"], body["turning_point"]))

    async def test_finished_without_a_start_shows_the_line_it_kept(self) -> None:
        """The odds waited for the playoff teams while the group was played."""
        await self.store("waiting")
        group = [await self.group_match(0, 1, scores=(2, 0)), await self.group_match(2, 3, scores=(2, 0))]
        await self.store(start=False, generation=2)
        await self.step(2, 0.5, 0.2, 0.2, 0.1)
        last = await self.group_match(1, 0, scores=(2, 1))
        await self.finish({0: 2, 1: 1, 2: 3, 3: 4})
        body = await self.odds()
        self.assertEqual(
            ("finished", [(group, [0.5, 0.2, 0.2, 0.1]), ([last], [0.0, 1.0, 0.0, 0.0])]),
            (body["state"], self.line(body)),
        )
        self.assertEqual({None}, {team["title_start"] for team in body["teams"]})
        self.assertEqual((last, 0.2), (body["turning_point"]["encounter_id"], body["turning_point"]["before"]))

        # One point is no line, and there is nothing else to show.
        await self.finish({0: 1, 1: 1, 2: 3, 3: 4})
        self.assertEqual("none", await self.state())
        await self.finish({0: 2, 1: 1, 2: 3, 3: 4})
        self.assertEqual("finished", await self.state())

        # Nor after a correction that leaves no step.
        await self.change(
            sa.update(models.EncounterTeam).where(models.EncounterTeam.encounter_id == group[0]).values(score=5)
        )
        self.assertEqual("none", await self.state())

    async def test_finished_without_a_start_shows_nothing(self) -> None:
        await self.play_group()
        await self.store("waiting")
        await self.finish({0: 1, 1: 2, 2: 3, 3: 4})
        self.assertEqual("none", await self.state())

    def admin(self) -> dict[str, Any]:
        workspace = {"workspace_id": self.workspace_id, "rbac_roles": ["admin"], "rbac_permissions": []}
        return make_identity(user_id=self.users["b"], workspaces=[workspace])

    async def test_a_hidden_tournament_is_for_its_admins(self) -> None:
        await self.play_group()
        await self.store()
        await self.set_tournament(is_hidden=True)
        for viewer in ({}, {"user": "a"}, {"user": "a", "member": True}):
            answer = await self.call("odds_get", **viewer)
            self.assertEqual("not_found", answer["error"]["code"], viewer)
            self.assertIsNone(answer.get("data"))
        self.assertEqual(4, len((await self.odds(identity=self.admin()))["teams"]))
        async with self.Session() as s:
            await s.execute(sa.delete(models.Tournament).where(models.Tournament.id == self.tournament_id))
            await s.commit()
        self.assertEqual("not_found", (await self.call("odds_get"))["error"]["code"])
