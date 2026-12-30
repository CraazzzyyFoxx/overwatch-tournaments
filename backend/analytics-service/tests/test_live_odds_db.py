"""Title odds on real rows: what they are computed from, when, and who replaces whom.

Real Postgres. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.core import enums
from shared.disciplines.overwatch.analytics.features.team_elo import load_rosters, load_series
from shared.models.encounter import ScoringRule
from shared.repository import AnalyticsTournamentOddsRepository
from shared.testing.db import real_db_sessionmaker

odds_repo = AnalyticsTournamentOddsRepository()


def _run(check) -> None:
    async def main() -> None:
        async with real_db_sessionmaker() as factory, factory.kw["bind"].connect() as conn:
            outer = await conn.begin()
            sessions = async_sessionmaker(conn, expire_on_commit=False, join_transaction_mode="create_savepoint")
            try:
                async with sessions() as session:
                    await check(session)
            finally:
                await outer.rollback()

    asyncio.run(main())


class Field:
    """A tournament of a new workspace with its teams, stages and series."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def _add(self, *rows) -> None:
        self.session.add_all(rows)
        await self.session.flush()

    async def open(self, *, tier: str = "trusted", hidden_workspace: bool = False, **columns) -> Field:
        key = uuid.uuid4().hex
        self.workspace = models.Workspace(slug=key, name=key, verification_status=tier, is_hidden=hidden_workspace)
        await self._add(self.workspace)
        columns = {"status": enums.TournamentStatus.LIVE, "discipline": "overwatch"} | columns
        self.tournament = models.Tournament(workspace_id=self.workspace.id, name=key, slug=key, **columns)
        self.rule = ScoringRule(
            workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula="games >= best_of"
        )
        await self._add(self.tournament, self.rule)
        return self

    async def team(self, *ranks: int | None, people: list[models.User] | None = None) -> int:
        """A team of new players with these ranks, or of ``people``."""
        name = uuid.uuid4().hex
        team = models.Team(name=name, balancer_name=name, tournament_id=self.tournament.id)
        people = people or [models.User(name=f"{name}-{i}") for i in range(len(ranks))]
        await self._add(team, *people)
        members = [models.WorkspaceMember(workspace_id=self.workspace.id, player_id=person.id) for person in people]
        await self._add(*members)
        await self._add(
            *(
                models.Player(
                    name=person.name,
                    rank=rank,
                    team_id=team.id,
                    tournament_id=self.tournament.id,
                    workspace_member_id=member.id,
                )
                for person, member, rank in zip(people, members, ranks, strict=True)
            )
        )
        return team.id

    async def stage(self, stage_type: str, *, order: int = 1, **columns) -> models.Stage:
        stage = models.Stage(
            tournament_id=self.tournament.id,
            scoring_rule_id=self.rule.id,
            name=stage_type,
            stage_type=enums.StageType(stage_type),
            order=order,
            **columns,
        )
        await self._add(stage)
        return stage

    async def item(self, stage: models.Stage, *teams: int, kind: str = "group", order: int = 0) -> models.StageItem:
        item = models.StageItem(stage_id=stage.id, name=kind, type=enums.StageItemType(kind), order=order)
        await self._add(item)
        await self._add(
            *(
                models.StageItemInput(
                    stage_item_id=item.id, slot=slot, team_id=team, input_type=enums.StageItemInputType.FINAL
                )
                for slot, team in enumerate(teams, start=1)
            )
        )
        return item

    async def series(
        self,
        stage: models.Stage,
        round_number: int,
        teams: tuple[int | None, int | None],
        score: tuple[int, int] | None = None,
        *,
        item: models.StageItem | None = None,
        best_of: int = 3,
    ) -> models.Encounter:
        """One series between two teams; ``score`` finishes it."""
        encounter = models.Encounter(
            workspace_id=self.workspace.id,
            discipline=self.tournament.discipline,
            tournament_id=self.tournament.id,
            scoring_rule_id=self.rule.id,
            name="series",
            slot_count=2,
            best_of=best_of,
        )
        await self._add(encounter)
        await self._add(
            models.BracketEncounter(
                encounter_id=encounter.id,
                tournament_id=self.tournament.id,
                stage_id=stage.id,
                stage_item_id=item.id if item else None,
                round=round_number,
            ),
            *(
                models.EncounterTeam(
                    encounter_id=encounter.id,
                    tournament_id=self.tournament.id,
                    slot=slot,
                    team_id=team,
                    name=str(team),
                )
                for slot, team in enumerate(teams, start=1)
                if team is not None
            ),
        )
        if score is not None:
            await self.finish(encounter, *score)
        return encounter

    async def seats(self, encounter: models.Encounter) -> list[models.EncounterTeam]:
        seat = models.EncounterTeam
        rows = await self.session.scalars(
            sa.select(seat)
            .where(seat.encounter_id == encounter.id)
            .order_by(seat.slot)
            .execution_options(populate_existing=True)
        )
        return list(rows)

    async def finish(self, encounter: models.Encounter, home: int, away: int) -> None:
        encounter.status = enums.EncounterStatus.COMPLETED
        encounter.result_status = enums.EncounterResultStatus.CONFIRMED
        encounter.result_source = "admin"
        first, second = await self.seats(encounter)
        first.score, second.score = home, away
        first.placement, second.placement = 1 if home >= away else 2, 1 if away >= home else 2
        await self.session.flush()

    async def confirmed_map(self, encounter: models.Encounter, position: int, *result: int, places: bool) -> None:
        """One confirmed map; ``result`` are the seats' places or, without them, their round scores."""
        game = models.EncounterGame(
            encounter_id=encounter.id,
            position=position,
            state=enums.EncounterGameState.CONFIRMED,
            result_source=enums.EncounterGameResultSource.ADMIN,
            confirmed_at=datetime.now(UTC),
        )
        await self._add(game)
        await self._add(
            *(
                models.EncounterGameTeam(
                    game_id=game.id,
                    encounter_id=encounter.id,
                    encounter_team_id=seat.id,
                    **{"placement" if places else "score": value},
                )
                for seat, value in zip(await self.seats(encounter), result, strict=True)
            )
        )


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
        await field._add(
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
        await field._add(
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

    _run(check)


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

    _run(check)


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

    _run(check)
