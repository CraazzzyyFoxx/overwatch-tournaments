"""The flow edits Bracket sends to swap two stages and to put a stage in front of another, against the start guards."""

from __future__ import annotations

from datetime import UTC, datetime

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.enums import FlowNodeStatus as S
from shared.core.errors import ApiHTTPException, BaseAPIException
from src import schemas
from src.schemas.flow import FlowChanges, FlowEdgeUpsert, FlowNodeUpsert
from src.services.admin.stage import stage_service
from src.services.flow.lifecycle import flow_node_service
from src.services.flow.service import flow_service
from tests._flow_case import FlowCase


class StageOrderTests(FlowCase):
    async def asyncSetUp(self) -> None:
        """registration (closed) -> formation (completed, 10 teams); every test wires its stages itself."""
        await super().asyncSetUp()
        async with self.Session() as s:
            s.add_all(
                models.Team(tournament_id=self.tournament_id, name=f"T{i}", balancer_name=f"T{i}") for i in range(10)
            )
            await s.commit()
        registration = await self.node("registration", "closed")
        self.formation = await self.node("formation", "completed", config={"mode": "balancer"})
        await self.edge(registration, "participants", self.formation, "players")

    async def _apply(self, changes: FlowChanges) -> None:
        async with self.Session() as s:
            await flow_service.apply_changes(s, self.tournament_id, changes, actor=self.actor)
            await s.commit()

    async def _move(self, node_id: int, target: S = S.READY) -> str:
        """The code of the refusal, or the status the node reached."""
        async with self.Session() as s:
            try:
                node = await flow_node_service.transition(s, node_id, target, actor=self.actor)
            except BaseAPIException as exc:
                self.assertEqual(409, exc.status_code)
                return exc.detail[0]["code"]
            await s.commit()
            return node.status

    async def _orders(self) -> dict[str, int]:
        async with self.Session() as s:
            rows = await s.execute(
                sa.select(models.Stage.name, models.Stage.order).where(models.Stage.tournament_id == self.tournament_id)
            )
            return dict(rows.all())

    async def _group(self) -> tuple[int, int]:
        stage_id, node_id = await self.stage(name="Group", order=1)
        async with self.Session() as s:
            s.add(models.StageItem(stage_id=stage_id, name="A", type=enums.StageItemType.GROUP, order=0))
            await s.commit()
        return stage_id, node_id

    async def test_swapping_a_playoff_wired_before_its_group_lets_the_group_start(self) -> None:
        playoff_stage, playoff = await self.stage(enums.StageType.SINGLE_ELIMINATION, name="Playoff", order=0)
        group_stage, group = await self._group()
        top = await self.node("filter", "pending", config={"mode": "top", "n": 8})
        async with self.Session() as s:  # the first stage is wired to the formation by the server
            teams = await s.scalar(sa.select(models.FlowEdge.id).where(models.FlowEdge.target_node_id == playoff))
        ranking = await self.edge(playoff, "ranking", top, "ranking")
        passed = await self.edge(top, "passed", group, "participants")
        self.assertEqual("input_not_final", await self._move(group))

        await self._apply(
            FlowChanges(
                edges=[
                    FlowEdgeUpsert(
                        id=teams, source=self.formation, source_port="teams", target=group, target_port="participants"
                    ),
                    FlowEdgeUpsert(id=ranking, source=group, source_port="ranking", target=top, target_port="ranking"),
                    FlowEdgeUpsert(
                        id=passed, source=top, source_port="passed", target=playoff, target_port="participants"
                    ),
                ],
                stage_orders={group_stage: 0, playoff_stage: 1},
            )
        )

        self.assertEqual({"Group": 0, "Playoff": 1}, await self._orders())

        self.assertEqual("input_not_final", await self._move(playoff))
        self.assertEqual("ready", await self._move(group))

    async def test_swapping_a_group_added_after_a_playoff_nothing_feeds_starts_the_group(self) -> None:
        """Funny Cup #14: the first group was deleted, its filter stayed, the new group was added after the playoff."""
        old_stage, old_group = await self._group()
        _, playoff = await self.stage(enums.StageType.SINGLE_ELIMINATION, name="Playoff", order=2)
        own = await self.node("filter", "pending", config={"n": 8, "mode": "per_item_top"})
        await self.edge(old_group, "ranking", own, "ranking")
        await self.edge(own, "passed", playoff, "participants")
        async with self.Session() as s:
            await stage_service.delete_stage(s, old_stage)
        _, group = await self._group()
        leftover = await self.node("filter", "pending", config={"n": 8, "mode": "top"})
        ranking = await self.edge(playoff, "ranking", leftover, "ranking")
        passed = await self.edge(leftover, "passed", group, "participants")
        self.assertEqual("input_not_final", await self._move(playoff))
        self.assertEqual("input_not_final", await self._move(group))

        await self._apply(
            FlowChanges(
                edges=[
                    FlowEdgeUpsert(id=ranking, source=group, source_port="ranking", target=own, target_port="ranking"),
                    FlowEdgeUpsert(
                        source=self.formation, source_port="teams", target=group, target_port="participants"
                    ),
                ],
                delete_edge_ids=[passed],
                delete_node_ids=[leftover],
            )
        )

        self.assertEqual("ready", await self._move(group))
        self.assertEqual("live", await self._move(group, S.LIVE))
        self.assertEqual("input_not_final", await self._move(playoff))

    async def test_a_group_put_in_front_of_a_playoff_whose_group_was_deleted_can_start(self) -> None:
        group_stage, group = await self._group()
        _, playoff = await self.stage(enums.StageType.SINGLE_ELIMINATION, name="Playoff", order=2)
        top = await self.node("filter", "pending", config={"mode": "top", "n": 8})
        await self.edge(group, "ranking", top, "ranking")
        passed = await self.edge(top, "passed", playoff, "participants")
        async with self.Session() as s:
            await stage_service.delete_stage(s, group_stage)
        # The filter stays behind with nothing to read, so the playoff can never start.
        self.assertEqual("input_not_final", await self._move(playoff))

        await self._apply(
            FlowChanges(
                nodes=[
                    FlowNodeUpsert(
                        ref="stage",
                        kind="stage",
                        name="Group 2",
                        stage=schemas.StageCreate(name="Group 2", stage_type=enums.StageType.SWISS, order=2),
                    ),
                    FlowNodeUpsert(ref="filter", kind="filter", name="Top", config={"mode": "top", "n": 8}),
                ],
                edges=[
                    FlowEdgeUpsert(
                        source=self.formation, source_port="teams", target="stage", target_port="participants"
                    ),
                    FlowEdgeUpsert(source="stage", source_port="ranking", target="filter", target_port="ranking"),
                    FlowEdgeUpsert(source="filter", source_port="passed", target=playoff, target_port="participants"),
                ],
                delete_edge_ids=[passed],
                delete_node_ids=[top],
            )
        )

        async with self.Session() as s:
            created = await s.scalar(sa.select(models.FlowNode).where(models.FlowNode.name == "Group 2"))
            s.add(models.StageItem(stage_id=created.stage_id, name="A", type=enums.StageItemType.GROUP, order=0))
            await s.commit()
        self.assertEqual("ready", await self._move(created.id))
        self.assertEqual("input_not_final", await self._move(playoff))

    async def test_a_refused_edit_leaves_the_phases_alone(self) -> None:
        playoff_stage, playoff = await self.stage(enums.StageType.SINGLE_ELIMINATION, name="Playoff", order=0)
        group_stage, _ = await self._group()
        self.assertEqual("ready", await self._move(playoff))
        async with self.Session() as s:
            wire = await s.scalar(sa.select(models.FlowEdge.id).where(models.FlowEdge.target_node_id == playoff))
        with self.assertRaises(ApiHTTPException) as caught:
            await self._apply(FlowChanges(delete_edge_ids=[wire], stage_orders={group_stage: 0, playoff_stage: 1}))
        self.assertEqual("node_frozen", caught.exception.detail[0]["code"])
        self.assertEqual({"Group": 1, "Playoff": 0}, await self._orders())

    async def test_phases_of_another_tournaments_or_a_deleted_stage_are_not_found(self) -> None:
        group_stage, group = await self._group()
        async with self.Session() as s:
            other = models.Tournament(
                workspace_id=self.workspace_id,
                discipline="overwatch",
                name=f"{self.tag}-other",
                slug=f"{self.tag}-other",
                start_date=datetime(2026, 11, 5, tzinfo=UTC),
                end_date=datetime(2026, 11, 6, tzinfo=UTC),
            )
            s.add(other)
            await s.commit()
            foreign = (
                await stage_service.create_stage(
                    s, other.id, schemas.StageCreate(name="F", stage_type=enums.StageType.ROUND_ROBIN, order=4)
                )
            ).id
        for changes in (
            FlowChanges(stage_orders={group_stage: 5, foreign: 0}),
            FlowChanges(delete_node_ids=[group], stage_orders={group_stage: 5}),
        ):
            with self.assertRaises(ApiHTTPException) as caught:
                await self._apply(changes)
            self.assertEqual(
                (404, "stage_not_found"), (caught.exception.status_code, caught.exception.detail[0]["code"])
            )
        self.assertEqual({"Group": 1}, await self._orders())
        async with self.Session() as s:
            self.assertEqual(4, await s.scalar(sa.select(models.Stage.order).where(models.Stage.id == foreign)))
