"""A match with a map played with named heroes only and without a ban.

Real Postgres, like the room loop these extend.
"""

from __future__ import annotations

import sqlalchemy as sa

from shared.core import enums
from shared.core.errors import BaseAPIException
from shared.models.encounter import Encounter
from shared.models.tournament.pick_ban import PickBanConfig
from src.services.encounter import pick_ban_config
from src.services.encounter.pick_ban_session import pick_ban_session_service
from tests.test_pick_ban_progressive_pool import BAN_A, FIRST, LOSER_NEW_MODE, MAPS, THIRD, ProgressivePoolCase
from tests.test_pregame_participations import FIRST_HERO, HEROES
from tests.test_pregame_room_loop import CorrectionCase, ban_ruleset

# The maps a series picks here are of three modes: another test files them under modes in the database both share.
SET = sorted(HEROES)[1:3]
OTHER_SET = sorted(HEROES)[:2]


def first_map_with(heroes: list[int], *, from_best_of: int = 3) -> dict:
    """The first map of a long enough series is played with ``heroes``; every other map has one ban per team."""
    rules = ban_ruleset()
    first = {
        "id": "first_map",
        "when": {
            "AND": [
                {"type": "map_index", "params": {"op": "==", "value": 1}},
                {"type": "best_of", "params": {"op": ">=", "value": from_best_of}},
            ]
        },
        "playable": heroes,
    }
    return {**rules, "phases": [first, *rules["phases"]]}


def on_map_one(heroes: list[int]) -> list[dict]:
    return [{"round": 1, "item_ids": heroes, "bans": False}]


class PlayableHeroesCase(ProgressivePoolCase, CorrectionCase):
    async def replace_rules(self, rules: dict) -> None:
        """The organizer saves new hero rules."""
        async with self.Session() as s:
            await s.execute(
                sa.update(PickBanConfig)
                .where(PickBanConfig.tournament_id == self.tournament_id, PickBanConfig.kind == enums.PickBanKind.HERO)
                .values(ruleset_json=rules)
            )
            await s.commit()

    async def open_match(self) -> None:
        """Both captains are ready: the map veto opens, and the healer opens whatever else is owed."""
        await self.open_map_room(ruleset=LOSER_NEW_MODE)
        await self.reconcile()

    async def play_map_one(self) -> None:
        await self.map_act(self.slot1, FIRST, "pick")
        await self.reconcile()


