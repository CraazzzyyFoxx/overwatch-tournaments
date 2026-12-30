"""Title odds on real rows: what they are computed from, when, and who replaces whom.

Real Postgres. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from shared import models
from shared.core import enums
from shared.disciplines.overwatch.analytics.features.team_elo import load_rosters, load_series
from shared.repository import AnalyticsTournamentOddsRepository
from tests.field import Field, run_rolled_back

odds_repo = AnalyticsTournamentOddsRepository()


def test_the_series_are_read_in_order_and_a_technical_loss_counts_only_its_maps() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        red, blue, green = [await field.team(3000, 3100) for _ in range(3)]
        playoff = await field.stage("single_elimination", order=2)
        group = await field.stage("round_robin", order=1)
        await field.series(playoff, 1, (red, blue), (2, 1))
        await field.series(group, 2, (blue, green), (1, 1), best_of=2)
        await field.series(group, 1, (green, red), (0, 2))
        await field.series(group, 3, (red, blue))  # not played
        await field.series(group, 3, (red, None))  # half seated
        lost_in_the_room = await field.series(group, 4, (red, green), (2, 3), best_of=5)
        lost_before_it = await field.series(group, 5, (red, green), (0, 2))
        replayed = await field.series(group, 6, (red, green), (2, 0))
        now = datetime.now(UTC)
        await field.add(
            *(
                models.EncounterRoomEvent(
                    encounter_id=encounter.id, action="technical_loss", source="admin", created_at=now
                )
                for encounter in (lost_in_the_room, lost_before_it, replayed)
            )
        )
        await field.confirmed_map(lost_in_the_room, 1, 1, 2, places=True)
        await field.confirmed_map(lost_in_the_room, 2, 3, 2, places=False)
        await field.confirmed_map(lost_in_the_room, 3, 2, 2, places=False)  # a drawn map is nobody's
        await field.add(
            models.EncounterResultAudit(
                encounter_id=replayed.id,
                result_version=2,
                snapshot_scope="encounter",
                action=enums.EncounterResultAuditAction.CONFIRM,
                to_result_status=enums.EncounterResultStatus.CONFIRMED,
                after=[],
                source="admin",
                created_at=now + timedelta(hours=1),
            )
        )

        series = await load_series(session, [field.tournament.id])
        assert [tuple(row[1:]) for row in series.itertuples(index=False)] == [
            (green, red, 0, 2),
            (blue, green, 1, 1),
            (red, green, 2, 0),
            (red, green, 2, 0),
            (red, blue, 2, 1),
        ]

        rosters = await load_rosters(session, [field.tournament.id])
        assert {team: len(people) for team, people in rosters.items()} == {red: 2, blue: 2, green: 2}

    run_rolled_back(check)


def test_an_older_generation_never_replaces_a_newer_one() -> None:
    async def check(session) -> None:
        tournament = (await Field(session).open()).tournament
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        assert await odds_repo.upsert(session, {**row, "generation": 5})
        assert not await odds_repo.upsert(session, {**row, "generation": 4, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "ready"
        # The same generation may be stored again.
        assert await odds_repo.upsert(session, {**row, "generation": 5, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "failed"

    run_rolled_back(check)


def test_a_run_without_start_chances_keeps_the_stored_ones() -> None:
    async def check(session) -> None:
        tournament = (await Field(session).open()).tournament
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        await odds_repo.upsert(session, {**row, "generation": 1, "start": {"7": 0.25}})
        await odds_repo.upsert(session, {**row, "generation": 2, "start": {"7": 0.5}})
        await odds_repo.upsert(session, {**row, "generation": 3, "start": None})
        await odds_repo.upsert(session, {**row, "generation": 4})
        stored = await odds_repo.get(session, tournament.id)
        assert (stored.generation, stored.start) == (4, {"7": 0.5})

    run_rolled_back(check)
