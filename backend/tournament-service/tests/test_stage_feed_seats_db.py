"""``get_feed_seats``: who the source's current table sends into a bracket, and whether their number fits it."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from shared.core import enums
from shared.models.encounter import EncounterTeam
from shared.models.tournament.bracket_encounter import BracketEncounter
from shared.models.tournament.flow import FlowEdge, FlowNode
from shared.models.tournament.stage import Stage, StageItem, StageItemInput
from shared.models.tournament.standings import Standing
from src.domain.bracket import placeholder_bracket, skeleton_to_template
from src.services.admin.stage import stage_service
from src.services.flow.engine import flow_engine
from tests._flow_playoff import GroupsToPlayoffCase, Setup

TOP_2_EACH = {"mode": "per_item_top", "n": 2}


class FeedSeatsDbTests(GroupsToPlayoffCase):
    async def _groups_status(self, setup: Setup, status: str, **standings: Any) -> None:
        """Move the groups' node, write ``standings`` over their whole table and recompute the flow."""
        async with self.Session() as s:
            await s.execute(sa.update(FlowNode).where(FlowNode.stage_id == setup.groups_stage_id).values(status=status))
            if standings:
                await s.execute(
                    sa.update(Standing).where(Standing.stage_id == setup.groups_stage_id).values(**standings)
                )
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()

    async def _feed(self, setup: Setup) -> dict[str, Any]:
        async with self.Session() as s:
            return await stage_service.get_feed_seats(s, setup.playoff_stage_id)

    @staticmethod
    def _names(feed: dict[str, Any]) -> list[str | None]:
        return [seat["name"] for seat in feed["seats"]]

    async def _slots(self, setup: Setup, count: int) -> None:
        async with self.Session() as s:
            s.add_all(
                StageItemInput(
                    stage_item_id=setup.playoff_item_id, slot=slot, input_type=enums.StageItemInputType.EMPTY
                )
                for slot in range(1, count + 1)
            )
            await s.commit()

    async def _generated_seeds(self, setup: Setup) -> list[str]:
        """The teams in the order generation seeded them."""
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
            rows = await s.execute(
                sa.select(EncounterTeam.team_id)
                .join(BracketEncounter, BracketEncounter.encounter_id == EncounterTeam.encounter_id)
                .where(BracketEncounter.stage_id == setup.playoff_stage_id)
                .order_by(EncounterTeam.seed)
            )
        name_of = {team_id: name for name, team_id in setup.teams.items()}
        return list(dict.fromkeys(name_of[team_id] for (team_id,) in rows))

    async def _drop(self, setup: Setup) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(FlowNode).where(FlowNode.tournament_id == self.tournament_id))
            await s.execute(sa.delete(Stage).where(Stage.id.in_([setup.groups_stage_id, setup.playoff_stage_id])))
            await s.execute(
                sa.text("DELETE FROM tournament.team WHERE id = ANY(:ids)"), {"ids": [*setup.teams.values()]}
            )
            await s.commit()

    async def test_running_groups_show_the_order_generation_seats(self) -> None:
        for ranking in ("slot", "cross", "snake", "random"):
            with self.subTest(ranking):
                setup = await self._groups_to_playoff(
                    filter_config={"mode": "per_item_top", "n": 3}, seed_ranking=ranking
                )
                await self._groups_status(setup, "live")
                running = await self._feed(setup)
                self.assertEqual(("tentative", 6, None), (running["status"], running["count"], running["places"]))

                await self._groups_status(setup, "completed")
                self.assertEqual({**running, "status": "final"}, await self._feed(setup))
                await self._ready(setup)
                self.assertEqual(self._names(running), await self._generated_seeds(setup))
                # Generated and filled: the same seats, and a bracket of exactly that size.
                self.assertEqual({**running, "status": "final", "places": 6}, await self._feed(setup))
                await self._drop(setup)

    async def test_lower_starters_follow_the_upper_ones(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 2, "upper": 1},
            playoff_type=enums.StageType.DOUBLE_ELIMINATION,
        )
        await self._groups_status(setup, "live")

        feed = await self._feed(setup)

        self.assertEqual(4, feed["count"])
        self.assertEqual(
            [("A1", False), ("B1", False), ("A2", True), ("B2", True)],
            [(seat["name"], seat["lower"]) for seat in feed["seats"]],
        )
        async with self.Session() as s:  # the read planned the missing lower branch and dropped it
            items = await s.scalar(
                sa.select(sa.func.count()).select_from(StageItem).where(StageItem.stage_id == setup.playoff_stage_id)
            )
        self.assertEqual(1, items)

    async def test_teams_ranked_without_a_result_hold_no_place(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        await self._groups_status(setup, "live", matches=0)
        feed = await self._feed(setup)
        self.assertEqual((4, [None] * 4), (feed["count"], self._names(feed)))

        async with self.Session() as s:  # only group A has played
            await s.execute(
                sa.update(Standing).where(Standing.stage_item_id == setup.group_a_item_id).values(matches=1)
            )
            await s.commit()
        self.assertEqual(["A1", None, "A2", None], self._names(await self._feed(setup)))

    async def test_the_rule_alone_gives_the_count_before_the_groups_have_teams(self) -> None:
        for config, count in (
            (TOP_2_EACH, 4),
            ({"mode": "per_item_top", "n": 2, "upper": 1}, 4),
            ({"mode": "top", "n": 5}, 5),
        ):
            with self.subTest(config):
                setup = await self._groups_to_playoff(filter_config=config)
                async with self.Session() as s:
                    await s.execute(sa.delete(Standing).where(Standing.stage_id == setup.groups_stage_id))
                    await s.commit()
                await self._groups_status(setup, "draft")
                feed = await self._feed(setup)
                self.assertEqual((count, [None] * count), (feed["count"], self._names(feed)))
                await self._drop(setup)

    async def test_hand_made_slots_are_places(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        await self._groups_status(setup, "live")
        await self._slots(setup, 8)
        feed = await self._feed(setup)
        self.assertEqual((4, 8), (feed["count"], feed["places"]))

    async def test_generated_matches_and_a_custom_layout_are_places(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "top", "n": 4}, per_group=4)
        await self._groups_status(setup, "live")
        kind = enums.StageType.SINGLE_ELIMINATION
        layout = skeleton_to_template(placeholder_bracket(kind, 8), upper_seeds=8, lower_seeds=0)
        async with self.Session() as s:
            await stage_service.set_bracket_template(s, setup.playoff_stage_id, layout)
        feed = await self._feed(setup)
        self.assertEqual((4, 8), (feed["count"], feed["places"]))

        async with self.Session() as s:
            await stage_service.clear_bracket_template(s, setup.playoff_stage_id)
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
        feed = await self._feed(setup)
        self.assertEqual((4, 4), (feed["count"], feed["places"]))

        async with self.Session() as s:  # the rule changed after the bracket was laid out
            await s.execute(
                sa.update(FlowNode).where(FlowNode.id == setup.filter_node_id).values(config={"mode": "top", "n": 8})
            )
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()
        feed = await self._feed(setup)
        self.assertEqual((8, 4), (feed["count"], feed["places"]))

    async def test_seats_by_hand_stay_where_generation_keeps_them(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        await self._slots(setup, 4)
        async with self.Session() as s:
            await s.execute(
                sa.update(StageItemInput)
                .where(StageItemInput.stage_item_id == setup.playoff_item_id, StageItemInput.slot == 2)
                .values(team_id=setup.teams["A2"], input_type=enums.StageItemInputType.FINAL, seat_source="manual")
            )
            await s.commit()

        feed = await self._feed(setup)
        self.assertEqual(["A1", "A2", "B1", "B2"], self._names(feed))
        await self._ready(setup)
        self.assertEqual(self._names(feed), await self._generated_seeds(setup))

    async def test_a_seat_by_hand_outside_the_input_leaves_whom_the_table_sends(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        async with self.Session() as s:
            await stage_service.seed_teams(s, setup.playoff_stage_id, [setup.teams["A3"], setup.teams["B3"]])
        feed = await self._feed(setup)
        self.assertEqual(["A1", "B1", "A2", "B2"], self._names(feed))
        self.assertEqual((4, 2), (feed["count"], feed["places"]))

    async def test_an_ended_stage_with_a_tie_at_the_cut_is_not_final(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH, tie=("A2", "A3"))
        self.assertEqual("tied", (await self._feed(setup))["status"])

    async def test_everyone_advances_over_a_direct_edge(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        async with self.Session() as s:
            source = await s.scalar(sa.select(FlowNode.id).where(FlowNode.stage_id == setup.groups_stage_id))
            await s.execute(sa.delete(FlowNode).where(FlowNode.id == setup.filter_node_id))
            s.add(
                FlowEdge(
                    tournament_id=self.tournament_id,
                    source_node_id=source,
                    source_port="ranking",
                    target_node_id=setup.playoff_node_id,
                    target_port="participants",
                )
            )
            await s.commit()
        await self._groups_status(setup, "live")
        feed = await self._feed(setup)
        self.assertEqual((6, ["A1", "B1", "A2", "B2", "A3", "B3"]), (feed["count"], self._names(feed)))

    async def test_a_running_swiss_counts_whom_it_will_pass(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "swiss_status", "swiss_status": "qualified"}, per_group=4
        )
        async with self.Session() as s:
            await s.execute(
                sa.update(Stage)
                .where(Stage.id == setup.groups_stage_id)
                .values(stage_type="swiss", max_rounds=3, swiss_qualify_wins=2, swiss_eliminate_losses=2)
            )
            items = await s.scalars(
                sa.select(StageItem.id).where(StageItem.stage_id == setup.groups_stage_id).order_by(StageItem.order)
            )
            s.add_all(
                StageItemInput(
                    stage_item_id=item_id,
                    slot=place,
                    team_id=setup.teams[f"{letter}{place}"],
                    input_type=enums.StageItemInputType.FINAL,
                )
                for letter, item_id in zip("AB", items, strict=True)
                for place in range(1, 5)
            )
            await s.execute(
                sa.update(Standing).where(Standing.team_id == setup.teams["B1"]).values(swiss_status="qualified")
            )
            await s.commit()
        await self._groups_status(setup, "live")
        feed = await self._feed(setup)
        self.assertEqual((4, ["B1", None, None, None]), (feed["count"], self._names(feed)))

    async def test_a_bracket_fed_by_nothing_has_no_seats(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        async with self.Session() as s:
            await s.execute(sa.delete(FlowEdge).where(FlowEdge.target_node_id == setup.playoff_node_id))
            await s.commit()
        self.assertEqual({"status": "tentative", "count": None, "places": None, "seats": []}, await self._feed(setup))
