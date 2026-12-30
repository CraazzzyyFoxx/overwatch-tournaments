"""Bracket structure, seed migration and regeneration against PostgreSQL."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException
from shared.domain.pick_ban_rules import GENERIC_PRESETS_BY_ID
from src import schemas
from src.rpc import stage_admin
from src.services.admin.stage import stage_service
from src.services.computation import bracket_worker
from src.services.dashboard.readiness import readiness
from src.services.encounter import room_reconcile
from src.services.encounter.pick_ban_action import pick_ban_action_service
from tests._flow_case import FlowCase
from tests._rpc_fakes import CapturingBroker, make_identity

SE = enums.StageType.SINGLE_ELIMINATION
DE = enums.StageType.DOUBLE_ELIMINATION
SWISS = enums.StageType.SWISS
GROUP = enums.StageItemType.GROUP


class StageBranchesTests(FlowCase):
    async def test_fixed_branches_are_created_and_renamable(self) -> None:
        for kind, expected in (
            (SE, [("Bracket", "single_bracket", 0)]),
            (DE, [("Upper bracket", "bracket_upper", 0), ("Lower bracket", "bracket_lower", 1)]),
        ):
            stage_id, _ = await self.stage(kind, name=kind.value)
            async with self.Session() as s:
                stage = await stage_service.get_stage(s, stage_id)
                self.assertEqual(expected, [(i.name, i.type, i.order) for i in stage.items])
                item_id = stage.items[0].id
                for method, args in (
                    (stage_service.create_stage_item, (stage_id, schemas.StageItemCreate(name="X", type=GROUP))),
                    (stage_service.update_stage_item, (item_id, schemas.StageItemUpdate(type=GROUP))),
                    (stage_service.delete_stage_item, (item_id,)),
                ):
                    with self.assertRaises(BaseAPIException, msg=f"{kind}: {method.__name__}") as refused:
                        await method(s, *args)
                    self.assertEqual(409, refused.exception.status_code)
                    self.assertEqual("Bracket stages keep a fixed set of branches", refused.exception.detail)
                    await s.rollback()
                renamed = await stage_service.update_stage_item(s, item_id, schemas.StageItemUpdate(name="Playoff"))
                self.assertEqual("Playoff", renamed.name)

    async def _seed(self, s, item_id: int, names: str):
        teams = [models.Team(tournament_id=self.tournament_id, name=name, balancer_name=name) for name in names]
        s.add_all(teams)
        await s.flush()
        for slot, team in enumerate(teams, 1):
            s.add(
                models.StageItemInput(
                    stage_item_id=item_id,
                    slot=slot,
                    input_type=enums.StageItemInputType.FINAL,
                    team_id=team.id,
                    seat_source="manual",
                )
            )
        await s.commit()
        return [t.id for t in teams]

    async def test_bracket_conversion_keeps_custom_name_and_appends_lower_seeds(self) -> None:
        stage_id, _ = await self.stage(SE)
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            primary = stage.items[0].id
            teams = await self._seed(s, primary, "AB")
            de = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=DE))
            upper, lower = de.items
            self.assertEqual((primary, "Upper bracket"), (upper.id, upper.name))
            self.assertEqual(teams, [i.team_id for i in upper.inputs])
            self.assertFalse(lower.inputs)
            await stage_service.update_stage_item(s, primary, schemas.StageItemUpdate(name="Finals"))
            teams += await self._seed(s, lower.id, "CD")
            se = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=SE))
            (bracket,) = se.items
            self.assertEqual((primary, "Finals", "single_bracket"), (bracket.id, bracket.name, bracket.type))
            self.assertEqual(
                [(n, t, "manual") for n, t in enumerate(teams, 1)],
                [(i.slot, i.team_id, i.seat_source) for i in bracket.inputs],
            )

    async def test_groups_merge_in_order_and_can_be_recreated(self) -> None:
        stage_id, _ = await self.stage(SWISS)
        async with self.Session() as s:
            b = await stage_service.create_stage_item(
                s, stage_id, schemas.StageItemCreate(name="B", type=GROUP, order=1)
            )
            a = await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name="A", type=GROUP))
            ids = await self._seed(s, a.id, "AB") + await self._seed(s, b.id, "CD")
            de = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=DE))
            upper, lower = de.items
            self.assertEqual(ids, [i.team_id for i in upper.inputs])
            self.assertFalse(lower.inputs)
            swiss = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=SWISS))
            (group,) = swiss.items
            self.assertEqual(("Group A", GROUP), (group.name, group.type))
            self.assertEqual(ids, [i.team_id for i in group.inputs])
            await stage_service.delete_stage_item(s, group.id)
            self.assertFalse((await stage_service.get_stage(s, stage_id, populate_existing=True)).items)

    async def test_groups_merge_in_their_order_not_in_the_order_they_were_added(self) -> None:
        for kind in (SE, DE):
            with self.subTest(kind):
                stage_id, _ = await self.stage(SWISS, name=kind.value)
                async with self.Session() as s:
                    late, first = [
                        await stage_service.create_stage_item(
                            s, stage_id, schemas.StageItemCreate(name=name, type=GROUP, order=order)
                        )
                        for name, order in (("A", 0), ("B", -1))
                    ]
                    late_ids = await self._seed(s, late.id, "AB")
                    ids = await self._seed(s, first.id, "CD") + late_ids
                    bracket = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=kind))
                    slots = {i.slot: i.team_id for i in bracket.items[0].inputs}
                    self.assertEqual(dict(enumerate(ids, 1)), slots)

    async def test_individual_or_lobby_stage_does_not_replace_a_team_bracket(self) -> None:
        stage_id, _ = await self.stage(SE)
        for kind in (enums.StageType.INDIVIDUAL_SWISS, enums.StageType.FFA_LEAGUE):
            async with self.Session() as s:
                with self.assertRaises(BaseAPIException) as refused:
                    await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=kind))
                self.assertEqual(409, refused.exception.status_code)

    async def _preview(self):
        stage_id, _ = await self.stage(SE, best_of={"default": 5, "final": 7})
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            teams = await self._seed(s, stage.items[0].id, "ABCD")
            old = await stage_service.generate_encounters(s, stage_id)
            return stage_id, teams, [match.id for match in old]

    async def _regenerate(self, stage_id: int, action: str, subject: str = "stage_regenerate") -> dict:
        broker = CapturingBroker()
        stage_admin.register(broker, SimpleNamespace(exception=lambda *a, **k: None))
        grant = {
            "workspace_id": self.workspace_id,
            "rbac_roles": [],
            "rbac_permissions": [{"resource": "stage", "action": action}],
        }
        data = {"identity": make_identity(user_id=self.actor.id, workspaces=[grant]), "stage_id": stage_id}
        with patch.object(bracket_worker.db, "async_session_maker", self.Session):
            return await broker.handlers[f"rpc.tournament.{subject}"](data, None)

    def _rules(self, stage_id: int | None = None, round: int | None = None, **values) -> models.PickBanConfig:
        """Map rules of the tournament that wait for maps by round; a round's own say it is played without a pick."""
        steps = GENERIC_PRESETS_BY_ID["map_slot_veto"].ruleset.to_json()
        return models.PickBanConfig(
            tournament_id=self.tournament_id,
            kind=enums.PickBanKind.MAP,
            mode=enums.MapVetoMode.SLOTS,
            stage_id=stage_id,
            round=round,
            ruleset_json=steps if round is None else {"version": 2, "phases": []},
            **values,
        )

    async def test_clearing_the_matches_keeps_everything_else_of_the_stage(self) -> None:
        stage_id, teams, old = await self._preview()
        start = datetime(2026, 12, 19, 11, tzinfo=UTC)
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(round_schedule={"rounds": {1: start}}))
            s.add_all([self._rules(), self._rules(stage_id, 1, stage_type=SE), self._rules(stage_id, 2, stage_type=SE)])
            await s.commit()

        denied = await self._regenerate(stage_id, "read", "stage_encounters_clear")
        self.assertEqual("forbidden", denied["error"]["code"])
        cleared = await self._regenerate(stage_id, "update", "stage_encounters_clear")
        self.assertEqual({"deleted": len(old)}, cleared.get("data"), cleared)

        async with self.Session() as s:
            audit = await s.scalar(
                sa.delete(models.AuditLog)
                .where(models.AuditLog.action == "stage.encounters_clear", models.AuditLog.entity_id == stage_id)
                .returning(models.AuditLog.before_json)
            )
            await s.commit()
            self.assertEqual({"match_count": len(old)}, audit)
            encounter = models.Encounter
            self.assertFalse((await s.scalars(sa.select(encounter.id).where(encounter.id.in_(old)))).all())
            rounds = sa.select(models.PickBanConfig.round).where(models.PickBanConfig.stage_id == stage_id)
            self.assertCountEqual([1, 2], (await s.scalars(rounds)).all())
            # What the matches stood in the way of, and what they come back from.
            stage = await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=DE))
            self.assertEqual(teams, [seat.team_id for seat in stage.items[0].inputs])
            self.assertEqual(6, len(await stage_service.generate_encounters(s, stage_id)))
            first = await s.scalars(
                sa.select(encounter.scheduled_at)
                .join(models.BracketEncounter, models.BracketEncounter.encounter_id == encounter.id)
                .where(models.BracketEncounter.stage_id == stage_id, models.BracketEncounter.round == 1)
            )
            self.assertEqual([start, start], first.all())

    async def _pregame(self) -> tuple[bool | None, list[tuple[int, int, int]]]:
        """What the checklist says of the maps and bans, and of each stage: rounds not ready, rounds to look over."""
        async with self.Session() as s:
            found = await readiness.compute_readiness(s, self.tournament_id)
        stages = [(gap.stage_id, gap.rounds_blocked, gap.rounds_outdated) for gap in found.pregame_stages or []]
        self.assertEqual(sum(blocked for _, blocked, _ in stages), found.pregame_rounds_blocked)
        return found.pregame_configured, stages

    async def test_the_checklist_follows_the_rounds_a_stage_is_going_to_play(self) -> None:
        stage_id, _, _ = await self._preview()
        async with self.Session() as s:
            s.add_all([self._rules(), self._rules(stage_id, 1, stage_type=SE), self._rules(stage_id, 2, stage_type=SE)])
            await s.commit()
        self.assertEqual((True, []), await self._pregame())

        async with self.Session() as s:
            await stage_service.clear_encounters(s, stage_id)
            await s.commit()
        self.assertEqual((True, []), await self._pregame())
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=DE))
        # Rounds 1 and 2 are other matches now; the final and both lower rounds have no maps.
        self.assertEqual((True, [(stage_id, 3, 2)]), await self._pregame())
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(stage_type=SE))
        self.assertEqual((True, []), await self._pregame())

        async with self.Session() as s:
            await stage_service.delete_stage(s, stage_id)
        # The rounds' rules went with the stage: what is left waits for a bracket, and that is not done.
        self.assertEqual((False, []), await self._pregame())
        await self.stage(SE)
        self.assertEqual((False, []), await self._pregame())
        swiss_id, _ = await self.stage(SWISS, max_rounds=3)
        self.assertEqual((True, [(swiss_id, 3, 0)]), await self._pregame())

    async def _group(self, stage_id: int, name: str, teams: str = "") -> int:
        async with self.Session() as s:
            group = await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name=name, type=GROUP))
            await self._seed(s, group.id, teams)
            return group.id

    async def _play(self, group: int, round_: int) -> None:
        """The group is done with everything up to this round."""
        position, encounter = models.BracketEncounter, models.Encounter
        async with self.Session() as s:
            matches = sa.select(position.encounter_id).where(position.stage_item_id == group)
            await s.execute(
                sa.update(encounter)
                .where(encounter.id.in_(matches))
                .values(
                    status=enums.EncounterStatus.COMPLETED,
                    result_status=enums.EncounterResultStatus.CONFIRMED,
                    result_source=enums.EncounterResultSource.ADMIN,
                )
            )
            await s.execute(sa.update(position).where(position.stage_item_id == group).values(round=round_))
            await s.commit()

    async def test_the_checklist_asks_for_the_maps_of_every_group_until_its_last_round(self) -> None:
        stage_id, _ = await self.stage(SWISS, max_rounds=3)
        groups = [await self._group(stage_id, "A", "CDEFGH"), await self._group(stage_id, "B", "IJKLMN")]
        async with self.Session() as s:
            s.add(self._rules())
            await stage_service.generate_encounters(s, stage_id)

        # A is through round 2 while B still plays round 1: rounds 2 and 3 are ahead of B.
        await self._play(groups[0], 2)
        self.assertEqual((True, [(stage_id, 3, 0)]), await self._pregame())
        # Everything is played: no round waits for maps, and none is unknown.
        for group in groups:
            await self._play(group, 3)
        self.assertEqual((True, []), await self._pregame())

    async def test_a_group_added_to_a_running_stage_has_all_its_rounds_ahead(self) -> None:
        async with self.Session() as s:
            s.add(self._rules())
            await s.commit()
        round_robin = enums.StageType.ROUND_ROBIN
        for kind, first, played, left, late, ahead in (
            # The first group has a round of its own left, the third; the new one has to start from the first.
            (SWISS, "ABCDEF", 2, 1, "GHIJKL", 3),
            # A round robin is generated whole, and a larger group plays longer than the one before it.
            (round_robin, "ABCD", 3, 0, "GHIJKL", 5),
        ):
            with self.subTest(kind=kind):
                stage_id, _ = await self.stage(kind, name=kind.value, max_rounds=3)

                async def blocked(of: int = stage_id) -> int:
                    return sum(rounds for stage, rounds, _ in (await self._pregame())[1] if stage == of)

                group = await self._group(stage_id, "A", first)
                async with self.Session() as s:
                    await stage_service.generate_encounters(s, stage_id)
                await self._play(group, played)
                self.assertEqual(left, await blocked())
                await self._group(stage_id, "Empty")
                self.assertEqual(left, await blocked())
                await self._group(stage_id, "B", late)
                self.assertEqual(ahead, await blocked())

    async def test_planned_series_reach_the_longest_match_of_a_round(self) -> None:
        async def planned(kind: enums.StageType, names: str = "", **fields) -> dict[int, int]:
            stage_id, _ = await self.stage(kind, name=kind.value, **fields)
            async with self.Session() as s:
                stage = await stage_service.get_stage(s, stage_id)
                if names and kind in (enums.StageType.ROUND_ROBIN, SWISS):
                    item = await stage_service.create_stage_item(
                        s, stage_id, schemas.StageItemCreate(name="A", type=GROUP)
                    )
                    await self._seed(s, item.id, names)
                elif names:
                    await self._seed(s, stage.items[0].id, names)
                stage = await stage_service.get_stage(s, stage_id, populate_existing=True)
                return {one["round"]: one["best_of"] for one in await stage_service.planned_series(s, stage, {})}

        self.assertEqual({1: 3, 2: 7}, await planned(SE, "ABCD", best_of={"default": 3, "final": 7}))
        self.assertEqual({}, await planned(DE))
        round_robin = enums.StageType.ROUND_ROBIN
        self.assertEqual([1, 2, 3], list(await planned(round_robin, "ABCD")))
        self.assertEqual([1, 2, 3, 4, 5], list(await planned(round_robin, "ABCDE")))
        # A Swiss of four has met everyone in three rounds, however many it is allowed; thresholds change that.
        self.assertEqual([1, 2, 3], list(await planned(SWISS, "ABCD", max_rounds=5)))
        self.assertEqual([1, 2, 3, 4, 5], list(await planned(SWISS, "ABCD", max_rounds=5, swiss_qualify_wins=3)))
        # From round 2 on somebody can win a second time, which here ends their Swiss.
        self.assertEqual(
            {1: 1, 2: 5, 3: 5},
            await planned(SWISS, max_rounds=3, swiss_qualify_wins=2, best_of={"default": 1, "swiss_qualify": 5}),
        )
        # A round robin made out of that Swiss keeps the settings and does not play by them.
        lengths = {"default": 1, "swiss_qualify": 5}
        self.assertEqual({1: 1}, await planned(round_robin, "AB", swiss_qualify_wins=1, best_of=lengths))

        # A drawn match of three is no duel, and does not move the final.
        stage_id, _ = await self.stage(SE, name="Drawn", best_of={"default": 3, "final": 7})
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            last = [{"slot": 1, "seed": "U4"}, {"slot": 2, "source_match": 0, "source_position": 1}]
            stage.bracket_template = {
                "upper_seeds": 4,
                "lower_seeds": 0,
                "matches": [
                    {"id": 0, "round": 1, "slots": [{"slot": slot, "seed": f"U{slot}"} for slot in (1, 2, 3)]},
                    {"id": 1, "round": 2, "slots": last},
                ],
            }
            (duel,) = await stage_service.planned_series(s, stage, {})
            self.assertEqual((2, 7), (duel["round"], duel["best_of"]))

    async def test_an_active_job_of_the_other_operation_refuses_the_request(self) -> None:
        for first, second in (("stage_regenerate", "stage_generate"), ("stage_generate", "stage_regenerate")):
            with self.subTest(active=first):
                stage_id, _ = await self.stage(SE, name=first)
                queued = await self._regenerate(stage_id, "update", first)
                self.assertTrue(queued["ok"], queued)
                again = await self._regenerate(stage_id, "update", first)
                self.assertEqual(queued["data"]["id"], again["data"]["id"])
                refused = await self._regenerate(stage_id, "update", second)
                self.assertFalse(refused["ok"], refused)
                self.assertEqual("conflict", refused["error"]["code"])
                async with self.Session() as s:
                    await s.execute(sa.delete(models.AuditLog).where(models.AuditLog.entity_id == stage_id))
                    await s.commit()

    async def test_bulk_seeding_fills_the_primary_branch_only(self) -> None:
        for kind, matches in ((SE, 3), (DE, 6)):
            with self.subTest(kind=kind):
                stage_id, _ = await self.stage(kind, name=kind.value)
                async with self.Session() as s:
                    stage = await stage_service.get_stage(s, stage_id)
                    teams = await self._seed(s, stage.items[-1].id, "ABCD")
                    seeded = await stage_service.seed_teams(s, stage_id, teams)
                    self.assertCountEqual(teams, [i.team_id for i in seeded.items[0].inputs])
                    self.assertFalse([i for item in seeded.items[1:] for i in item.inputs])
                    self.assertEqual(matches, len(await stage_service.generate_encounters(s, stage_id)))

    async def test_bulk_seeding_still_deals_groups(self) -> None:
        stage_id, _ = await self.stage(SWISS)
        async with self.Session() as s:
            a = await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name="A", type=GROUP))
            await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name="B", type=GROUP, order=1))
            teams = await self._seed(s, a.id, "ABCD")
            seeded = await stage_service.seed_teams(s, stage_id, teams)
            self.assertEqual([2, 2], [len(item.inputs) for item in seeded.items])

    async def test_a_bracket_without_branches_is_repaired_by_bulk_seeding(self) -> None:
        stage_id, _ = await self.stage(DE)
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            teams = await self._seed(s, stage.items[0].id, "ABCD")
            await s.execute(sa.delete(models.StageItem).where(models.StageItem.stage_id == stage_id))
            await s.commit()
            seeded = await stage_service.seed_teams(s, stage_id, teams)
            self.assertEqual([4, 0], [len(item.inputs) for item in seeded.items])

    async def test_input_creation_waits_for_a_format_change_and_does_not_lose_the_seat(self) -> None:
        stage_id, _ = await self.stage(SWISS)
        async with self.Session() as s:
            await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name="A", type=GROUP))
            b = await stage_service.create_stage_item(
                s, stage_id, schemas.StageItemCreate(name="B", type=GROUP, order=1)
            )
            team = models.Team(tournament_id=self.tournament_id, name="T", balancer_name="T")
            s.add(team)
            await s.commit()
        body = schemas.StageItemInputCreate(slot=1, input_type=enums.StageItemInputType.FINAL, team_id=team.id)

        async def add() -> None:
            async with self.Session() as s:
                await stage_service.create_stage_item_input(s, b.id, body)

        async with self.Session() as owner:
            await stage_service._lock_stage(owner, stage_id)
            adding = asyncio.create_task(add())
            await asyncio.sleep(0.5)
            self.assertFalse(adding.done(), "a new seat must queue behind the stage lock")
            await stage_service.update_stage(owner, stage_id, schemas.StageUpdate(stage_type=SE))
        with self.assertRaises(BaseAPIException) as refused:
            await asyncio.wait_for(adding, 10)
        self.assertEqual(404, refused.exception.status_code)

    async def test_an_external_match_or_an_upload_for_an_empty_game_blocks_regeneration(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as s:
            game = models.EncounterGame(encounter_id=ids[0], position=1)
            s.add(game)
            await s.commit()
            self.assertEqual(3, await stage_service.check_regeneration(s, stage_id))
        upload = self._upload(ids[0])
        upload.hint_encounter_id, upload.hint_encounter_game_id = None, game.id
        for request in (
            models.MatchFetch(
                workspace_id=self.workspace_id,
                discipline="overwatch",
                source_kind="opendota",
                external_id="123",
                hint_tournament_id=self.tournament_id,
                hint_encounter_id=ids[0],
                hint_encounter_game_id=game.id,
            ),
            upload,
        ):
            with self.subTest(request=type(request).__name__):
                async with self.Session() as s:
                    s.add(request)
                    await s.flush()
                    with self.assertRaises(BaseAPIException) as refused:
                        await stage_service.generate_encounters(s, stage_id, regenerate=True, commit=False)
                    self.assertEqual(409, refused.exception.status_code)

    async def test_regenerating_a_published_stage_opens_its_freeplay_games(self) -> None:
        stage_id, _, _ = await self._preview()
        with patch.object(room_reconcile.db, "async_session_maker", self.Session):
            async with self.Session() as s:
                (await stage_service.get_stage(s, stage_id)).is_published = True
                await s.commit()
                await stage_service.generate_encounters(s, stage_id, regenerate=True)
            await asyncio.gather(*room_reconcile._background_tasks)
        async with self.Session() as s:
            opened = await s.scalars(
                sa.select(models.BracketEncounter.round)
                .join(models.EncounterGame, models.EncounterGame.encounter_id == models.BracketEncounter.encounter_id)
                .where(models.BracketEncounter.stage_id == stage_id)
            )
            self.assertEqual([1, 1], list(opened))

    async def test_automatic_freeplay_game_does_not_block_regeneration(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as s:
            (await stage_service.get_stage(s, stage_id)).is_published = True
            await s.commit()
            self.assertTrue(await pick_ban_action_service.reconcile_room(s, ids[0], skip_locked=False))
        game, line = models.EncounterGame, models.EncounterGameTeam
        async with self.Session() as s:
            kinds = {
                kind: models.CatalogEntity(discipline="overwatch", kind=kind, slug=self.tag, name=self.tag)
                for kind in ("map", "mode")
            }
            s.add_all(kinds.values())
            await s.flush()
            for model, values in (
                (game, {"map_id": kinds["map"].id}),
                (game, {"mode_id": kinds["mode"].id}),
                (game, {"state": enums.EncounterGameState.CANCELLED}),
                (game, {"result_version": 1}),
                (line, {"score": 0}),
                (line, {"placement": 1}),
                (line, {"column_values": {"kills": 0}}),
                (line, {"replay_code": "ABC123"}),
            ):
                with self.subTest(values=values):
                    async with s.begin_nested() as attempt:
                        changed = await s.execute(sa.update(model).where(model.encounter_id == ids[0]).values(**values))
                        self.assertGreater(changed.rowcount, 0)
                        with self.assertRaises(BaseAPIException) as refused:
                            await stage_service.check_regeneration(s, stage_id)
                        self.assertEqual(409, refused.exception.status_code)
                        await attempt.rollback()
            await s.rollback()
        async with self.Session() as s:
            self.assertEqual(1, await s.scalar(sa.select(sa.func.count(game.id)).where(game.encounter_id.in_(ids))))
            rebuilt = await stage_service.generate_encounters(s, stage_id, regenerate=True)
            self.assertFalse(set(ids).intersection(e.id for e in rebuilt))

    async def test_regeneration_keeps_ffa_lobby_starts(self) -> None:
        stage_id, _ = await self.stage(enums.StageType.FFA_LEAGUE)
        async with self.Session() as s:
            wanted = {}
            for order, names in enumerate(("AB", "CD", "EF")):
                item = await stage_service.create_stage_item(
                    s, stage_id, schemas.StageItemCreate(name=names, type=GROUP, order=order)
                )
                await self._seed(s, item.id, names)
                wanted[item.id] = datetime(2026, 12, 19, 11 + order, tzinfo=UTC) if order < 2 else None
            old = {lobby.id for lobby in await stage_service.generate_encounters(s, stage_id)}
            position = models.BracketEncounter
            for item_id, start in wanted.items():
                lobby = sa.select(position.encounter_id).where(position.stage_item_id == item_id).scalar_subquery()
                await s.execute(
                    sa.update(models.Encounter).where(models.Encounter.id == lobby).values(scheduled_at=start)
                )
            await s.commit()
            await stage_service.generate_encounters(s, stage_id, regenerate=True)
        async with self.Session() as s:
            rows = (
                await s.execute(
                    sa.select(position.stage_item_id, models.Encounter.scheduled_at, models.Encounter.id)
                    .join(models.Encounter, models.Encounter.id == position.encounter_id)
                    .where(position.stage_id == stage_id)
                )
            ).all()
            self.assertEqual(wanted, {item_id: start for item_id, start, _ in rows})
            self.assertFalse(old.intersection(encounter_id for *_, encounter_id in rows))

    async def test_regeneration_job_rebuilds_matches_from_seeds_and_round_settings(self) -> None:
        stage_id, teams, old = await self._preview()
        start = datetime(2026, 12, 19, 11, tzinfo=UTC)
        async with self.Session() as s:
            await stage_service.update_stage(s, stage_id, schemas.StageUpdate(round_schedule={"rounds": {1: start}}))
            await s.execute(
                sa.update(models.Encounter).where(models.Encounter.id.in_(old)).values(best_of=1, scheduled_at=None)
            )
            await s.commit()
        denied = await self._regenerate(stage_id, "read")
        self.assertEqual("forbidden", denied["error"]["code"])
        queued = await self._regenerate(stage_id, "update")
        self.assertTrue(queued["ok"], queued)
        self.assertEqual("regenerate_stage", queued["data"]["operation"])
        job_id = queued["data"]["id"]
        async with self.Session() as s:
            audit = await s.scalar(
                sa.delete(models.AuditLog)
                .where(models.AuditLog.action == "stage.regenerate", models.AuditLog.entity_id == stage_id)
                .returning(models.AuditLog.before_json)
            )
            await s.commit()
            self.assertEqual({"match_count": len(old)}, audit)
        with patch.object(bracket_worker.db, "async_session_maker", self.Session):
            await bracket_worker.process_bracket_job(job_id)
        async with self.Session() as s:
            finished = await s.get_one(models.TournamentComputationJob, job_id)
            self.assertEqual("succeeded", finished.status)
            rows = (
                await s.execute(
                    sa.select(
                        models.Encounter.id,
                        models.BracketEncounter.round,
                        models.Encounter.best_of,
                        models.Encounter.scheduled_at,
                    )
                    .join(models.BracketEncounter, models.BracketEncounter.encounter_id == models.Encounter.id)
                    .where(models.BracketEncounter.stage_id == stage_id)
                )
            ).all()
            self.assertCountEqual([(1, 5, start), (1, 5, start), (2, 7, None)], [r[1:] for r in rows])
            self.assertFalse(set(old).intersection(r.id for r in rows))
            new_seeds = await s.scalars(
                sa.select(models.EncounterTeam.team_id).where(
                    models.EncounterTeam.encounter_id.in_([r.id for r in rows if r.round == 1])
                )
            )
            self.assertCountEqual(teams, new_seeds.all())

    @staticmethod
    def _veto(encounter_id):
        return models.PickBanSession(
            encounter_id=encounter_id,
            kind=enums.PickBanKind.MAP,
            pool_json={},
            seed_source=enums.VetoSeedSource.ADMIN,
            resolved_sequence_json=[],
            ruleset_json={},
        )

    def _upload(self, encounter_id: int) -> models.IngestJob:
        return models.IngestJob(
            workspace_id=self.workspace_id,
            discipline="overwatch",
            source_kind="upload",
            content_hash="a" * 64,
            raw_ref="logs/match.txt",
            status=models.IngestJobStatus.PENDING,
            hint_encounter_id=encounter_id,
        )

    async def test_deferred_upload_fk_rejects_a_log_racing_regeneration_at_commit(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as owner, self.Session() as uploader:
            await stage_service.tournament_repo.lock_for_computation(owner, self.tournament_id)
            await stage_service._lock_stage(owner, stage_id)
            await stage_service.check_regeneration(owner, stage_id, lock=True)
            await uploader.execute(sa.text("SET LOCAL lock_timeout='200ms'"))
            uploader.add(self._upload(ids[0]))
            await uploader.flush()
            await stage_service.generate_encounters(owner, stage_id, regenerate=True)
            with self.assertRaisesRegex(sa.exc.IntegrityError, "hint_encounter_id"):
                await uploader.commit()

    async def test_activity_or_sync_refuses_preflight_and_locked_rebuild_without_deleting(self) -> None:
        stage_id, _, ids = await self._preview()
        for signal in (
            self._veto(ids[0]),
            models.EncounterGame(encounter_id=ids[1], position=1, state=enums.EncounterGameState.CANCELLED),
            models.EncounterRoomEvent(encounter_id=ids[1], source="admin", action="session_cancelled"),
            models.ChallongeSource(tournament_id=self.tournament_id, stage_id=stage_id, challonge_tournament_id=42),
            models.ChallongeMatchMapping(
                source=models.ChallongeSource(tournament_id=self.tournament_id, challonge_tournament_id=43),
                challonge_match_id=123,
                encounter_id=ids[1],
            ),
            self._upload(ids[2]),
            enums.EncounterStatus.PENDING,
        ):
            async with self.Session() as s:
                if signal == enums.EncounterStatus.PENDING:
                    (await s.get_one(models.Encounter, ids[2])).status = signal
                else:
                    s.add(signal)
                await s.flush()
                for attempt in (
                    lambda: stage_service.check_regeneration(s, stage_id),
                    lambda: stage_service.generate_encounters(s, stage_id, regenerate=True, commit=False),
                    lambda: stage_service.clear_encounters(s, stage_id),
                ):
                    with self.assertRaises(BaseAPIException) as refused:
                        await attempt()
                    self.assertEqual(409, refused.exception.status_code)
                    self.assertIn(
                        refused.exception.detail.code, ("stage_matches_have_activity", "stage_synced_from_challonge")
                    )
                remaining = await s.scalars(sa.select(models.Encounter.id).where(models.Encounter.id.in_(ids)))
                self.assertCountEqual(ids, remaining.all())

    async def test_published_stage_is_rebuilt_and_remains_published(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            stage.is_published = True
            await s.commit()
            rebuilt = await stage_service.generate_encounters(s, stage_id, regenerate=True)
            self.assertFalse(set(ids).intersection(e.id for e in rebuilt))
            self.assertEqual(3, len(rebuilt))
            self.assertTrue(stage.is_published)

    async def test_swiss_regeneration_replaces_the_bye(self) -> None:
        # Fewer rounds than a full circle, otherwise generation switches to round robin.
        stage_id, _ = await self.stage(SWISS, max_rounds=2)
        async with self.Session() as s:
            group = await stage_service.create_stage_item(s, stage_id, schemas.StageItemCreate(name="A", type=GROUP))
            await self._seed(s, group.id, "ABC")
            await stage_service.generate_encounters(s, stage_id)
            byes = sa.select(models.SwissBye.id).where(models.SwissBye.stage_id == stage_id)
            (old,) = (await s.scalars(byes)).all()
            await stage_service.generate_encounters(s, stage_id, regenerate=True)
            (new,) = (await s.scalars(byes)).all()
            self.assertNotEqual(old, new)
            await stage_service.clear_encounters(s, stage_id)
            await s.commit()
            self.assertFalse((await s.scalars(byes)).all())

    async def test_failed_generation_rolls_back_deletion(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as s:
            stage = await stage_service.get_stage(s, stage_id)
            stage.items[0].inputs.clear()
            await s.commit()
        with self.assertRaises(BaseAPIException):
            async with self.Session() as s:
                await stage_service.generate_encounters(s, stage_id, regenerate=True)
        async with self.Session() as s:
            remaining = await s.scalars(
                sa.select(models.BracketEncounter.encounter_id).where(models.BracketEncounter.stage_id == stage_id)
            )
            self.assertCountEqual(ids, remaining.all())

    async def test_regeneration_locks_block_a_concurrent_veto(self) -> None:
        stage_id, _, ids = await self._preview()
        async with self.Session() as owner, self.Session() as captain:
            await stage_service._lock_stage(owner, stage_id)
            await stage_service.check_regeneration(owner, stage_id, lock=True)
            await captain.execute(sa.text("SET LOCAL lock_timeout='200ms'"))
            captain.add(self._veto(ids[0]))
            with self.assertRaisesRegex(sa.exc.DBAPIError, "lock timeout"):
                await captain.flush()
