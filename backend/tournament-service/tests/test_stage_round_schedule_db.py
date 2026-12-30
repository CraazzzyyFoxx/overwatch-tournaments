"""A stage's planned round starts, on real Postgres: saved, written onto the round's matches, stamped on matches
generated later -- including the ones a generation still holding the tournament lock is creating.

    uv run pytest tournament-service/tests/test_stage_round_schedule_db.py -v
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

import sqlalchemy as sa

from shared.domain.bracket import BracketSkeleton, Pairing
from shared.models.encounter import Encounter
from shared.models.tournament.bracket_encounter import BracketEncounter
from shared.models.tournament.stage import Stage
from shared.repository import TournamentRepository
from src import schemas
from src.services.admin.stage import stage_service
from src.services.bracket.persist import SeatTeam, persist_skeleton
from tests._encounter_layer import EncounterLayerCase

NOON = datetime(2026, 12, 19, 11, tzinfo=UTC)
TWO_PM = datetime(2026, 12, 19, 13, tzinfo=UTC)
MOVED = datetime(2026, 12, 19, 15, tzinfo=UTC)


class StageRoundScheduleTests(EncounterLayerCase):
    async def save(self, rounds: dict[int, datetime | None], keep: list[int] | None = None) -> Stage:
        async with self.Session() as s:
            update = schemas.StageUpdate(
                round_schedule=schemas.StageRoundScheduleUpdate(rounds=rounds, keep_encounter_ids=keep or [])
            )
            return await stage_service.update_stage(s, self.stage_id, update)

    async def times(self) -> dict[int, datetime | None]:
        async with self.Session() as s:
            rows = await s.execute(
                sa.select(Encounter.id, Encounter.scheduled_at)
                .join(BracketEncounter, BracketEncounter.encounter_id == Encounter.id)
                .where(BracketEncounter.stage_id == self.stage_id)
            )
            return dict(rows.all())

    async def generate(self, session, round_number: int) -> None:
        stage = await session.get_one(Stage, self.stage_id)
        await persist_skeleton(
            session,
            stage=stage,
            skeleton=BracketSkeleton(
                pairings=[Pairing(team_ids=(self.teams[0], self.teams[1]), round_number=round_number)],
                total_rounds=round_number,
            ),
            stage_item_id=self.item_id,
            teams_by_id={team_id: SeatTeam(name=f"t{i}") for i, team_id in enumerate(self.teams)},
            best_of_for_round=lambda _round, *, is_final: 3,
            is_elimination=False,
        )

    async def test_saving_moves_the_rounds_not_started_matches_and_keeps_the_rest(self) -> None:
        open_match = await self.encounter(0, 1)
        played = await self.encounter(2, 3, scores=[2, 0])
        kept = await self.encounter(0, 2, scheduled_at=MOVED)
        other_round = await self.encounter(1, 3, round_number=2)

        stage = await self.save({1: NOON, 3: TWO_PM}, keep=[kept])

        self.assertEqual(stage.round_schedule, {1: NOON, 3: TWO_PM})
        times = await self.times()
        self.assertEqual(times[open_match], NOON)
        self.assertIsNone(times[played])
        self.assertEqual(times[kept], MOVED)
        self.assertIsNone(times[other_round])

        stage = await self.save({1: None})
        self.assertEqual(stage.round_schedule, {3: TWO_PM})
        self.assertIsNone((await self.times())[open_match])

    async def test_a_round_generated_later_starts_at_its_planned_time(self) -> None:
        await self.save({2: NOON})
        async with self.Session() as s:
            await self.generate(s, 2)
            await self.generate(s, 3)
            await s.commit()
        by_round = await self._times_by_round()
        self.assertEqual(by_round, {2: [NOON], 3: [None]})

    async def test_a_plan_saved_while_a_round_is_generated_reaches_that_round(self) -> None:
        """The standings worker pairs a Swiss round under the tournament lock, reading the plan before this save."""
        async with self.Session() as worker:
            await TournamentRepository().lock_for_computation(worker, self.tournament_id)
            await self.generate(worker, 2)  # still the old (empty) plan
            save = asyncio.create_task(self.save({2: NOON}))
            await asyncio.sleep(0.5)
            self.assertFalse(save.done(), "the save must wait for the generation's lock")
            await worker.commit()
        await save
        self.assertEqual(await self._times_by_round(), {2: [NOON]})

    async def _times_by_round(self) -> dict[int, list[datetime | None]]:
        async with self.Session() as s:
            rows = await s.execute(
                sa.select(BracketEncounter.round, Encounter.scheduled_at)
                .join(Encounter, Encounter.id == BracketEncounter.encounter_id)
                .where(BracketEncounter.stage_id == self.stage_id)
                .order_by(BracketEncounter.round)
            )
            result: dict[int, list[datetime | None]] = {}
            for round_number, scheduled_at in rows.all():
                result.setdefault(round_number, []).append(scheduled_at)
            return result
