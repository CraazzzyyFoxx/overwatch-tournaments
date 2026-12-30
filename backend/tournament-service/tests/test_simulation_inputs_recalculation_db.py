"""Whatever the title odds are simulated from raises the recalculation generation, once per edit.

``analytics-service`` reads only that generation, so an edit that does not raise it leaves the old odds on the page.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core import enums
from shared.core.enums import FlowNodeStatus
from shared.domain.bracket import generate_bracket, placeholder_seeds, skeleton_to_template
from shared.models import User
from shared.models.tournament.computation import TournamentRecalculationState
from shared.models.tournament.flow import FlowNode
from shared.models.tournament.stage import Stage
from src import schemas
from src.services.admin.stage import stage_service
from src.services.admin.team import team_service
from src.services.flow.lifecycle import flow_node_service
from tests._flow_playoff import GroupsToPlayoffCase, Setup

_S = FlowNodeStatus


class SimulationInputsTests(GroupsToPlayoffCase):
    async def _playoff(self, **options: Any) -> Setup:
        return await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 2}, playoff_type=enums.StageType.DOUBLE_ELIMINATION, **options
        )

    async def _raised(self, edit: Callable[[AsyncSession], Awaitable[Any]]) -> int:
        """How far ``edit`` moves the requested generation."""

        async def generation() -> int:
            state = TournamentRecalculationState
            async with self.Session() as s:
                query = sa.select(state.requested_generation).where(state.tournament_id == self.tournament_id)
                return await s.scalar(query) or 0

        before = await generation()
        async with self.Session() as s:
            await edit(s)
            await s.commit()
        return await generation() - before

    async def test_every_rule_of_a_stage_the_simulation_reads(self) -> None:
        setup = await self._playoff()
        for change in (
            {"de_grand_final_type": "with_reset"},
            {"seed_ranking": "cross"},
            {"max_rounds": 7},
            {"third_place_match": True},
            {"order": 12},
            {"best_of": {"default": 5}},
            {"best_of": {"default": 5, "final": 7}},
            {"best_of": {"default": 5, "final": 7, "by_round": {1: 1}}},
        ):
            data = schemas.StageUpdate.model_validate(change)
            with self.subTest(change):
                self.assertEqual(
                    1, await self._raised(lambda s, d=data: stage_service.update_stage(s, setup.playoff_stage_id, d))
                )
            with self.subTest(change, saved="again"):
                self.assertEqual(
                    0, await self._raised(lambda s, d=data: stage_service.update_stage(s, setup.playoff_stage_id, d))
                )
        renamed = schemas.StageUpdate(name="Finals", description="Sunday")
        self.assertEqual(
            0, await self._raised(lambda s: stage_service.update_stage(s, setup.playoff_stage_id, renamed))
        )

    async def test_a_custom_bracket_and_its_removal(self) -> None:
        setup = await self._playoff()
        template = skeleton_to_template(
            generate_bracket(enums.StageType.DOUBLE_ELIMINATION, placeholder_seeds(4)), upper_seeds=4, lower_seeds=0
        )
        stage_id = setup.playoff_stage_id
        self.assertEqual(1, await self._raised(lambda s: stage_service.set_bracket_template(s, stage_id, template)))
        self.assertEqual(1, await self._raised(lambda s: stage_service.clear_bracket_template(s, stage_id)))

    async def test_every_move_of_a_node_but_not_those_of_the_standings_job(self) -> None:
        setup = await self._playoff()

        def to(status: FlowNodeStatus) -> Callable[[AsyncSession], Awaitable[Any]]:
            return lambda s: flow_node_service.transition(s, setup.playoff_node_id, status, actor=None)

        for status in (_S.READY, _S.DRAFT, _S.READY, _S.LIVE, _S.COMPLETED):
            with self.subTest(status):
                self.assertEqual(1, await self._raised(to(status)))

        async with self.Session() as s:
            await s.execute(sa.update(FlowNode).where(FlowNode.id == setup.playoff_node_id).values(status=_S.LIVE))
            await s.commit()
        # The job that calls this completes its own generation afterwards; one more would run it twice.
        completes = {setup.playoff_stage_id}
        sync = flow_node_service.sync_stage_completion
        self.assertEqual(0, await self._raised(lambda s: sync(s, self.tournament_id, completes)))
        self.assertEqual("completed", await self._status(setup.playoff_node_id))

    async def test_stages_and_their_groups(self) -> None:
        setup = await self._playoff()
        new = schemas.StageCreate(name="Extra", stage_type=enums.StageType.ROUND_ROBIN, order=13)
        self.assertEqual(1, await self._raised(lambda s: stage_service.create_stage(s, self.tournament_id, new)))
        async with self.Session() as s:
            extra = await s.scalar(sa.select(Stage.id).where(Stage.name == "Extra"))
        self.assertEqual(1, await self._raised(lambda s: stage_service.delete_stage(s, extra)))

        def item(**fields: Any) -> Callable[[AsyncSession], Awaitable[Any]]:
            data = schemas.StageItemUpdate(**fields)
            return lambda s: stage_service.update_stage_item(s, setup.group_a_item_id, data)

        self.assertEqual(1, await self._raised(item(order=3)))
        self.assertEqual(0, await self._raised(item(name="Main bracket")))

    async def test_the_people_of_a_team_and_their_ranks(self) -> None:
        setup = await self._playoff()
        team_id = setup.teams["A3"]
        async with self.Session() as s:
            user = User(name=f"sim-{self.tournament_id}")
            s.add(user)
            await s.commit()
        user_id = user.id
        player = schemas.PlayerCreate(name="p", user_id=user_id, team_id=team_id, tournament_id=self.tournament_id)
        self.assertEqual(1, await self._raised(lambda s: team_service.create_player(s, player)))
        async with self.Session() as s:
            (created,) = (await team_service.get_team(s, team_id)).players

        def update(**fields: Any) -> Callable[[AsyncSession], Awaitable[Any]]:
            return lambda s: team_service.update_player(s, created.id, schemas.PlayerUpdate(**fields))

        self.assertEqual(1, await self._raised(update(rank=3000)))
        self.assertEqual(1, await self._raised(update(is_substitution=True)))
        self.assertEqual(0, await self._raised(update(name="q")))
        self.assertEqual(1, await self._raised(lambda s: team_service.delete_player(s, created.id)))
        self.assertEqual(1, await self._raised(lambda s: team_service.delete_team(s, team_id)))
