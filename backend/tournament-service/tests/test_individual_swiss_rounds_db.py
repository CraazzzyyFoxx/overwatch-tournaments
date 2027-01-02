"""Individual Swiss rounds and the personal table against the real Postgres.

The shape is the Overwatch role queue (tank 1 / damage 2 / support 2): 20 single-role registrations (4 / 8 / 8) make
four teams per round, so two encounters. The stage sets no points, so a result pays the defaults 1 / 0.5 / 0.
"""

from __future__ import annotations

import asyncio
import os
from collections import defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException
from shared.models.platform.outbox import EventOutbox
from shared.models.registration.registration import Registration, RegistrationRole
from shared.repository import CatalogRoleRepository
from shared.schemas.rpc import RpcReply
from shared.services.encounter.participants import active_teams
from shared.services.encounter.result import apply_result
from shared.testing.factories import add_entry
from src import schemas
from src.services.admin.stage import stage_service
from src.services.computation import standings_worker
from src.services.computation.jobs import MAX_ATTEMPTS, STALE_AFTER, jobs_service, recover_stale_computation_jobs
from src.services.individual_swiss import rounds as rounds_module
from src.services.individual_swiss.qualification import qualification_service
from src.services.standings.service import standings_service
from tests._encounter_layer import EncounterLayerCase, move_stage

ROLES = {"tank": 4, "damage": 8, "support": 8}


