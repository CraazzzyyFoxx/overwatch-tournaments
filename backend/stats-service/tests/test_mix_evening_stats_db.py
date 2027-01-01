"""A mix evening's totals over a Deadlock match as its source really delivers it: the module's decoder, the ingest
writer, then ``CustomGameRoundRepository.stat_totals``."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.disciplines import DISCIPLINES
from shared.repository import CustomGameRoundRepository
from shared.repository.stats import EventTypeRepository, StatDefRepository
from shared.services.encounter.participants import place_team
from shared.tests.encounter_writer_case import EncounterWriterCase
from src.services.ingest.process import process_ingest_job
from src.services.match_logs.log_records import compute_content_hash

#: Hero and account ids no real one has, so nothing of the shared catalogue is touched.
HEROES = (990001, 990002)
ACCOUNTS = (1990000001, 1990000002)


def _match(kills: tuple[int, int], damage: tuple[int, int]) -> bytes:
    """What deadlock-api answers for a match of two known players."""
    return json.dumps(
        {
            "match_info": {
                "start_time": 1793497893,
                "duration_s": 600,
                "game_mode": 1,
                "winning_team": 0,
                "players": [
                    {
                        "player_slot": index + 1,
                        "account_id": ACCOUNTS[index],
                        "team": index,
                        "hero_id": HEROES[index],
                        "kills": kills[index],
                        "deaths": 0,
                        "assists": 2,
                        "items": [],
                        # Cumulative samples: the last one is the match.
                        "stats": [{"time_stamp_s": 180, "player_damage": 5}, {"player_damage": damage[index]}],
                    }
                    for index in range(2)
                ],
            }
        }
    ).encode()


class DeadlockEveningStatsTests(EncounterWriterCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        spec = DISCIPLINES["deadlock"]
        self.objects: dict[str, bytes] = {}
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Workspace)
                .where(models.Workspace.id == self.ids["ws"])
                .values(disciplines_enabled=["overwatch", "deadlock"])
            )
            await StatDefRepository().project_module(s, spec)
            await EventTypeRepository().project_module(s, spec)
            entity = models.CatalogEntity
            known = set((await s.execute(sa.select(entity.slug).where(entity.discipline == "deadlock"))).scalars())
            added = [
                entity(discipline="deadlock", kind=kind, slug=slug, name=slug, attrs=attrs)
                for kind, slug, attrs in (
                    ("mode", "normal", {}),
                    ("map", "midtown", {}),
                    *(("character", f"evening-{hero}", {"deadlock_id": hero}) for hero in HEROES),
                )
                if slug not in known
            ]
            s.add_all(added)
            s.add_all(
                models.SocialAccount(
                    user_id=self.users[index],
                    provider="steam",
                    username=str(ACCOUNTS[index]),
                    username_normalized=str(ACCOUNTS[index]),
                )
                for index in range(2)
            )
            rule = models.ScoringRule(
                workspace_id=self.ids["ws"], preset="wins", game_formula="win", end_formula=self.end_formula
            )
            s.add(rule)
            await s.flush()
            mix = models.CustomGame(
                workspace_id=self.ids["ws"], discipline="deadlock", name="Evening", scoring_rule_id=rule.id
            )
            s.add(mix)
            await s.commit()
            self.entities = [row.id for row in added]
            self.mix, self.rule = mix.id, rule.id

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            outbox = models.EventOutbox
            await s.execute(sa.delete(outbox).where(outbox.payload_json["workspace_id"].as_integer() == self.ids["ws"]))
            await s.commit()
        await super().asyncTearDown()
        # After the workspace: its matches name them.
        async with self.Session() as s:
            await s.execute(sa.delete(models.CatalogEntity).where(models.CatalogEntity.id.in_(self.entities)))
            await s.commit()

    async def _ingested_round(self, raw: bytes, external_id: str) -> None:
        """A recorded round of the mix whose match the source served."""
        async with self.Session() as s:
            encounter = models.Encounter(
                workspace_id=self.ids["ws"],
                discipline="deadlock",
                custom_game_id=self.mix,
                scoring_rule_id=self.rule,
                name="A vs B",
                slot_count=2,
                best_of=1,
                status=enums.EncounterStatus.OPEN,
                confirmed_at=datetime.now(UTC),
            )
            s.add(encounter)
            await s.flush()
            sides = [
                await place_team(s, encounter, slot=slot, team_id=None, name=name, seed=None, members=())
                for slot, name in ((1, "A"), (2, "B"))
            ]
            for index, side in enumerate(sides):
                s.add(
                    models.EncounterTeamMember(
                        encounter_id=encounter.id,
                        encounter_team_id=side.id,
                        active=True,
                        workspace_member_id=self.ids[f"m{index}"],
                        display_name_snapshot=f"P{index}",
                        rank=0,
                    )
                )
            game = models.EncounterGame(
                encounter_id=encounter.id, position=1, state=enums.EncounterGameState.AWAITING_RESULT
            )
            s.add(game)
            await s.flush()
            s.add_all(
                models.EncounterGameTeam(game_id=game.id, encounter_id=encounter.id, encounter_team_id=side.id)
                for side in sides
            )
            s.add(models.CustomGameRound(encounter_id=encounter.id, lobby_index=0))
            ref = f"logs/mix/{self.mix}/{external_id}"
            self.objects[ref] = raw
            job = models.IngestJob(
                workspace_id=self.ids["ws"],
                discipline="deadlock",
                source_kind="deadlock_api",
                external_id=external_id,
                content_hash=compute_content_hash(raw),
                raw_ref=ref,
                status=models.IngestJobStatus.PENDING,
                hint_encounter_id=encounter.id,
                hint_encounter_game_id=game.id,
            )
            s.add(job)
            await s.commit()
            job_id = job.id

        async def put_object(ref: str, body: bytes, **_: object) -> bool:
            self.objects[ref] = body
            return True

        async def get_object(ref: str) -> bytes | None:
            return self.objects.get(ref)

        async with self.Session() as s:
            status = await process_ingest_job(
                s, job_id, SimpleNamespace(get_object=get_object, put_object=put_object), is_raise=True
            )
        self.assertEqual(models.IngestJobStatus.DONE, status)

    async def test_an_evening_adds_up_what_the_source_files_under_each_hero(self) -> None:
        await self._ingested_round(_match(kills=(7, 0), damage=(41000, 9000)), "evening-1")
        await self._ingested_round(_match(kills=(5, 1), damage=(20000, 1000)), "evening-2")
        codes = DISCIPLINES["deadlock"].evening_stats
        line = models.StatsMatchLine

        async def totals() -> tuple[dict, int]:
            async with self.Session() as s:
                return await CustomGameRoundRepository().stat_totals(
                    s, custom_game_id=self.mix, discipline="deadlock", codes=codes
                )

        expected = (
            {
                self.ids["m0"]: {"kills": 12.0, "deaths": 0.0, "assists": 4.0, "player_damage": 61000.0},
                self.ids["m1"]: {"kills": 1.0, "deaths": 0.0, "assists": 4.0, "player_damage": 10000.0},
            },
            2,
        )
        self.assertEqual(expected, await totals())
        mine = line.workspace_member_id.in_([self.ids["m0"], self.ids["m1"]])
        async with self.Session() as s:
            # The premise: Deadlock's writer leaves no whole-match line of a player.
            self.assertIsNone(await s.scalar(sa.select(line.match_id).where(mine, line.entity_id.is_(None)).limit(1)))

        async def add_line(entity_id: int | None, **observed: float) -> None:
            """One more line of the first player in the first match."""
            stat = models.StatDef
            async with self.Session() as s:
                slots = dict(
                    (await s.execute(sa.select(stat.code, stat.slot).where(stat.discipline == "deadlock"))).all()
                )
                values: list[float | None] = [None] * max(slots[code] for code in observed)
                for code, value in observed.items():
                    values[slots[code] - 1] = value
                first = (
                    await s.execute(
                        sa.select(line.match_id, line.encounter_team_id)
                        .where(line.workspace_member_id == self.ids["m0"])
                        .order_by(line.match_id)
                        .limit(1)
                    )
                ).one()
                s.add(
                    line(
                        match_id=first.match_id,
                        encounter_team_id=first.encounter_team_id,
                        workspace_member_id=self.ids["m0"],
                        entity_id=entity_id,
                        values=values,
                    )
                )
                await s.commit()

        # A second hero in the same match adds up with the first.
        await add_line(self.entities[-1], kills=3, player_damage=500)
        expected[0][self.ids["m0"]] |= {"kills": 15.0, "player_damage": 61500.0}
        self.assertEqual(expected, await totals())

        # A whole-match total speaks for its statistic alone (100 instead of 7 + 3); the others still come from the
        # heroes.
        await add_line(None, kills=100, deaths=4)
        expected[0][self.ids["m0"]] |= {"kills": 105.0, "deaths": 4.0}
        self.assertEqual(expected, await totals())
