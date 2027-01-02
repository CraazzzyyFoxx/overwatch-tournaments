"""Stages are seated from their flow input's result rows when they turn ``ready`` (spec §5.3, plan Decisions 1-5)."""

from __future__ import annotations

import asyncio

import sqlalchemy as sa

from shared.core import enums
from shared.core.enums import FlowNodeStatus
from shared.core.errors import BaseAPIException
from shared.domain.bracket import BracketTemplate
from shared.models.encounter import Encounter
from shared.models.tournament.bracket_encounter import BracketEncounter
from shared.models.tournament.challonge import ChallongeMatchMapping, ChallongeSource
from shared.models.tournament.flow import FlowNode
from shared.models.tournament.stage import Stage, StageItem, StageItemInput
from shared.models.tournament.standings import Standing
from shared.services.encounter.participants import place_team, vacate_slot
from src import schemas
from src.services.admin.stage import stage_service
from src.services.challonge.sync.importer import ImportMixin
from src.services.flow.engine import flow_engine
from src.services.flow.lifecycle import flow_node_service
from src.services.tournament.events import enqueue_tournament_recalculation
from tests._flow_playoff import GroupsToPlayoffCase


class FlowSeatingDbTests(GroupsToPlayoffCase):
    async def test_ready_seats_the_playoff_from_filter_rows(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2}, seed_ranking="cross")
        await self._ready(setup)

        t = setup.teams
        seats = (await self._seats(setup.playoff_stage_id))["Bracket"]
        self.assertEqual(
            [(1, t["A1"]), (2, t["B1"]), (3, t["A2"]), (4, t["B2"])], [(slot, team) for slot, team, _, _ in seats]
        )
        self.assertEqual({enums.StageItemInputType.FINAL}, {kind for _, _, kind, _ in seats})
        results = await self._result_ids(setup.filter_node_id)
        self.assertEqual([results[team] for _, team, _, _ in seats], [source for _, _, _, source in seats])

    async def test_double_elimination_gets_its_lower_item(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 3, "upper": 1},
            playoff_type=enums.StageType.DOUBLE_ELIMINATION,
            seed_ranking="snake",
        )
        await self._ready(setup)

        t = setup.teams
        seats = await self._seats(setup.playoff_stage_id)
        self.assertEqual([t["A1"], t["B1"]], [team for _, team, _, _ in seats["Bracket"]])
        self.assertEqual([t["A2"], t["B2"], t["A3"], t["B3"]], [team for _, team, _, _ in seats["Lower bracket"]])
        async with self.Session() as s:
            lower_type = await s.scalar(
                sa.select(StageItem.type).where(
                    StageItem.stage_id == setup.playoff_stage_id, StageItem.name == "Lower bracket"
                )
            )
        self.assertEqual(enums.StageItemType.BRACKET_LOWER, lower_type)

    async def test_generated_legacy_double_bracket_can_seat_lower_starters(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 2, "upper": 1},
            playoff_type=enums.StageType.DOUBLE_ELIMINATION,
        )
        async with self.Session() as s:
            await stage_service.generate_encounters(s, setup.playoff_stage_id)
            # Old previews kept every match in one item, even with lower starters in the flow.
            await s.execute(
                sa.delete(StageItem).where(
                    StageItem.stage_id == setup.playoff_stage_id, StageItem.type == enums.StageItemType.BRACKET_LOWER
                )
            )
            await s.commit()
        await self._ready(setup)
        seats = await self._seats(setup.playoff_stage_id)
        self.assertCountEqual([setup.teams["A2"], setup.teams["B2"]], [i[1] for i in seats["Lower bracket"]])
        self.assertCountEqual([setup.teams["A1"], setup.teams["B1"]], [i[1] for i in seats["Bracket"]])

    async def test_admin_seeds_are_kept_and_stamped(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        t = setup.teams
        async with self.Session() as s:
            await stage_service.seed_teams(
                s, setup.playoff_stage_id, [t["A1"], t["B1"], t["A2"], t["B2"]], mode="snake_sr"
            )
        seeded = [(slot, team) for slot, team, _, _ in (await self._seats(setup.playoff_stage_id))["Bracket"]]

        await self._ready(setup)

        seats = (await self._seats(setup.playoff_stage_id))["Bracket"]
        self.assertEqual(seeded, [(slot, team) for slot, team, _, _ in seats])
        results = await self._result_ids(setup.filter_node_id)
        self.assertEqual([results[team] for _, team, _, _ in seats], [source for _, _, _, source in seats])

    async def test_a_partial_admin_seeding_is_completed_into_empty_slots(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        t = setup.teams
        async with self.Session() as s:
            await stage_service.seed_teams(s, setup.playoff_stage_id, [t["B1"], t["A1"]], mode="snake_sr")
            s.add_all(
                StageItemInput(
                    stage_item_id=setup.playoff_item_id, slot=slot, input_type=enums.StageItemInputType.EMPTY
                )
                for slot in (3, 4)
            )
            await s.commit()
        manual = [(slot, team) for slot, team, _, _ in (await self._seats(setup.playoff_stage_id))["Bracket"][:2]]

        await self._ready(setup)

        seats = (await self._seats(setup.playoff_stage_id))["Bracket"]
        self.assertEqual(manual, [(slot, team) for slot, team, _, _ in seats[:2]])
        self.assertEqual({t["A2"], t["B2"]}, {team for _, team, _, _ in seats[2:]})
        results = await self._result_ids(setup.filter_node_id)
        self.assertEqual([results[team] for _, team, _, _ in seats], [source for _, _, _, source in seats])
        async with self.Session() as s:
            sources = list(await s.scalars(sa.select(StageItemInput.seat_source).order_by(StageItemInput.slot)))
        self.assertEqual(["manual", "manual", "flow", "flow"], sources)

    async def test_ready_is_refused_when_the_unseated_teams_do_not_fit(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        t = setup.teams
        async with self.Session() as s:
            await stage_service.seed_teams(s, setup.playoff_stage_id, [t["A1"], t["B1"], t["A2"]], mode="snake_sr")

        refused = await self._refused(setup)

        self.assertEqual(409, refused.status_code)
        self.assertIn("not_enough_slots", str(refused.detail))
        self.assertIn(str(t["B2"]), str(refused.detail))
        self.assertEqual("draft", await self._status(setup.playoff_node_id))

    async def test_a_reverted_stage_is_reseated_from_the_changed_input(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 1})
        await self._ready(setup)
        self.assertEqual(2, len((await self._seats(setup.playoff_stage_id))["Bracket"]))
        async with self.Session() as s:
            await flow_node_service.transition(s, setup.playoff_node_id, FlowNodeStatus.DRAFT, actor=None)
            await s.execute(
                sa.update(FlowNode)
                .where(FlowNode.id == setup.filter_node_id)
                .values(config={"mode": "per_item_top", "n": 2})
            )
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()

        await self._ready(setup)

        t = setup.teams
        seated = {team for _, team, _, _ in (await self._seats(setup.playoff_stage_id))["Bracket"]}
        self.assertEqual({t["A1"], t["B1"], t["A2"], t["B2"]}, seated)

    async def test_a_seed_outside_the_input_is_refused(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        t = setup.teams
        async with self.Session() as s:
            await stage_service.seed_teams(
                s, setup.playoff_stage_id, [t["A1"], t["B1"], t["A2"], t["A3"]], mode="snake_sr"
            )

        refused = await self._refused(setup)

        self.assertEqual(409, refused.status_code)
        self.assertIn("seed_not_in_input", str(refused.detail))
        self.assertIn(str(t["A3"]), str(refused.detail))
        self.assertEqual("draft", await self._status(setup.playoff_node_id))

    async def test_boundary_tie_blocks_ready_until_a_pin(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2}, tie=("A2", "A3"))
        t = setup.teams

        refused = await self._refused(setup)
        self.assertEqual(409, refused.status_code)
        self.assertIn("boundary_tie", str(refused.detail))

        # What the pin's recalculation leaves behind: A3 pinned to place 2, nobody in a tie group.
        async with self.Session() as s:
            await s.execute(
                sa.update(Standing)
                .where(Standing.team_id == t["A3"])
                .values(position=2, is_pinned=True, tie_group=None)
            )
            await s.execute(sa.update(Standing).where(Standing.team_id == t["A2"]).values(position=3, tie_group=None))
            await flow_engine.recompute(s, self.tournament_id)
            await s.commit()
        await self._ready(setup)

        seated = [team for _, team, _, _ in (await self._seats(setup.playoff_stage_id))["Bracket"]]
        self.assertIn(t["A3"], seated)
        self.assertNotIn(t["A2"], seated)

    async def test_a_legacy_bracket_without_items_is_seated_and_generated(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        async with self.Session() as s:
            await s.execute(sa.delete(StageItem).where(StageItem.stage_id == setup.playoff_stage_id))
            await s.commit()

        await self._ready(setup)
        seats = (await self._seats(setup.playoff_stage_id))["Bracket"]
        self.assertCountEqual([setup.teams[t] for t in ("A1", "A2", "B1", "B2")], [s[1] for s in seats])
        async with self.Session() as s:
            generated = await stage_service.generate_encounters(s, setup.playoff_stage_id)
            self.assertEqual(3, len(generated))

    async def test_legacy_preview_can_be_generated_before_seating(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        async with self.Session() as s:
            await s.execute(sa.delete(StageItem).where(StageItem.stage_id == setup.playoff_stage_id))
            layout = await stage_service.get_bracket_template(s, setup.playoff_stage_id)
            await stage_service.set_bracket_template(
                s, setup.playoff_stage_id, BracketTemplate.model_validate(layout["template"])
            )
            preview = await stage_service.generate_encounters(s, setup.playoff_stage_id)
            (item,) = (await stage_service.get_stage(s, setup.playoff_stage_id)).items
            self.assertEqual(enums.StageItemType.SINGLE_BRACKET, item.type)
            self.assertEqual(3, len(preview))
            healed = await stage_service.get_bracket_template(s, setup.playoff_stage_id)
            self.assertTrue(healed["custom"])
            self.assertEqual(layout["template"], healed["template"])
        await self._ready(setup)
        async with self.Session() as s:
            filled = await stage_service.generate_encounters(s, setup.playoff_stage_id)
            self.assertCountEqual([e.id for e in preview], [e.id for e in filled])

    async def _legacy_preview(self, playoff_type: enums.StageType, **filter_config: int):
        """An all-TBD preview generated while the stage had no branches: its matches hang on no item."""
        setup = await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 2, **filter_config}, playoff_type=playoff_type
        )
        async with self.Session() as s:
            preview = await stage_service.generate_encounters(s, setup.playoff_stage_id)
            await s.execute(sa.delete(StageItem).where(StageItem.stage_id == setup.playoff_stage_id))
            await s.commit()
            self.assertEqual({None}, {item for _, _, item in await self._positions(setup)})
        return setup, sorted(encounter.id for encounter in preview)

    async def _positions(self, setup) -> list[tuple[int, int, enums.StageItemType | None]]:
        async with self.Session() as s:
            rows = await s.execute(
                sa.select(BracketEncounter.encounter_id, BracketEncounter.round, StageItem.type)
                .outerjoin(StageItem, StageItem.id == BracketEncounter.stage_item_id)
                .where(BracketEncounter.stage_id == setup.playoff_stage_id)
                .order_by(BracketEncounter.encounter_id)
            )
            return [tuple(row) for row in rows]

    async def _assert_adopted(self, setup, ids: list[int], upper: enums.StageItemType) -> None:
        positions = await self._positions(setup)
        self.assertEqual(ids, [encounter_id for encounter_id, _, _ in positions])
        for _, round_number, branch in positions:
            self.assertEqual(enums.StageItemType.BRACKET_LOWER if round_number < 0 else upper, branch)

    async def _seat_and_fill(self, setup, ids: list[int], upper: enums.StageItemType) -> None:
        await self._ready(setup)
        await self._assert_adopted(setup, ids, upper)
        async with self.Session() as s:
            filled = await stage_service.generate_encounters(s, setup.playoff_stage_id)
        self.assertEqual(ids, sorted(encounter.id for encounter in filled))
        seated = [team for encounter_id in ids for _, team in await self.seats(encounter_id)]
        self.assertCountEqual(["A1", "B1", "A2", "B2"], seated)

    async def test_a_legacy_single_elimination_preview_is_seated_and_filled_in_place(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.SINGLE_ELIMINATION)
        await self._seat_and_fill(setup, ids, enums.StageItemType.SINGLE_BRACKET)

    async def test_a_legacy_double_elimination_preview_is_seated_and_filled_in_place(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.DOUBLE_ELIMINATION, upper=1)
        await self._seat_and_fill(setup, ids, enums.StageItemType.BRACKET_UPPER)

    async def test_a_legacy_preview_without_branches_is_bulk_seeded_in_place(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.DOUBLE_ELIMINATION)
        teams = [setup.teams[name] for name in ("A1", "B1", "A2", "B2")]
        async with self.Session() as s:
            await stage_service.seed_teams(s, setup.playoff_stage_id, teams)
        await self._assert_adopted(setup, ids, enums.StageItemType.BRACKET_UPPER)
        seats = await self._seats(setup.playoff_stage_id)
        self.assertCountEqual(teams, [team for _, team, _, _ in seats["Upper bracket"]])
        async with self.Session() as s:
            filled = await stage_service.generate_encounters(s, setup.playoff_stage_id)
        self.assertEqual(ids, sorted(encounter.id for encounter in filled))

    async def test_a_legacy_preview_without_branches_can_be_regenerated(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.DOUBLE_ELIMINATION)
        async with self.Session() as s:
            rebuilt = await stage_service.generate_encounters(s, setup.playoff_stage_id, regenerate=True)
        self.assertEqual(len(ids), len(rebuilt))
        await self._assert_adopted(
            setup, sorted(encounter.id for encounter in rebuilt), enums.StageItemType.BRACKET_UPPER
        )

    async def test_a_played_bracket_without_branches_is_not_adopted(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.SINGLE_ELIMINATION)
        async with self.Session() as s:
            await s.execute(
                sa.update(Encounter).where(Encounter.id == ids[0]).values(status=enums.EncounterStatus.PENDING)
            )
            await s.commit()
        self.assertIn("stage_has_no_items", str((await self._refused(setup)).detail))
        async with self.Session() as s:
            with self.assertRaises(BaseAPIException) as refused:
                await stage_service.seed_teams(s, setup.playoff_stage_id, [setup.teams["A1"], setup.teams["B1"]])
        self.assertEqual(409, refused.exception.status_code)
        self.assertEqual({None}, {branch for _, _, branch in await self._positions(setup)})

    async def test_a_retired_seat_makes_a_preview_a_played_bracket(self) -> None:
        setup, ids = await self._legacy_preview(enums.StageType.SINGLE_ELIMINATION)
        async with self.Session() as s:
            self.assertTrue(await stage_service._is_untouched_preview(s, setup.playoff_stage_id))
            encounter = await s.get_one(Encounter, ids[0])
            await place_team(s, encounter, slot=1, team_id=setup.teams["A1"], name="A1", seed=1, members=())
            await vacate_slot(s, encounter, slot=1)
            self.assertFalse(await stage_service._is_untouched_preview(s, setup.playoff_stage_id))

    async def test_requalification_waits_for_the_stage_lock(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        await self._ready(setup)

        async def reseat() -> int:
            async with self.Session() as s:
                moved = await stage_service.reseat_ready_stages(s, self.tournament_id)
                await s.commit()
                return moved

        async with self.Session() as holder:
            await stage_service._lock_stage(holder, setup.playoff_stage_id)
            reseating = asyncio.create_task(reseat())
            await asyncio.sleep(0.5)
            self.assertFalse(reseating.done(), "a requalification must queue behind the stage lock")
        self.assertEqual(0, await asyncio.wait_for(reseating, 10))

    async def test_a_challonge_import_locks_its_stages_before_the_recalculation_state(self) -> None:
        setup = await self._groups_to_playoff(filter_config={"mode": "per_item_top", "n": 2})
        async with self.Session() as s:
            preview = await stage_service.generate_encounters(s, setup.playoff_stage_id)
            later = Stage(
                tournament_id=self.tournament_id,
                scoring_rule_id=self.rule_id,
                name="Later",
                stage_type=enums.StageType.SINGLE_ELIMINATION,
                order=12,
            )
            s.add(later)
            await s.flush()
            s.add(
                FlowNode(
                    tournament_id=self.tournament_id, kind="stage", name="Later", status="draft", stage_id=later.id
                )
            )
            moved = await s.get_one(BracketEncounter, preview[-1].id)
            moved.stage_id, moved.stage_item_id = later.id, None
            source = ChallongeSource(tournament_id=self.tournament_id, challonge_tournament_id=self.tournament_id)
            s.add_all(
                ChallongeMatchMapping(source=source, challonge_match_id=number, encounter_id=encounter.id)
                for number, encounter in enumerate(preview)
            )
            await s.commit()

        async def start() -> None:
            async with self.Session() as s:
                await ImportMixin._lock_unstarted_stages(s, self.tournament_id)
                await ImportMixin._start_challonge_stage_nodes(s, self.tournament_id)
                await s.commit()

        async with self.Session() as holder:
            await stage_service._lock_stage(holder, later.id)
            starting = asyncio.create_task(start())
            await asyncio.sleep(0.5)
            self.assertFalse(starting.done(), "the import must queue behind the stage lock")
            await holder.execute(sa.text("SET LOCAL lock_timeout='2s'"))
            await enqueue_tournament_recalculation(holder, self.tournament_id)
            await holder.commit()
        await asyncio.wait_for(starting, 10)
        self.assertEqual("live", await self._status(setup.playoff_node_id))

    async def test_a_group_stage_without_items_is_refused(self) -> None:
        setup = await self._groups_to_playoff(
            filter_config={"mode": "per_item_top", "n": 2}, playoff_type=enums.StageType.SWISS
        )
        async with self.Session() as s:
            await s.execute(sa.delete(StageItem).where(StageItem.stage_id == setup.playoff_stage_id))
            await s.commit()
        refused = await self._refused(setup)
        self.assertEqual(400, refused.status_code)
        self.assertIn("stage_has_no_items", str(refused.detail))

    def test_stage_has_no_advance_columns(self) -> None:
        columns = {c.name for c in Stage.__table__.columns} | {c.name for c in StageItem.__table__.columns}
        self.assertFalse({"advance_count", "advance_upper_count"} & columns)
        self.assertNotIn("advance_count", schemas.StageRead.model_fields)
