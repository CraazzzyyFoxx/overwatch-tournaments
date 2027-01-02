"""A tournament built row by row on the real Postgres, inside one transaction that is rolled back."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker

from shared import models
from shared.core import enums
from shared.models.encounter import ScoringRule
from shared.services.encounter.result import apply_result
from shared.testing.db import real_db_sessionmaker


class _OneTransaction(AsyncSession):
    """A session inside the test's transaction, whose isolation nobody can change any more."""

    async def connection(self, *args: Any, execution_options: Any = None, **kwargs: Any) -> AsyncConnection:
        return await super().connection(*args, **kwargs)


def sessions_on(connection: AsyncConnection) -> async_sessionmaker[AsyncSession]:
    """Sessions whose commits only release savepoints of ``connection``'s transaction."""
    return async_sessionmaker(
        connection, class_=_OneTransaction, expire_on_commit=False, join_transaction_mode="create_savepoint"
    )


def run_rolled_back(check: Callable[[AsyncSession], Awaitable[None]]) -> None:
    """Run ``check`` on a session whose commits only release savepoints."""

    async def main() -> None:
        async with real_db_sessionmaker() as factory, factory.kw["bind"].connect() as conn:
            outer = await conn.begin()
            try:
                async with sessions_on(conn)() as session:
                    await check(session)
            finally:
                await outer.rollback()

    asyncio.run(main())


class Field:
    """A tournament of a new workspace with its teams, stages and series."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def add(self, *rows) -> None:
        self.session.add_all(rows)
        await self.session.flush()

    async def open(self, *, tier: str = "trusted", hidden_workspace: bool = False, **columns) -> Field:
        key = uuid.uuid4().hex
        self.workspace = models.Workspace(slug=key, name=key, verification_status=tier, is_hidden=hidden_workspace)
        await self.add(self.workspace)
        columns = {"status": enums.TournamentStatus.LIVE, "discipline": "overwatch"} | columns
        self.tournament = models.Tournament(workspace_id=self.workspace.id, name=key, slug=key, **columns)
        self.rule = ScoringRule(
            workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula="games >= best_of"
        )
        await self.add(self.tournament, self.rule)
        self.ids = self.tournament.id, self.workspace.id
        return self

    async def remove(self) -> None:
        """Delete a tournament that was committed, with its workspace and people."""
        session, tournament_id, workspace_id = self.session, *self.ids
        await session.rollback()
        member = models.WorkspaceMember
        people = (await session.scalars(sa.select(member.player_id).where(member.workspace_id == workspace_id))).all()
        for table, scope in (
            (models.WorkspaceEvent, models.WorkspaceEvent.tournament_id == tournament_id),
            (models.Tournament, models.Tournament.id == tournament_id),
            (models.Workspace, models.Workspace.id == workspace_id),
            (models.User, models.User.id.in_(people)),
        ):
            await session.execute(sa.delete(table).where(scope).execution_options(synchronize_session=False))
        await session.commit()

    async def recalculated(self) -> None:
        """The standings job finishes: the tournament is one generation further."""
        state = await self.session.get(models.TournamentRecalculationState, self.tournament.id)
        if state is None:
            state = models.TournamentRecalculationState(
                tournament_id=self.tournament.id, requested_generation=0, completed_generation=0
            )
            self.session.add(state)
        state.requested_generation += 1
        state.completed_generation += 1
        await self.session.flush()

    async def team(self, *ranks: int | None, people: list[models.User] | None = None) -> int:
        """A team of new players with these ranks, or of ``people``."""
        name = uuid.uuid4().hex
        team = models.Team(name=name, balancer_name=name, tournament_id=self.tournament.id)
        people = people or [models.User(name=f"{name}-{i}") for i in range(len(ranks))]
        await self.add(team, *people)
        members = [models.WorkspaceMember(workspace_id=self.workspace.id, player_id=person.id) for person in people]
        await self.add(*members)
        await self.add(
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
        await self.add(stage)
        return stage

    async def item(self, stage: models.Stage, *teams: int, kind: str = "group", order: int = 0) -> models.StageItem:
        item = models.StageItem(stage_id=stage.id, name=kind, type=enums.StageItemType(kind), order=order)
        await self.add(item)
        await self.add(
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
        await self.add(encounter)
        await self.add(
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
            .where(seat.encounter_id == encounter.id, seat.active.is_(True))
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

    async def confirm(self, encounter: models.Encounter, home: int, away: int) -> None:
        """The series' result through its real writer, which journals it."""
        first, second = await self.seats(encounter)
        await apply_result(
            self.session,
            encounter,
            source=enums.EncounterResultSource.ADMIN,
            totals={first.id: home, second.id: away},
            placements={first.id: 1 if home >= away else 2, second.id: 1 if away >= home else 2},
            action=enums.EncounterResultAuditAction.CONFIRM,
            audit_source="admin",
            actor_user_id=None,
            reason=None,
        )

    async def confirmed_map(self, encounter: models.Encounter, position: int, *result: int, places: bool) -> None:
        """One confirmed map; ``result`` are the seats' places or, without them, their round scores."""
        game = models.EncounterGame(
            encounter_id=encounter.id,
            position=position,
            state=enums.EncounterGameState.CONFIRMED,
            result_source=enums.EncounterGameResultSource.ADMIN,
            confirmed_at=datetime.now(UTC),
        )
        await self.add(game)
        await self.add(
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
