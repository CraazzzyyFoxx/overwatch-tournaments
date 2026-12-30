"""``get_feed_seats``: who the source's current table sends into a bracket, and whether their number fits it."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

import sqlalchemy as sa

from shared.core import enums
from shared.core.enums import FlowNodeStatus
from shared.domain.bracket import placeholder_bracket, skeleton_to_template
from shared.models.encounter import EncounterTeam
from shared.models.tournament.bracket_encounter import BracketEncounter
from shared.models.tournament.encounter_link import EncounterLink
from shared.models.tournament.flow import FlowEdge, FlowNode
from shared.models.tournament.stage import Stage, StageItem, StageItemInput
from shared.models.tournament.standings import Standing
from shared.models.tournament.team import Team
from src.services.admin.stage import stage_service
from src.services.flow.engine import flow_engine
from src.services.flow.lifecycle import flow_node_service
from tests._flow_playoff import GroupsToPlayoffCase, Setup

TOP_2_EACH = {"mode": "per_item_top", "n": 2}


class FeedSeatsDbTests(GroupsToPlayoffCase):
    async def _groups_status(self, setup: Setup, status: str, **standings: Any) -> None:
        """Move the groups' node, write ``standings`` over their whole table and recompute the flow. A running group
        has a match."""
        if status == "live":
            async with self.Session() as s:
                playing = set(
                    await s.scalars(
                        sa.select(BracketEncounter.stage_item_id).where(
                            BracketEncounter.stage_id == setup.groups_stage_id
                        )
                    )
                )
            for item_id in await self._group_items(setup):
                if item_id not in playing:
                    await self.encounter(None, None, stage_id=setup.groups_stage_id, item_id=item_id)
        async with self.Session() as s:
            await s.execute(sa.update(FlowNode).where(FlowNode.stage_id == setup.groups_stage_id).values(status=status))
            if standings:
                await s.execute(
                    sa.update(Standing).where(Standing.stage_id == setup.groups_stage_id).values(**standings)
                )
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()

    @asynccontextmanager
    async def _read_only(self):
        """A session whose transaction Postgres itself refuses to write or to lock rows in."""
        async with self.Session() as s:
            await s.execute(sa.text("SET TRANSACTION READ ONLY"))
            yield s

    async def _feed(self, setup: Setup) -> dict[str, Any]:
        async with self._read_only() as s:
            return await stage_service.get_feed_seats(s, setup.playoff_stage_id)

    async def _filter(self, setup: Setup, config: dict[str, Any]) -> None:
        async with self.Session() as s:
            await s.execute(sa.update(FlowNode).where(FlowNode.id == setup.filter_node_id).values(config=config))
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()

    async def _group_items(self, setup: Setup) -> list[int]:
        async with self.Session() as s:
            return list(
                await s.scalars(
                    sa.select(StageItem.id).where(StageItem.stage_id == setup.groups_stage_id).order_by(StageItem.order)
                )
            )

    async def _seat_groups(self, setup: Setup, places: int, *, empty: int = 0) -> None:
        """The first ``places`` teams of each group in its slots, then ``empty`` slots nobody is meant for."""
        async with self.Session() as s:
            s.add_all(
                StageItemInput(
                    stage_item_id=item_id,
                    slot=slot,
                    team_id=setup.teams[f"{letter}{slot}"] if slot <= places else None,
                    input_type=enums.StageItemInputType.FINAL if slot <= places else enums.StageItemInputType.EMPTY,
                )
                for letter, item_id in zip("AB", await self._group_items(setup), strict=True)
                for slot in range(1, places + empty + 1)
            )
            await s.commit()

    async def _feed_directly(self, setup: Setup) -> None:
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
        await self._feed_directly(setup)
        await self._seat_groups(setup, 3, empty=1)
        await self._slots(setup, 6)
        await self._groups_status(setup, "live")
        feed = await self._feed(setup)
        self.assertEqual((6, 6), (feed["count"], feed["places"]))
        self.assertEqual(["A1", "B1", "A2", "B2", "A3", "B3"], self._names(feed))

    async def test_everyone_of_a_stage_still_being_filled_is_no_number(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        await self._feed_directly(setup)
        await self._seat_groups(setup, 3, empty=1)
        await self._slots(setup, 6)
        await self._groups_status(setup, "draft", matches=0)
        feed = await self._feed(setup)
        self.assertEqual((None, None, []), (feed["count"], feed["places"], feed["seats"]))

    async def test_groups_smaller_than_the_rule_asks_for_are_no_number(self) -> None:
        for config in ({"mode": "per_item_top", "n": 4}, {"mode": "top", "n": 8}):
            with self.subTest(config):
                setup = await self._groups_to_playoff(filter_config=config)
                await self._seat_groups(setup, 3)
                await self._groups_status(setup, "draft", matches=0)
                self.assertIsNone((await self._feed(setup))["count"])
                await self._groups_status(setup, "live")
                self.assertEqual(6, (await self._feed(setup))["count"])
                await self._drop(setup)

    async def test_a_group_added_to_a_running_stage_makes_the_number_unknown_until_it_plays(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        await self._slots(setup, 6)
        await self._groups_status(setup, "live")
        ungrouped = await self.encounter(None, None, stage_id=setup.groups_stage_id, item_id=setup.group_a_item_id)
        async with self.Session() as s:
            # A match the organizer gave no group says nothing about the new one.
            await s.execute(
                sa.update(BracketEncounter).where(BracketEncounter.encounter_id == ungrouped).values(stage_item_id=None)
            )
            group = StageItem(stage_id=setup.groups_stage_id, name="C", type=enums.StageItemType.GROUP, order=2)
            s.add(group)
            await s.commit()
        for place in (0, 1, 2):
            if place:  # an entrant is ranked before the group has a match
                async with self.Session() as s:
                    team = Team(tournament_id=self.tournament_id, name=f"C{place}", balancer_name=f"C{place}")
                    s.add(team)
                    await s.flush()
                    s.add(
                        Standing(
                            tournament_id=self.tournament_id,
                            stage_id=setup.groups_stage_id,
                            stage_item_id=group.id,
                            team_id=team.id,
                            position=place,
                            matches=0,
                            points=0,
                        )
                    )
                    await flow_engine.recompute(s, self.tournament_id)
                    await s.commit()
            with self.subTest(entrants=place):
                feed = await self._feed(setup)
                self.assertEqual((None, None), (feed["count"], feed["places"]))
                self.assertEqual(["A1", "B1", "A2", "B2"], self._names(feed))
        await self.encounter(None, None, stage_id=setup.groups_stage_id, item_id=group.id)
        feed = await self._feed(setup)
        self.assertEqual((6, 6), (feed["count"], feed["places"]))
        self.assertEqual(["A1", "B1", None, "A2", "B2", None], self._names(feed))

    async def test_a_full_overall_cut_stays_known_beside_a_new_group(self) -> None:
        for config in ({"mode": "top", "n": 4}, {"mode": "range", "from": 2, "to": 5}):
            with self.subTest(config):
                setup = await self._groups_to_playoff(filter_config=config)
                await self._slots(setup, 8)
                await self._groups_status(setup, "live")
                async with self.Session() as s:
                    s.add(StageItem(stage_id=setup.groups_stage_id, name="C", type=enums.StageItemType.GROUP, order=2))
                    await s.commit()
                feed = await self._feed(setup)
                self.assertEqual((4, 8), (feed["count"], feed["places"]))
                await self._drop(setup)

    async def test_four_from_a_group_against_a_generated_bracket_of_eight(self) -> None:
        """MoonRise Mix Vol.4: the rule let 4 through, the bracket had 8 places."""
        setup = await self._groups_to_playoff(filter_config={"mode": "top", "n": 8}, per_group=4)
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
        await self._filter(setup, TOP_2_EACH)
        for status in ("draft", "ready", "live", "completed"):
            with self.subTest(status):
                await self._groups_status(setup, status)
                feed = await self._feed(setup)
                self.assertEqual((4, 8), (feed["count"], feed["places"]))

    async def test_a_bracket_with_a_missing_link_does_not_tell_its_size(self) -> None:
        for kind in (enums.StageType.SINGLE_ELIMINATION, enums.StageType.DOUBLE_ELIMINATION):
            with self.subTest(kind):
                setup = await self._groups_to_playoff(
                    filter_config={"mode": "per_item_top", "n": 4}, per_group=4, playoff_type=kind
                )
                async with self.Session() as s:
                    encounters = await stage_service.generate_encounters(s, setup.playoff_stage_id)
                self.assertEqual(8, (await self._feed(setup))["places"])
                async with self.Session() as s:
                    ids = [encounter.id for encounter in encounters]
                    last = await s.scalar(
                        sa.select(sa.func.max(EncounterLink.id)).where(EncounterLink.target_encounter_id.in_(ids))
                    )
                    await s.execute(sa.delete(EncounterLink).where(EncounterLink.id == last))
                    await s.commit()
                self.assertIsNone((await self._feed(setup))["places"])
                await self._drop(setup)

    async def test_a_different_number_from_each_group(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        first, second = await self._group_items(setup)
        await self._groups_status(setup, "live")
        await self._filter(setup, {"mode": "per_item_top", "n": 1, "per_item": {str(first): 3, str(second): 2}})
        feed = await self._feed(setup)
        self.assertEqual((5, ["A1", "B1", "A2", "B2", "A3"]), (feed["count"], self._names(feed)))
        async with self.Session() as s:
            await s.execute(sa.delete(Standing).where(Standing.stage_id == setup.groups_stage_id))
            await s.commit()
        await self._groups_status(setup, "draft")
        self.assertEqual(5, (await self._feed(setup))["count"])

    async def test_a_team_put_into_the_lower_bracket_by_hand_adds_no_place(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH, playoff_type=enums.StageType.DOUBLE_ELIMINATION)
        await self._slots(setup, 3)
        async with self.Session() as s:
            lower = StageItem(
                stage_id=setup.playoff_stage_id, name="Lower", type=enums.StageItemType.BRACKET_LOWER, order=1
            )
            s.add(lower)
            await s.flush()
            s.add(
                StageItemInput(
                    stage_item_id=lower.id,
                    slot=1,
                    team_id=setup.teams["B2"],
                    input_type=enums.StageItemInputType.FINAL,
                    seat_source="manual",
                )
            )
            await s.commit()
        await self._groups_status(setup, "live")

        feed = await self._feed(setup)
        self.assertEqual((4, 4), (feed["count"], feed["places"]))
        self.assertEqual(
            [("A1", False), ("B1", False), ("A2", False), ("B2", True)],
            [(seat["name"], seat["lower"]) for seat in feed["seats"]],
        )
        await self._groups_status(setup, "completed")
        await self._ready(setup)
        self.assertEqual(self._names(feed), await self._generated_seeds(setup))

    async def test_a_legacy_bracket_without_branches_is_read_as_it_would_be_seated(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={**TOP_2_EACH, "upper": 1}, playoff_type=enums.StageType.DOUBLE_ELIMINATION
        )
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
            await s.execute(sa.delete(StageItem).where(StageItem.stage_id == setup.playoff_stage_id))
            await s.commit()
        feed = await self._feed(setup)
        self.assertEqual((4, 4), (feed["count"], feed["places"]))
        self.assertEqual(["A1", "B1", "A2", "B2"], self._names(feed))
        await self._ready(setup)
        self.assertEqual(self._names(feed), await self._generated_seeds(setup))

    async def test_a_match_added_beside_the_bracket_leaves_its_size_unknown(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
        self.assertEqual(4, (await self._feed(setup))["places"])
        await self.encounter(None, None, stage_id=setup.playoff_stage_id, item_id=setup.playoff_item_id)
        self.assertIsNone((await self._feed(setup))["places"])

    async def test_leftover_seats_of_a_wider_rule_are_not_places(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 3})
        await self._ready(setup)
        async with self.Session() as s:
            await flow_node_service.transition(s, setup.playoff_node_id, FlowNodeStatus.DRAFT, actor=None)
            await s.execute(
                sa.update(StageItemInput)
                .where(StageItemInput.team_id == setup.teams["A1"])
                .values(seat_source="manual")
            )
            await s.commit()
        await self._filter(setup, TOP_2_EACH)
        feed = await self._feed(setup)
        self.assertEqual((4, 4), (feed["count"], feed["places"]))
        await self._ready(setup)
        self.assertEqual(4, len(await self._generated_seeds(setup)))

    async def test_a_running_swiss_names_only_the_teams_it_has_decided(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "swiss_status", "swiss_status": "qualified"}, per_group=4
        )
        async with self.Session() as s:
            await s.execute(
                sa.update(Stage)
                .where(Stage.id == setup.groups_stage_id)
                .values(stage_type="swiss", max_rounds=3, swiss_qualify_wins=2, swiss_eliminate_losses=2)
            )
            await s.execute(
                sa.update(Standing).where(Standing.team_id == setup.teams["B1"]).values(swiss_status="qualified")
            )
            await s.commit()
        await self._seat_groups(setup, 4)
        await self._slots(setup, 2)
        await self._groups_status(setup, "live")
        feed = await self._feed(setup)
        self.assertEqual((None, None, ["B1"]), (feed["count"], feed["places"], self._names(feed)))

        # Ended, its rows are the truth and are compared again.
        await self._groups_status(setup, "completed")
        feed = await self._feed(setup)
        self.assertEqual((1, 2, "final"), (feed["count"], feed["places"], feed["status"]))

    async def test_a_playoff_being_played_has_nothing_to_warn_about(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "top", "n": 8}, per_group=4)
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
        await self._filter(setup, TOP_2_EACH)
        await self._groups_status(setup, "completed")
        for status, count in (("ready", 4), ("live", None), ("completed", None)):
            with self.subTest(status):
                async with self.Session() as s:
                    await s.execute(
                        sa.update(FlowNode).where(FlowNode.id == setup.playoff_node_id).values(status=status)
                    )
                    await s.commit()
                self.assertEqual(count, (await self._feed(setup))["count"])

    async def test_a_bracket_fed_by_nothing_has_no_seats(self) -> None:
        setup = await self._groups_to_playoff(filter_config=TOP_2_EACH)
        async with self.Session() as s:
            await s.execute(sa.delete(FlowEdge).where(FlowEdge.target_node_id == setup.playoff_node_id))
            await s.commit()
        self.assertEqual({"status": None, "count": None, "places": None, "seats": []}, await self._feed(setup))
