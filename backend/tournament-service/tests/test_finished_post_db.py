"""The ``tournament.finished`` channel post on the real Postgres: what it says, that there is one, and who is silent."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.repository import AnalyticsTournamentOddsRepository
from shared.services.participant_result import write_participant_results
from shared.services.stage_encounters import load_results
from src.services.computation import standings_worker
from src.services.computation.jobs import jobs_service
from src.services.flow.lifecycle import flow_node_service
from src.services.notifications.finished import finished_post_reader
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.odds import odds_service
from tests._encounter_layer import EncounterLayerCase
from tests.encounter_seed import add_observed_game


class FinishedPostTests(EncounterLayerCase):
    """Teams ``t0``..``t3`` of one player each (``p0``..``p3``) in a bracket: two semi-finals and a final."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.tag = f"finished-{self.tournament_id}"
        async with self.Session() as s:
            players = [models.User(name=f"p{index}-{self.tag}") for index in range(4)]
            arena = models.CatalogEntity(
                discipline="overwatch", kind="map", slug=self.tag, name="Arena", image_path="x"
            )
            s.add_all([*players, arena])
            await s.flush()
            members = [models.WorkspaceMember(workspace_id=self.workspace_id, player_id=p.id) for p in players]
            s.add_all(members)
            await s.flush()
            s.add_all(
                models.Player(
                    tournament_id=self.tournament_id,
                    team_id=self.teams[index],
                    workspace_member_id=member.id,
                    name=f"p{index}#1234",
                )
                for index, member in enumerate(members)
            )
            self.player_ids, self.members = [p.id for p in players], [m.id for m in members]
            self.arena_id = arena.id
            await s.commit()

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            payload = models.EventOutbox.payload_json
            await s.execute(
                sa.delete(models.EventOutbox).where(
                    sa.or_(
                        payload["tournament_id"].as_string() == str(self.tournament_id),
                        payload["workspace_id"].as_string() == str(self.workspace_id),
                    )
                )
            )
            await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == self.workspace_id))
            await s.execute(sa.delete(models.User).where(models.User.id.in_(self.player_ids)))
            await s.execute(sa.delete(models.CatalogEntity).where(models.CatalogEntity.id == self.arena_id))
            await s.commit()
        await super().asyncTearDown()

    async def change(self, *statements: sa.Executable) -> None:
        async with self.Session() as s:
            for statement in statements:
                await s.execute(statement)
            await s.commit()

    async def set_tournament(self, **values: object) -> None:
        await self.change(
            sa.update(models.Tournament).where(models.Tournament.id == self.tournament_id).values(**values)
        )

    async def play(self) -> tuple[int, int, int]:
        """Both semi-finals, then the final ``t1`` 2:3 ``t0``."""
        return (
            await self.encounter(0, 2, scores=(2, 0)),
            await self.encounter(1, 3, scores=(2, 1)),
            await self.encounter(1, 0, scores=(2, 3), round_number=2),
        )

    async def log(self, encounter_id: int, *places: tuple[int, int, int]) -> None:
        """A parsed map of the series: ``(player index, slot, impact place)`` each."""
        observations = [
            (self.members[index], slot, None, enums.LogStatsName.ImpactRank, place) for index, slot, place in places
        ]
        async with self.Session() as s:
            await s.run_sync(
                add_observed_game,
                encounter_id=encounter_id,
                map_entity_id=self.arena_id,
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=observations,
            )
            await s.commit()

    async def finish(self, places: tuple[int, ...] = (1, 2, 3, 4)) -> None:
        async with self.Session() as s:
            s.add_all(
                models.Standing(
                    tournament_id=self.tournament_id,
                    stage_id=self.stage_id,
                    team_id=self.teams[index],
                    position=place,
                    overall_position=place,
                    matches=1,
                    win=1,
                    draw=0,
                    lose=0,
                    points=1,
                )
                for index, place in enumerate(places)
            )
            await s.execute(
                sa.update(models.FlowNode).where(models.FlowNode.stage_id == self.stage_id).values(status="completed")
            )
            await s.flush()
            await flow_node_service.sync_tournament_status(s, self.tournament_id)
            await s.commit()

    async def rewrite(self) -> None:
        """What a correction of the finished tournament's standings runs."""
        async with self.Session() as s:
            await write_participant_results(s, self.tournament_id)
            await lifecycle_notifier.on_results_written(s, await s.get_one(models.Tournament, self.tournament_id))
            await s.commit()

    async def request_standings(self) -> int:
        async with self.Session() as s:
            job = await jobs_service.request_standings_recalculation(s, self.tournament_id)
            await s.commit()
            return job.id

    async def run_standings(self, job_id: int) -> None:
        with patch.object(standings_worker.db, "async_session_maker", self.Session):
            await standings_worker.process_standings_job(job_id)

    async def posts(self) -> list[dict]:
        payload = models.EventOutbox.payload_json
        async with self.Session() as s:
            return list(
                await s.scalars(
                    sa.select(payload).where(
                        payload["workspace_id"].as_string() == str(self.workspace_id),
                        payload["kind"].as_string() == "tournament.finished",
                    )
                )
            )

    async def said(self) -> dict:
        (post,) = await self.posts()
        return {key: value for key, value in post["payload"].items() if not key.startswith("tournament_")}

    async def test_the_finish_posts_the_champion_and_the_final(self) -> None:
        await self.play()
        await self.finish()
        (post,) = await self.posts()
        self.assertEqual(f"tournament:{self.tournament_id}", post["dedupe_key"])
        self.assertEqual(self.tournament_id, post["payload"]["tournament_id"])
        self.assertEqual({"champion": "t0", "runner_up": "t1", "score": "3:2"}, await self.said())

    async def keep_odds(self, *, start: bool = True) -> None:
        """What the worker stored after the first semi-final; it has not run since."""
        odds = AnalyticsTournamentOddsRepository()
        title = {str(team_id): chance for team_id, chance in zip(self.teams, (0.5, 0.3, 0.0, 0.2), strict=True)}
        async with self.Session() as s:
            await odds.upsert(
                s,
                {
                    "tournament_id": self.tournament_id,
                    "generation": 1,
                    "status": "ready",
                    "teams": [],
                    "start": {str(team_id): 0.25 for team_id in self.teams} if start else None,
                },
            )
            await odds.record_step(
                s, self.tournament_id, 1, results=await load_results(s, self.tournament_id), title=title
            )
            await s.commit()

    async def test_the_post_names_the_series_that_turned_the_tournament(self) -> None:
        await self.encounter(0, 2, scores=(2, 0))
        await self.keep_odds()
        await self.encounter(1, 0, scores=(2, 3), round_number=2)
        await self.finish()
        said = {key: value for key, value in (await self.said()).items() if key.startswith("turning_")}
        self.assertEqual(
            {
                "turning_team": "t0",
                "turning_opponent": "t1",
                "turning_score": "3:2",
                "turning_before": 0.5,
                "turning_after": 1.0,
            },
            said,
        )

    async def test_the_sentence_needs_no_chances_from_before_the_start(self) -> None:
        await self.encounter(0, 2, scores=(2, 0))
        await self.keep_odds(start=False)
        await self.encounter(1, 0, scores=(2, 3), round_number=2)
        await self.finish()
        said = await self.said()
        self.assertEqual(("t0", 0.5, 1.0), tuple(said[f"turning_{key}"] for key in ("team", "before", "after")))

    async def test_odds_that_fail_cost_the_post_only_their_sentence(self) -> None:
        async def fail(session, _tournament_id) -> None:
            await session.execute(sa.text("SELECT 1 / 0"))

        await self.encounter(0, 2, scores=(2, 0))
        await self.keep_odds()
        await self.encounter(1, 0, scores=(2, 3), round_number=2)
        with patch.object(odds_service, "read", fail):
            await self.finish()
        self.assertEqual({"champion": "t0", "runner_up": "t1", "score": "3:2"}, await self.said())

    async def test_a_second_write_of_the_places_repeats_the_key(self) -> None:
        """Delivery drops the repeat by it."""
        await self.play()
        await self.finish()
        await self.rewrite()
        self.assertEqual([f"tournament:{self.tournament_id}"] * 2, [post["dedupe_key"] for post in await self.posts()])

    async def test_a_stale_table_waits_for_the_standings_job(self) -> None:
        await self.play()
        job_id = await self.request_standings()
        await self.finish(places=(2, 1, 3, 4))
        self.assertEqual([], await self.posts())
        await self.run_standings(job_id)
        self.assertEqual({"champion": "t0", "runner_up": "t1", "score": "3:2"}, await self.said())

    async def test_the_standings_job_posts_even_when_its_table_did_not_change(self) -> None:
        await self.play()
        await self.run_standings(await self.request_standings())
        job_id = await self.request_standings()
        await self.finish(places=())
        self.assertEqual([], await self.posts())
        await self.run_standings(job_id)
        self.assertEqual("t0", (await self.said())["champion"])

    async def test_a_request_that_came_during_the_job_keeps_it_silent(self) -> None:
        await self.play()
        await self.request_standings()
        await self.request_standings()
        await self.finish()
        async with self.Session() as s:
            tournament = await s.get_one(models.Tournament, self.tournament_id)
            await lifecycle_notifier.post_finished(s, tournament, settled_generation=1)
            await s.commit()
        self.assertEqual([], await self.posts())

    async def test_a_failing_read_does_not_stop_the_finish(self) -> None:
        async def fail(session, _tournament) -> dict:
            await session.execute(sa.text("SELECT 1 / 0"))
            return {}

        await self.play()
        with patch.object(finished_post_reader, "_mvp", fail):
            await self.finish()
        async with self.Session() as s:
            tournament = await s.get_one(models.Tournament, self.tournament_id)
            champion = await s.scalar(
                sa.select(models.ParticipantResult.final_team_id).where(
                    models.ParticipantResult.tournament_id == self.tournament_id,
                    models.ParticipantResult.placement == 1,
                )
            )
        self.assertEqual((True, self.teams[0]), (tournament.is_finished, champion))
        self.assertEqual([], await self.posts())

    async def test_the_places_may_follow_the_finish(self) -> None:
        await self.play()
        await self.finish(places=(0, 0, 0, 0))
        self.assertEqual([], await self.posts())
        await self.change(
            sa.update(models.Standing).where(models.Standing.team_id == self.teams[0]).values(overall_position=1)
        )
        await self.rewrite()
        self.assertEqual("t0", (await self.said())["champion"])

    async def test_a_table_without_a_final_names_only_the_champion(self) -> None:
        await self.change(
            sa.update(models.Stage).where(models.Stage.id == self.stage_id).values(stage_type=enums.StageType.SWISS)
        )
        await self.play()
        await self.finish()
        self.assertEqual({"champion": "t0"}, await self.said())

    async def test_two_first_places_name_nobody(self) -> None:
        await self.finish(places=(1, 1, 3, 4))
        self.assertEqual([], await self.posts())

    async def test_a_hidden_or_muted_tournament_is_silent(self) -> None:
        await self.play()
        await self.set_tournament(is_hidden=True)
        await self.finish()
        await self.set_tournament(is_hidden=False, discord_broadcasts_enabled=False)
        await self.rewrite()
        self.assertEqual([], await self.posts())

    async def test_an_old_tournament_is_silent(self) -> None:
        now = datetime.now(UTC)
        await self.play()
        await self.set_tournament(start_date=now - timedelta(days=15))
        await self.finish()
        self.assertEqual([], await self.posts())
        # Its end counts when there is one: a long league is news the day it ends.
        await self.set_tournament(end_date=now - timedelta(days=13))
        await self.rewrite()
        self.assertEqual("t0", (await self.said())["champion"])

    async def test_the_mvp_waits_for_the_logs(self) -> None:
        first, _second, final = await self.play()
        await self.log(first, (0, 1, 1), (2, 2, 2))
        await self.log(final, (1, 1, 2), (0, 2, 1))
        await self.finish()
        self.assertNotIn("mvp", await self.said())

    async def test_the_mvp_has_the_best_average_place_over_enough_maps(self) -> None:
        first, second, final = await self.play()
        bronze = await self.encounter(2, 3, scores=(2, 0))
        await self.encounter(2, 3, scores=(2, 0))  # the fifth series, without a log: 80% is enough
        # p0 averages 1.5 over two maps, p1 2.5; p3's better place is of too few maps.
        await self.log(first, (0, 1, 2), (2, 2, 9))
        await self.log(second, (1, 1, 3), (3, 2, 1))
        await self.log(final, (1, 1, 2), (0, 2, 1))
        await self.log(bronze, (2, 1, 9))
        await self.finish()
        said = await self.said()
        self.assertEqual(("p0", 1.5), (said["mvp"], said["mvp_place"]))

    async def test_a_table_of_people_names_the_person(self) -> None:
        await self.play()
        async with self.Session() as s:
            board = models.FlowNode(tournament_id=self.tournament_id, kind="leaderboard", name="L", status="final")
            s.add(board)
            await s.flush()
            s.add(
                models.FlowNodeResult(
                    node_id=board.id, port="final", rank=1, workspace_member_id=self.members[3], state="final"
                )
            )
            s.add(
                models.ParticipantResult(
                    tournament_id=self.tournament_id,
                    workspace_member_id=self.members[3],
                    final_team_id=self.teams[3],
                    placement=1,
                    field_size=4,
                    source_node_id=board.id,
                )
            )
            await s.flush()
            tournament = await s.get_one(models.Tournament, self.tournament_id)
            payload = await finished_post_reader.payload(s, tournament)
        self.assertEqual("p3", payload["champion"])
        self.assertNotIn("score", payload)