class IndividualSwissRoundsTests(EncounterLayerCase):
    async def _seed_pool(self, counts: dict[str, int]) -> None:
        """The profiles and a closed registration node; the stage created afterwards is wired to it."""
        tag = f"isw-{os.getpid()}-{self.workspace_id}"
        async with self.Session() as s:
            catalog = await CatalogRoleRepository().rated_rows(s, discipline="overwatch", workspace_id=None)
            node = models.FlowNode(
                tournament_id=self.tournament_id, kind="registration", name="Day 1", status="closed", config={}
            )
            s.add(node)
            await s.flush()
            node_id = node.id
            for role, count in counts.items():
                for index in range(count):
                    user = models.User(name=f"{tag}-{role}-{index}")
                    s.add(user)
                    await s.flush()
                    member = models.WorkspaceMember(workspace_id=self.workspace_id, player_id=user.id)
                    s.add(member)
                    await s.flush()
                    registration = Registration(
                        tournament_id=self.tournament_id,
                        display_name=f"{role}{index}",
                        workspace_member_id=member.id,
                    )
                    s.add(registration)
                    await s.flush()
                    await add_entry(s, node_id, registration.id, status="approved", balancer_status="ready")
                    s.add(
                        RegistrationRole(
                            registration_id=registration.id,
                            catalog_role=catalog[role],
                            dimension_id=catalog[role].dimension_id,
                            is_primary=True,
                            priority=0,
                            # Distinct inside a role, so the captain and the rank tiebreak are unambiguous.
                            rank_value=2000 + 100 * index,
                            is_active=True,
                        )
                    )
            await s.commit()

    async def _wire_pool(self, stage_id: int) -> None:
        """``registration.participants -> stage.participants``: ``create_stage`` wires only a tournament's first stage."""
        async with self.Session() as s:
            registration_id = await s.scalar(
                sa.select(models.FlowNode.id).where(
                    models.FlowNode.tournament_id == self.tournament_id, models.FlowNode.kind == "registration"
                )
            )
            stage_node_id = await s.scalar(sa.select(models.FlowNode.id).where(models.FlowNode.stage_id == stage_id))
            s.add(
                models.FlowEdge(
                    tournament_id=self.tournament_id,
                    source_node_id=registration_id,
                    source_port="participants",
                    target_node_id=stage_node_id,
                    target_port="participants",
                )
            )
            await s.commit()

    async def _start(self, **fields) -> int:
        async with self.Session() as s:
            stage = await stage_service.create_stage(
                s,
                self.tournament_id,
                schemas.StageCreate(
                    name="Swiss",
                    stage_type=enums.StageType.INDIVIDUAL_SWISS,
                    order=5,
                    max_rounds=2,
                    playoff_team_count=2,
                    **fields,
                ),
            )
            stage_id = stage.id
        await self._wire_pool(stage_id)
        await move_stage(self.Session, stage_id, enums.FlowNodeStatus.READY, enums.FlowNodeStatus.LIVE)
        return stage_id

    async def _round(self, stage_id: int, number: int) -> list[int]:
        async with self.Session() as s:
            return list(
                await s.scalars(
                    sa.select(models.BracketEncounter.encounter_id)
                    .where(models.BracketEncounter.stage_id == stage_id, models.BracketEncounter.round == number)
                    .order_by(models.BracketEncounter.encounter_id)
                )
            )

    async def _seats(self, encounter_id: int) -> list[tuple[int | None, str, list[tuple[int, bool]]]]:
        """``(team_id, name, [(member_id, is_captain)])`` per live seat, in slot order."""
        async with self.Session() as s:
            seats = await active_teams(s, encounter_id)
            members = defaultdict(list)
            for seat_id, member_id, is_captain in await s.execute(
                sa.select(
                    models.EncounterTeamMember.encounter_team_id,
                    models.EncounterTeamMember.workspace_member_id,
                    models.EncounterTeamMember.is_captain,
                ).where(models.EncounterTeamMember.encounter_id == encounter_id)
            ):
                members[seat_id].append((member_id, is_captain))
            return [(seat.team_id, seat.name, members[seat.id]) for seat in seats]

    async def _confirm(self, encounter_id: int, first: float, second: float, *, recalculate: bool = False) -> None:
        """``recalculate`` requests the standings in the same transaction, as every production path does."""
        async with self.Session() as s:
            encounter = await s.get_one(models.Encounter, encounter_id)
            seats = await active_teams(s, encounter_id)
            scores = (first, second)
            await apply_result(
                s,
                encounter,
                source=enums.EncounterResultSource.ADMIN,
                totals={seat.id: scores[index] for index, seat in enumerate(seats)},
                placements={seat.id: 1 if scores[index] == max(scores) else 2 for index, seat in enumerate(seats)},
                action=enums.EncounterResultAuditAction.CONFIRM,
                audit_source="admin",
                actor_user_id=None,
                reason="test",
            )
            if recalculate:
                await jobs_service.request_standings_recalculation(s, self.tournament_id)
            await s.commit()

    async def _run_job(self, job_id: int, *, redelivered: bool = False) -> models.TournamentComputationJob:
        with patch.object(standings_worker.db, "async_session_maker", self.Session):
            await standings_worker.process_standings_job(job_id, redelivered=redelivered)
        async with self.Session() as s:
            return await s.get_one(models.TournamentComputationJob, job_id)

    async def _recalculate(self, stage_id: int) -> int | None:
        """Run the standings job; the id of the round job it queued for the stage, if any."""
        async with self.Session() as s:
            job = await jobs_service.request_standings_recalculation(s, self.tournament_id)
            await s.commit()
        self.assertEqual("succeeded", (await self._run_job(job.id)).status)
        async with self.Session() as s:
            return await s.scalar(
                sa.select(models.TournamentComputationJob.id).where(
                    models.TournamentComputationJob.stage_id == stage_id,
                    models.TournamentComputationJob.operation == standings_worker.INDIVIDUAL_ROUND,
                    models.TournamentComputationJob.status.in_(("pending", "running")),
                )
            )

    async def _recalculate_and_generate(self, stage_id: int) -> list[int]:
        """The standings job, then the round job it queues: the encounter ids of the new round."""
        job_id = await self._recalculate(stage_id)
        return [] if job_id is None else (await self._run_job(job_id)).result_json["encounter_ids"]

    async def _table(self, stage_id: int) -> dict[int, models.PlayerStanding]:
        async with self.Session() as s:
            rows = await s.scalars(sa.select(models.PlayerStanding).where(models.PlayerStanding.stage_id == stage_id))
            return {row.workspace_member_id: row for row in rows}

    async def test_the_flow_from_start_to_the_last_round(self) -> None:
        await self._seed_pool(ROLES)
        stage_id = await self._start()

        table = await self._table(stage_id)
        self.assertEqual(20, len(table))
        self.assertEqual(
            {"tank": 4, "damage": 8, "support": 8}, {r: sum(x.role == r for x in table.values()) for r in ROLES}
        )

        round_one = await self._round(stage_id, 1)
        self.assertEqual(2, len(round_one))
        seen: set[int] = set()
        for encounter_id in round_one:
            for team_id, name, members in await self._seats(encounter_id):
                self.assertIsNone(team_id)
                self.assertEqual(5, len(members))
                ids = [member_id for member_id, _ in members]
                seen.update(ids)
                self.assertEqual(
                    ["tank", "damage", "damage", "support", "support"],
                    sorted((table[i].role for i in ids), key=["tank", "damage", "support"].index),
                )
                captains = [member_id for member_id, is_captain in members if is_captain]
                self.assertEqual([max(ids, key=lambda i: (table[i].rank, -i))], captains)
                self.assertEqual(f"Команда {table[captains[0]].display_name}", name)
        self.assertEqual(set(table), seen)

        # 2:0 and 2:1 for the first seats.
        await self._confirm(round_one[0], 2, 0)
        await self._confirm(round_one[1], 2, 1)
        winners = {m for e in round_one for m, _ in (await self._seats(e))[0][2]}
        generated = await self._recalculate_and_generate(stage_id)

        table = await self._table(stage_id)
        diffs = {round_one[0]: 2, round_one[1]: 1}
        for encounter_id in round_one:
            for index, (_, _, members) in enumerate(await self._seats(encounter_id)):
                for member_id, _ in members:
                    row = table[member_id]
                    won = index == 0
                    self.assertEqual(
                        (1.0 if won else 0.0, int(won), int(not won), 1),
                        (row.points, row.wins, row.losses, row.matches_played),
                    )
                    self.assertEqual(diffs[encounter_id] if won else -diffs[encounter_id], row.maps_won - row.maps_lost)
                    # The opponents' mean final points: the winners met losers (0), the losers met winners (1).
                    self.assertEqual(0.0 if won else 1.0, row.buchholz)
        for role in ROLES:
            places = sorted(r.position for r in table.values() if r.role == role)
            self.assertEqual(list(range(1, ROLES[role] + 1)), places)
        # K = 2 teams of the 4: the top 2 tanks, 4 damage, 4 support, and two captains among them.
        self.assertEqual(10, sum(r.is_qualified for r in table.values()))
        self.assertEqual(2, sum(r.is_captain for r in table.values()))
        self.assertTrue(all(r.is_qualified for r in table.values() if r.is_captain))

        # Round 2 exists once; the score lobbies put both winning teams together.
        self.assertEqual(2, len(generated))
        round_two = await self._round(stage_id, 2)
        self.assertEqual(2, len(round_two))
        lobby_one = {m for _, _, members in await self._seats(round_two[0]) for m, _ in members}
        self.assertEqual(winners, lobby_one)
        self.assertEqual([], await self._recalculate_and_generate(stage_id))
        self.assertEqual(2, len(await self._round(stage_id, 2)))

        # A correction of round 1 moves the points, re-pairs nothing and creates no round.
        await self._confirm(round_one[0], 0, 2)
        self.assertEqual([], await self._recalculate_and_generate(stage_id))
        corrected = await self._table(stage_id)
        first_seat, second_seat = [{m for m, _ in members} for _, _, members in await self._seats(round_one[0])]
        self.assertEqual({0.0}, {corrected[m].points for m in first_seat})
        self.assertEqual({1.0}, {corrected[m].points for m in second_seat})
        self.assertEqual(round_two, await self._round(stage_id, 2))
        self.assertEqual([], await self._round(stage_id, 3))

        # Round 2 closes: the stage is completed and there is no round 3.
        await self._confirm(round_two[0], 2, 0)
        await self._confirm(round_two[1], 2, 0)
        self.assertEqual([], await self._recalculate_and_generate(stage_id))
        async with self.Session() as s:
            run = await standings_service.recalculate_for_tournament(s, self.tournament_id)
        self.assertIn(stage_id, run.completed_stage_ids)
        self.assertEqual([], await self._round(stage_id, 3))
        final = await self._table(stage_id)
        self.assertEqual({2}, {row.matches_played for row in final.values()})
        self.assertEqual(20.0, sum(row.points for row in final.values()))

    async def test_the_rank_moves_by_the_stage_deltas_and_pairs_the_next_round(self) -> None:
        await self._seed_pool(ROLES)
        stage_id = await self._start(rank_win_delta=50, rank_loss_delta=30)
        self.assertTrue(all(row.rank == row.start_rank for row in (await self._table(stage_id)).values()))

        round_one = await self._round(stage_id, 1)
        await self._confirm(round_one[0], 2, 0)
        await self._confirm(round_one[1], 2, 1)
        await self._recalculate_and_generate(stage_id)
        table = await self._table(stage_id)
        self.assertEqual(
            {member: row.start_rank + (50 if row.wins else -30) for member, row in table.items()},
            {member: row.rank for member, row in table.items()},
        )
        # Round 2 is paired (and snapshotted) on the moved ranks.
        async with self.Session() as s:
            seat_ranks = dict(
                (
                    await s.execute(
                        sa.select(
                            models.EncounterTeamMember.workspace_member_id, models.EncounterTeamMember.rank
                        ).where(models.EncounterTeamMember.encounter_id.in_(await self._round(stage_id, 2)))
                    )
                ).all()
            )
        self.assertEqual({member: row.rank for member, row in table.items()}, seat_ranks)

        # A corrected result re-derives the rank: round 1's first seat now lost it.
        await self._confirm(round_one[0], 0, 2)
        await self._recalculate_and_generate(stage_id)
        corrected = await self._table(stage_id)
        first_seat = {m for m, _ in (await self._seats(round_one[0]))[0][2]}
        self.assertEqual(
            {m: corrected[m].start_rank - 30 for m in first_seat}, {m: corrected[m].rank for m in first_seat}
        )

        # Deltas edited to 0 put every rank back to where the stage started.
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(rank_win_delta=0, rank_loss_delta=0))
        async with self.Session() as s:
            await standings_service.recalculate_for_tournament(s, self.tournament_id)
        self.assertTrue(all(row.rank == row.start_rank for row in (await self._table(stage_id)).values()))

    async def test_a_pool_that_does_not_split_into_teams_is_refused_without_writes(self) -> None:
        await self._seed_pool({"tank": 4, "damage": 8, "support": 7})
        with self.assertRaises(BaseAPIException) as raised:
            await self._start()
        self.assertEqual(409, raised.exception.status_code)
        self.assertEqual("role_count_mismatch", raised.exception.detail["code"])
        async with self.Session() as s:
            self.assertEqual(
                0,
                await s.scalar(
                    sa.select(sa.func.count())
                    .select_from(models.PlayerStanding)
                    .where(models.PlayerStanding.tournament_id == self.tournament_id)
                ),
            )
            self.assertEqual(
                0,
                await s.scalar(
                    sa.select(sa.func.count())
                    .select_from(models.Encounter)
                    .where(models.Encounter.tournament_id == self.tournament_id)
                ),
            )

    async def test_a_playoff_larger_than_a_round_is_refused(self) -> None:
        await self._seed_pool(ROLES)
        async with self.Session() as s:
            stage = await stage_service.create_stage(
                s,
                self.tournament_id,
                schemas.StageCreate(
                    name="Swiss", stage_type=enums.StageType.INDIVIDUAL_SWISS, order=5, playoff_team_count=5
                ),
            )
            stage_id = stage.id
        await self._wire_pool(stage_id)
        with self.assertRaises(BaseAPIException) as raised:
            await move_stage(self.Session, stage_id, enums.FlowNodeStatus.READY, enums.FlowNodeStatus.LIVE)
        self.assertEqual("playoff_too_large", raised.exception.detail["code"])

    async def test_balance_mode_seats_the_balancers_teams_and_pairs_the_closest(self) -> None:
        """Balance mode asks balancer-service for the round's teams (stubbed here: the solver is its own service) and
        seats exactly those; the two teams closest in rank total meet."""
        await self._seed_pool(ROLES)
        asked: list[dict[str, object]] = []
        returned: list[list[int]] = []

        async def balancer(_broker, payload, subject, *, timeout):
            asked.append({"subject": subject, "shape": payload["shape"]})
            by_role: dict[str, list[int]] = defaultdict(list)
            for player in payload["players"]:
                by_role[player["role"]].append(player["id"])
            teams: list[list[int]] = [[] for _ in range(4)]
            for role, count in payload["shape"].items():
                for index, member_id in enumerate(by_role[role]):
                    teams[index // count].append(member_id)
            returned.extend(teams)
            return RpcReply(ok=True, data={"teams": teams})

        with (
            patch.object(rounds_module, "optional_broker", return_value=object()),
            patch.object(rounds_module, "request_rpc", side_effect=balancer),
        ):
            stage_id = await self._start(pairing_mode=enums.StagePairingMode.BALANCE)
        self.assertEqual(
            [{"subject": "rpc.balancer.round_teams", "shape": {"tank": 1, "damage": 2, "support": 2}}], asked
        )
        rank = {member_id: row.rank for member_id, row in (await self._table(stage_id)).items()}
        matches: list[list[list[int]]] = []
        for encounter_id in await self._round(stage_id, 1):
            seats = await self._seats(encounter_id)
            self.assertEqual([None, None], [team_id for team_id, _, _ in seats])
            matches.append([sorted(member_id for member_id, _ in members) for _, _, members in seats])
        self.assertEqual(sorted(sorted(team) for team in returned), sorted(team for match in matches for team in match))
        total = {tuple(team): sum(rank[m] for m in team) for match in matches for team in match}
        order = sorted(total.values())
        self.assertEqual(
            [order[0:2], order[2:4]], sorted(sorted(total[tuple(team)] for team in match) for match in matches)
        )

    @asynccontextmanager
    async def _balancer(self, during: Callable[[int], Awaitable[None]] | None = None) -> AsyncIterator[list[dict]]:
        """balancer-service stubbed: players in pool order fill the teams. ``during(n)`` runs while the ``n``-th call
        is out. Yields the pools it was asked about."""
        asked: list[dict] = []

        async def solve(_broker, payload, _subject, *, timeout):
            asked.append({p["id"]: p["rank"] for p in payload["players"]})
            if during is not None:
                await during(len(asked))
            by_role: dict[str, list[int]] = defaultdict(list)
            for player in payload["players"]:
                by_role[player["role"]].append(player["id"])
            teams = [
                [m for role, n in payload["shape"].items() for m in by_role[role][i * n : (i + 1) * n]]
                for i in range(4)
            ]
            return RpcReply(ok=True, data={"teams": teams})

        with (
            patch.object(rounds_module, "optional_broker", return_value=object()),
            patch.object(rounds_module, "request_rpc", side_effect=solve),
        ):
            yield asked

    async def _closed_first_round(self, **fields) -> tuple[int, int]:
        """A live ``balance`` stage whose round 1 is over; ``(stage_id, id of the round job the standings queued)``."""
        await self._seed_pool(ROLES)
        async with self._balancer():
            stage_id = await self._start(pairing_mode=enums.StagePairingMode.BALANCE, **fields)
        for encounter_id in await self._round(stage_id, 1):
            await self._confirm(encounter_id, 2, 0)
        job_id = await self._recalculate(stage_id)
        assert job_id is not None
        return stage_id, job_id

    async def test_the_solver_runs_after_the_standings_commit_and_holds_no_lock(self) -> None:
        stage_id, job_id = await self._closed_first_round()
        self.assertEqual(10, sum(row.wins for row in (await self._table(stage_id)).values()))
        self.assertEqual([], await self._round(stage_id, 2))

        async def nothing_is_locked(_call: int) -> None:
            async with self.Session() as s:
                for model, row_id in (
                    (models.Tournament, self.tournament_id),
                    (models.Stage, stage_id),
                    (models.TournamentComputationJob, job_id),
                ):
                    await s.execute(sa.select(model.id).where(model.id == row_id).with_for_update(nowait=True))

        async with self._balancer(nothing_is_locked) as asked:
            job = await self._run_job(job_id)
        self.assertEqual(1, len(asked))
        self.assertEqual("succeeded", job.status)
        self.assertEqual(await self._round(stage_id, 2), job.result_json["encounter_ids"])
        self.assertEqual(2, len(job.result_json["encounter_ids"]))

    async def test_a_result_corrected_during_the_solve_makes_the_round_start_over(self) -> None:
        stage_id, job_id = await self._closed_first_round(rank_win_delta=50, rank_loss_delta=30)
        first_match = (await self._round(stage_id, 1))[0]

        async def correct(call: int) -> None:
            if call == 1:
                await self._confirm(first_match, 0, 2)
                self.assertEqual(job_id, await self._recalculate(stage_id), "answered by the running job")

        async with self._balancer(correct) as asked:
            job = await self._run_job(job_id)
            self.assertEqual(("pending", 0), (job.status, job.attempts))
            self.assertEqual([], await self._round(stage_id, 2))
            self.assertEqual("succeeded", (await self._run_job(job_id)).status)
        ranks = {member: row.rank for member, row in (await self._table(stage_id)).items()}
        self.assertNotEqual(ranks, asked[0])
        self.assertEqual(ranks, asked[1])
        self.assertEqual(2, len(await self._round(stage_id, 2)))

    async def test_a_correction_still_waiting_for_its_recalculation_defers_the_round(self) -> None:
        """The correction is committed, the table is not recalculated yet: the pool read under the locks still has the
        old ranks and looks unchanged."""
        stage_id, job_id = await self._closed_first_round(rank_win_delta=50, rank_loss_delta=30)
        first_match = (await self._round(stage_id, 1))[0]

        async def correct(_call: int) -> None:
            await self._confirm(first_match, 0, 2, recalculate=True)

        async with self._balancer(correct):
            self.assertEqual("superseded", (await self._run_job(job_id)).status)
        self.assertEqual([], await self._round(stage_id, 2))

        async with self._balancer() as asked:
            self.assertEqual(2, len(await self._recalculate_and_generate(stage_id)))
        self.assertEqual([{m: row.rank for m, row in (await self._table(stage_id)).items()}], asked)

    async def test_a_correction_during_the_write_waits_for_the_round(self) -> None:
        """It arrives after the job saw the table is current and before the round is inserted: it may not commit in
        between, or the round would be seated from ranks already obsolete."""
        stage_id, job_id = await self._closed_first_round(rank_win_delta=50, rank_loss_delta=30)
        async with self.Session() as s:
            await s.execute(sa.update(models.Stage).where(models.Stage.id == stage_id).values(max_rounds=3))
            await s.commit()
        first_match = (await self._round(stage_id, 1))[0]
        ranks = {member: row.rank for member, row in (await self._table(stage_id)).items()}
        service, corrections = standings_worker.individual_swiss_rounds_service, []
        due_round = service.due_round

        async def correct_on_the_last_read(session, stage: int):
            if session.in_transaction():
                correction = asyncio.create_task(self._confirm(first_match, 0, 2, recalculate=True))
                corrections.append(correction)
                await asyncio.wait([correction], timeout=1)
                self.assertFalse(correction.done(), "the correction committed under the round being written")
            return await due_round(session, stage)

        async with asyncio.timeout(20), self._balancer() as asked:
            with patch.object(service, "due_round", correct_on_the_last_read):
                self.assertEqual("succeeded", (await self._run_job(job_id)).status)
            self.assertEqual([ranks], asked)
            (correction,) = corrections
            await correction

            # The correction came second: the round stays, and the next one is made from the corrected table.
            round_two = await self._round(stage_id, 2)
            self.assertEqual(2, len(round_two))
            self.assertEqual([], await self._recalculate_and_generate(stage_id))
            self.assertEqual(round_two, await self._round(stage_id, 2))
            for encounter_id in round_two:
                await self._confirm(encounter_id, 2, 0)
            self.assertEqual(2, len(await self._recalculate_and_generate(stage_id)))
        table = await self._table(stage_id)
        self.assertEqual({member: row.rank for member, row in table.items()}, asked[1])
        corrected = {m for m, _ in (await self._seats(first_match))[0][2]}
        self.assertTrue(all(table[member].losses for member in corrected))

    async def test_an_attempt_that_lost_its_claim_cannot_fail_the_job(self) -> None:
        """Attempt 2 is still asking the solver when its message is redelivered and attempt 3, the last, claims the job.
        Attempt 2 then times out: the job is not its own any more."""
        stage_id, job_id = await self._closed_first_round()
        async with self.Session() as s:
            (await s.get_one(models.TournamentComputationJob, job_id)).attempts = MAX_ATTEMPTS - 2
            await s.commit()
        solving, first_failed = [asyncio.Event(), asyncio.Event()], asyncio.Event()

        async def overlap(call: int) -> None:
            solving[call - 1].set()
            if call == 1:
                await solving[1].wait()
                raise TimeoutError
            await first_failed.wait()

        async with asyncio.timeout(20), self._balancer(overlap):
            first = asyncio.create_task(self._run_job(job_id))
            await solving[0].wait()
            second = asyncio.create_task(self._run_job(job_id, redelivered=True))
            self.assertEqual("running", (await first).status)
            first_failed.set()
            job = await second
        self.assertEqual(("succeeded", MAX_ATTEMPTS), (job.status, job.attempts))
        self.assertEqual(2, len(await self._round(stage_id, 2)))

    async def test_a_row_another_writer_holds_does_not_spend_an_attempt(self) -> None:
        stage_id, job_id = await self._closed_first_round()
        for column, value in (
            (models.Tournament.id, self.tournament_id),
            (models.Stage.id, stage_id),
            (models.TournamentRecalculationState.tournament_id, self.tournament_id),
        ):
            async with self._balancer(), self.Session() as writer:
                await writer.execute(sa.select(column).where(column == value).with_for_update())
                async with asyncio.timeout(10):
                    job = await self._run_job(job_id)
            self.assertEqual(("pending", 0), (job.status, job.attempts), column)
        async with self._balancer():
            self.assertEqual("succeeded", (await self._run_job(job_id)).status)

    async def test_a_round_reopened_during_the_solve_is_not_generated(self) -> None:
        stage_id, job_id = await self._closed_first_round()
        first_match = (await self._round(stage_id, 1))[0]

        async def reopen(_call: int) -> None:
            async with self.Session() as s:
                await s.execute(
                    sa.update(models.Encounter)
                    .where(models.Encounter.id == first_match)
                    .values(status=enums.EncounterStatus.OPEN, result_status=enums.EncounterResultStatus.NONE)
                )
                await s.commit()

        async with self._balancer(reopen) as asked:
            await self._run_job(job_id)
            job = await self._run_job(job_id)
        self.assertEqual(1, len(asked))
        self.assertEqual(("succeeded", 0), (job.status, job.result_json["generated"]))
        self.assertEqual([], await self._round(stage_id, 2))

    async def test_a_worker_killed_during_the_solve_leaves_a_job_recovery_runs(self) -> None:
        stage_id, job_id = await self._closed_first_round()

        async def killed(call: int) -> None:
            if call == 1:
                raise asyncio.CancelledError

        async with self._balancer(killed):
            with self.assertRaises(asyncio.CancelledError):
                await self._run_job(job_id)
            async with self.Session() as s:
                job = await s.get_one(models.TournamentComputationJob, job_id)
                self.assertEqual("running", job.status)
                job.started_at = job.updated_at = datetime.now(UTC) - 2 * STALE_AFTER
                await s.commit()
            await recover_stale_computation_jobs(self.Session)
            async with self.Session() as s:
                sent = await s.scalar(
                    sa.select(sa.func.count())
                    .select_from(EventOutbox)
                    .where(
                        EventOutbox.routing_key == "tournament.compute.standings",
                        EventOutbox.payload_json["job_id"].as_integer() == job_id,
                    )
                )
            self.assertEqual(2, sent)
            self.assertEqual("succeeded", (await self._run_job(job_id)).status)
        self.assertEqual(2, len(await self._round(stage_id, 2)))

    async def test_two_replicas_on_one_round_write_it_once(self) -> None:
        """The broker lost the first worker's connection and redelivered while that worker was still solving."""
        stage_id, job_id = await self._closed_first_round()
        solving = [asyncio.Event(), asyncio.Event()]

        async def until_both_solve(call: int) -> None:
            solving[call - 1].set()
            await solving[1].wait()

        async with asyncio.timeout(20), self._balancer(until_both_solve):
            first = asyncio.create_task(self._run_job(job_id))
            await solving[0].wait()
            await asyncio.gather(first, self._run_job(job_id, redelivered=True))
        async with self.Session() as s:
            self.assertEqual("succeeded", (await s.get_one(models.TournamentComputationJob, job_id)).status)
        self.assertEqual(2, len(await self._round(stage_id, 2)))

    async def test_an_unreachable_balancer_is_retried_and_leaves_the_standings(self) -> None:
        stage_id, job_id = await self._closed_first_round()
        with patch.object(rounds_module, "optional_broker", return_value=None):
            job = await self._run_job(job_id)
        self.assertEqual(("pending", 1), (job.status, job.attempts))
        self.assertIn("balancer_unavailable", job.error)
        self.assertEqual(10, sum(row.wins for row in (await self._table(stage_id)).values()))
        async with self._balancer():
            self.assertEqual("succeeded", (await self._run_job(job_id)).status)

    async def test_balance_mode_refuses_the_round_without_the_balancer(self) -> None:
        await self._seed_pool(ROLES)
        with patch.object(rounds_module, "optional_broker", return_value=None):
            with self.assertRaises(BaseAPIException) as refused:
                await self._start(pairing_mode=enums.StagePairingMode.BALANCE)
        self.assertEqual("balancer_unavailable", refused.exception.detail["code"])

    async def test_a_started_stage_starts_again_only_when_its_matches_are_gone(self) -> None:
        await self._seed_pool(ROLES)
        stage_id = await self._start()
        first_round = await self._round(stage_id, 1)
        self.assertEqual(2, len(first_round))

        async with self.Session() as s:
            with self.assertRaises(BaseAPIException) as refused:
                await stage_service.generate_encounters(
                    s, stage_id, notify=False, commit=True, schedule_standings=False
                )
        self.assertEqual(409, refused.exception.status_code)
        self.assertEqual(first_round, await self._round(stage_id, 1))

        # "Regenerate" with the matches deleted: the pool is frozen again instead of tripping the unique index.
        async with self.Session() as s:
            await s.execute(sa.delete(models.Encounter).where(models.Encounter.id.in_(first_round)))
            await s.commit()
        async with self.Session() as s:
            await stage_service.generate_encounters(s, stage_id, notify=False, commit=True, schedule_standings=False)
        self.assertEqual(20, len(await self._table(stage_id)))
        self.assertEqual(2, len(await self._round(stage_id, 1)))
        self.assertEqual([], await self._round(stage_id, 2))

    async def _lock(self, stage_id: int):
        async with self.Session() as s:
            stage = await s.get_one(models.Stage, stage_id)
            return await qualification_service.lock(s, stage)

    async def _set_playoff_teams(self, stage_id: int, count: int) -> None:
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(playoff_team_count=count))
        async with self.Session() as s:
            await standings_service.recalculate_for_tournament(s, self.tournament_id)

    async def _play_both_rounds(self, stage_id: int) -> list[int]:
        round_one = await self._round(stage_id, 1)
        await self._confirm(round_one[0], 2, 0)
        await self._confirm(round_one[1], 2, 1)
        await self._recalculate_and_generate(stage_id)
        round_two = await self._round(stage_id, 2)
        await self._confirm(round_two[0], 2, 0)
        await self._confirm(round_two[1], 2, 0)
        await self._recalculate_and_generate(stage_id)
        return round_two

    async def test_the_playoff_team_count_moves_the_cut_until_the_qualification_is_locked(self) -> None:
        await self._seed_pool(ROLES)
        stage_id = await self._start()
        round_two = await self._play_both_rounds(stage_id)
        table = await self._table(stage_id)
        self.assertEqual(
            (10, 2), (sum(r.is_qualified for r in table.values()), sum(r.is_captain for r in table.values()))
        )

        # K 2 -> 1: the cut is one team's worth per role (1 tank, 2 damage, 2 support) and one captain.
        await self._set_playoff_teams(stage_id, 1)
        table = await self._table(stage_id)
        self.assertEqual(
            {"tank": 1, "damage": 2, "support": 2},
            {role: sum(r.is_qualified for r in table.values() if r.role == role) for role in ROLES},
        )
        self.assertEqual(1, sum(r.is_captain for r in table.values()))

        # More teams than a round has is refused, and nothing changes.
        async with self.Session() as s:
            with self.assertRaises(BaseAPIException) as too_many:
                await stage_service.update_stage(s, stage_id, schemas.StageUpdate(playoff_team_count=5))
        self.assertEqual(409, too_many.exception.status_code)
        async with self.Session() as s:
            self.assertEqual(1, (await s.get_one(models.Stage, stage_id)).playoff_team_count)

        locked = await self._lock(stage_id)
        frozen = {member: (row.is_qualified, row.is_captain) for member, row in (await self._table(stage_id)).items()}
        self.assertEqual(5, len(locked.qualified))
        self.assertEqual(1, len(locked.captains))
        self.assertEqual(5, sum(qualified for qualified, _ in frozen.values()))

        # A result corrected after the lock moves the points, not who is a qualifier or a captain.
        before = await self._table(stage_id)
        await self._confirm(round_two[0], 0, 2)
        await self._confirm(round_two[1], 0, 2)
        async with self.Session() as s:
            await standings_service.recalculate_for_tournament(s, self.tournament_id)
        after = await self._table(stage_id)
        self.assertNotEqual({m: r.points for m, r in before.items()}, {m: r.points for m, r in after.items()})
        self.assertEqual(frozen, {m: (r.is_qualified, r.is_captain) for m, r in after.items()})

        # Frozen: the team count, a second lock and a restart are all refused.
        async with self.Session() as s:
            with self.assertRaises(BaseAPIException) as locked_count:
                await stage_service.update_stage(s, stage_id, schemas.StageUpdate(playoff_team_count=2))
        self.assertEqual(409, locked_count.exception.status_code)
        with self.assertRaises(BaseAPIException) as twice:
            await self._lock(stage_id)
        self.assertEqual(409, twice.exception.status_code)