class FirstMapHeroesTests(PlayableHeroesCase):
    async def test_the_heroes_freeze_with_the_map_veto_and_the_map_has_no_bans(self) -> None:
        await self.save_config(first_map_with(OTHER_SET))
        waiting = await self.state()
        self.assertEqual(("not_ready", on_map_one(OTHER_SET)), (waiting["reason"], waiting["playable"]))
        # Nobody is ready yet: the captains see whatever the organizer has saved last.
        await self.replace_rules(first_map_with(SET))
        self.assertEqual(on_map_one(SET), (await self.state())["playable"])

        await self.open_match()
        await self.replace_rules(first_map_with(OTHER_SET))
        state = await self.state()
        self.assertIsNotNone(state["session"])
        self.assertEqual((on_map_one(SET), [], True), (state["playable"], state["pool"], state["is_complete"]))

        await self.play_map_one()
        state = await self.state()
        self.assertEqual(SET, [entry["item_id"] for entry in state["pool"]])
        self.assertEqual(([], True), (state["sequence"], state["is_complete"]))
        # Nothing is left to ban, so the map waits for its result, and the healer has nothing to repeat.
        self.assertFalse(await self.reconcile())

        await self.confirm_position(1, winner=self.slot1)
        await self.reconcile()
        await self.map_act(self.slot2, THIRD, "pick")
        await self.reconcile()
        state = await self.state()
        self.assertEqual((2, [self.slot2]), (state["current_round"], state["acting_team_ids"]))
        # The second map is an ordinary one: every hero of the pool can be banned, and the first stays on record.
        self.assertEqual(set(HEROES), {entry["item_id"] for entry in state["pool"] if entry["round"] == 2})
        self.assertEqual(on_map_one(SET), state["playable"])

    async def test_a_series_too_short_for_the_rule_bans_as_usual(self) -> None:
        await self.save_config(first_map_with(SET, from_best_of=5))
        await self.open_match()
        waiting = await self.state()
        self.assertEqual((None, "waiting_map", []), (waiting["session"], waiting["reason"], waiting["playable"]))
        await self.play_map_one()
        state = await self.state()
        self.assertEqual((1, [self.slot1], []), (state["current_round"], state["acting_team_ids"], state["playable"]))

    async def test_a_reset_during_the_veto_takes_the_saved_heroes(self) -> None:
        await self.save_config(first_map_with(OTHER_SET))
        await self.open_match()
        await self.replace_rules(first_map_with(SET))
        await self.reset(enums.PickBanKind.HERO)
        self.assertEqual(on_map_one(SET), (await self.state())["playable"])

    async def test_a_corrected_first_map_still_opens_the_second_one_for_its_new_loser(self) -> None:
        await self.save_config(first_map_with(SET))
        await self.open_match()
        await self.play_map_one()
        await self.confirm_position(1, winner=self.slot1)
        await self.reconcile()

        await self.correct(1, winner=self.slot2)
        await self.reconcile()
        await self.map_act(self.slot1, THIRD, "pick")
        await self.reconcile()
        state = await self.state()
        self.assertEqual((2, [self.slot1]), (state["current_round"], state["acting_team_ids"]))

    async def test_nobody_is_asked_who_opens_a_map_without_bans(self) -> None:
        self.rotation = enums.FirstBanRotation.RESULT_LOSER_CHOICE
        rules = ban_ruleset()
        second = {
            "id": "second_map",
            "when": {"type": "map_index", "params": {"op": "==", "value": 2}},
            "playable": SET,
        }
        await self.save_config({**rules, "phases": [second, *rules["phases"]]})
        await self.open_match()
        await self.play_map_one()
        await self.play_round()
        await self.confirm_position(1, winner=self.slot1)
        await self.reconcile()
        await self.correct(1, winner=self.slot2)
        await self.reconcile()
        await self.map_act(self.slot1, THIRD, "pick")
        await self.reconcile()
        state = await self.state()
        self.assertFalse(state["session"]["awaiting_choice"])
        offered = [entry["item_id"] for entry in state["pool"] if entry["round"] == 2]
        self.assertEqual((SET, True), (offered, state["is_complete"]))

        await self.confirm_position(2, winner=self.slot2)
        await self.reconcile()
        await self.map_act(self.slot1, BAN_A, "pick")
        await self.reconcile()
        self.assertTrue((await self.state())["session"]["awaiting_choice"])

    async def test_heroes_of_another_catalog_are_refused_at_save(self) -> None:
        async def save(heroes: list[int]) -> None:
            async with self.Session() as s:
                await pick_ban_config.validate_config(
                    s,
                    kind=enums.PickBanKind.HERO,
                    mode=enums.MapVetoMode.POOL,
                    ruleset=first_map_with(heroes),
                    item_ids=sorted(HEROES),
                    slots=[],
                    stage_id=None,
                    round=None,
                    discipline=self.discipline,
                )

        await save(SET)
        with self.assertRaises(BaseAPIException) as refused:
            await save([*SET, MAPS[0]])
        self.assertEqual("pool_item_not_in_catalog", refused.exception.detail[0].code)


class HeroOnlyRoomTests(PlayableHeroesCase):
    async def test_without_a_map_veto_the_match_opens_on_its_heroes(self) -> None:
        pick_ban = await self.start(first_map_with(SET))
        self.assertEqual(enums.MapVetoSessionStatus.COMPLETED, pick_ban.status)
        state = await self.state()
        self.assertEqual((SET, on_map_one(SET)), ([entry["item_id"] for entry in state["pool"]], state["playable"]))
        await self.confirm_position(1, winner=self.slot1)
        await self.reconcile()
        state = await self.state()
        self.assertEqual((2, [self.slot2]), (state["current_round"], state["acting_team_ids"]))
        await self.act(self.slot2, FIRST_HERO)
        async with self.Session() as s:
            encounter = await s.get_one(Encounter, self.encounter_id)
            self.assertFalse(await pick_ban_session_service.round_owed(s, encounter, enums.PickBanKind.HERO))
