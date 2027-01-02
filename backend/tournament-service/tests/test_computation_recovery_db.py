"""``recover_stale`` on the test Postgres: a job whose message or worker is gone runs again, and nothing runs twice."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa

from shared.core.errors import BaseAPIException
from shared.models.platform.outbox import EventOutbox
from shared.models.tournament.computation import TournamentComputationJob
from shared.services.tournament.computation import request_bracket_job
from src.services.computation import standings_worker
from src.services.computation.jobs import MAX_ATTEMPTS, STALE_AFTER, jobs_service, recover_stale_computation_jobs
from tests._encounter_layer import EncounterLayerCase

LONG_AGO = STALE_AFTER + timedelta(minutes=1)


class ComputationRecoveryTests(EncounterLayerCase):
    async def _request(self) -> int:
        async with self.Session() as s:
            job = await jobs_service.request_standings_recalculation(s, self.tournament_id)
            await s.commit()
            return job.id

    async def _claim(self, job_id: int, *, redelivered: bool = False) -> bool:
        async with self.Session() as s:
            return await jobs_service.claim_job(s, job_id, kind="standings", redelivered=redelivered) is not None

    async def _age(self, job_id: int, by: timedelta = LONG_AGO, **values) -> None:
        """As if nobody had touched the job for ``by``."""
        then = datetime.now(UTC) - by
        async with self.Session() as s:
            job = await s.get_one(TournamentComputationJob, job_id)
            job.created_at = job.updated_at = then
            if job.started_at is not None:
                job.started_at = then
            for name, value in values.items():
                setattr(job, name, value)
            await s.commit()

    async def _job(self, job_id: int) -> TournamentComputationJob:
        async with self.Session() as s:
            return await s.get_one(TournamentComputationJob, job_id)

    async def _messages(self, job_id: int) -> int:
        async with self.Session() as s:
            return await s.scalar(
                sa.select(sa.func.count())
                .select_from(EventOutbox)
                .where(
                    EventOutbox.event_type == "tournament_computation_job",
                    EventOutbox.payload_json["job_id"].as_integer() == job_id,
                )
            )

    async def _recover(self) -> None:
        await recover_stale_computation_jobs(self.Session)

    async def _run(self, job_id: int) -> None:
        with patch.object(standings_worker.db, "async_session_maker", self.Session):
            await standings_worker.process_standings_job(job_id)

    async def test_a_job_the_database_dropped_under_runs_again(self) -> None:
        """The recalculation loses its connection and so does the write that would mark the job failed: the message is
        gone, the row stays ``running``, and every new request used to get this dead row back."""
        job_id = await self._request()
        down = AsyncMock(side_effect=ConnectionError("gone"))
        with (
            patch.object(standings_worker.standings_service, "recalculate_for_tournament", down),
            patch.object(standings_worker.jobs_service, "mark_job_failed", down),
            self.assertRaises(ConnectionError),
        ):
            await self._run(job_id)
        self.assertEqual("running", (await self._job(job_id)).status)
        self.assertEqual(job_id, await self._request())

        await self._recover()
        self.assertEqual(1, await self._messages(job_id), "a job started a moment ago is left alone")

        await self._age(job_id)
        await self._recover()
        self.assertEqual(2, await self._messages(job_id))
        await self._run(job_id)
        self.assertEqual("succeeded", (await self._job(job_id)).status)

    async def test_two_replicas_send_one_message(self) -> None:
        job_id = await self._request()
        await self._age(job_id)
        await asyncio.gather(self._recover(), self._recover())
        await self._recover()
        self.assertEqual(2, await self._messages(job_id))

    async def test_a_job_a_worker_is_executing_is_not_sent_again(self) -> None:
        job_id = await self._request()
        self.assertTrue(await self._claim(job_id))
        await self._age(job_id)
        async with self.Session() as worker:
            await jobs_service.get_job(worker, job_id, for_update=True)
            await self._recover()
        self.assertEqual(1, await self._messages(job_id))

    async def test_the_second_message_of_a_started_job_starts_nothing(self) -> None:
        """Recovery sent a pending job again while its first message was still queued: two workers get one each."""
        job_id = await self._request()
        claims = await asyncio.gather(self._claim(job_id), self._claim(job_id))
        self.assertEqual([False, True], sorted(claims))
        self.assertEqual(1, (await self._job(job_id)).attempts)
        self.assertTrue(await self._claim(job_id, redelivered=True), "a redelivery means the first worker is gone")

    async def test_a_job_that_kills_every_worker_ends_as_failed(self) -> None:
        job_id = await self._request()
        for _ in range(MAX_ATTEMPTS):
            self.assertTrue(await self._claim(job_id))
            await self._age(job_id)
            await self._recover()
        self.assertFalse(await self._claim(job_id))
        self.assertEqual("failed", (await self._job(job_id)).status)

        sent = await self._messages(job_id)
        await self._age(job_id)
        await self._recover()
        self.assertEqual(sent, await self._messages(job_id))
        self.assertNotEqual(job_id, await self._request(), "the next request gets a job of its own")

    async def test_an_old_bracket_command_is_failed_instead_of_run(self) -> None:
        jobs = []
        for age in (LONG_AGO, timedelta(days=2)):
            async with self.Session() as s:
                job = await request_bracket_job(
                    s, tournament_id=self.tournament_id, stage_id=self.stage_id, operation="regenerate_stage"
                )
                await s.commit()
            await self._age(job.id, by=age)
            await self._recover()
            jobs.append(((await self._job(job.id)).status, await self._messages(job.id)))
            await self._age(job.id, status="failed")
        self.assertEqual([("pending", 2), ("failed", 1)], jobs)

    async def test_a_bracket_command_that_arrives_too_late_is_failed_at_the_claim(self) -> None:
        """Its message outlived the deadline before any sweep looked at it."""
        async with self.Session() as s:
            job = await request_bracket_job(
                s, tournament_id=self.tournament_id, stage_id=self.stage_id, operation="regenerate_stage"
            )
            await s.commit()
        await self._age(job.id, by=timedelta(days=1, minutes=1))
        async with self.Session() as s:
            self.assertIsNone(await jobs_service.claim_job(s, job.id, kind="bracket"))
        stored = await self._job(job.id)
        self.assertEqual(("failed", 0), (stored.status, stored.attempts))

    async def test_an_attempt_reclaimed_by_another_worker_can_neither_finish_nor_fail_the_job(self) -> None:
        job_id = await self._request()
        claims = []
        for redelivered in (False, True):
            async with self.Session() as s:
                job = await jobs_service.claim_job(s, job_id, kind="standings", redelivered=redelivered)
                claims.append(job.started_at)
        for error in (RuntimeError("late"), BaseAPIException(409, "late")):
            async with self.Session() as s:
                self.assertEqual("ignored", await jobs_service.mark_job_failed(s, job_id, error, claimed_at=claims[0]))
        async with self.Session() as s:
            self.assertIsNone(await jobs_service.get_claimed_job(s, job_id, claims[0]))
        async with self.Session() as s:
            self.assertIsNotNone(await jobs_service.get_claimed_job(s, job_id, claims[1]))
        self.assertEqual("running", (await self._job(job_id)).status)
