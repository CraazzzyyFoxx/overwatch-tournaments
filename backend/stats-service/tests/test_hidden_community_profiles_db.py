"""A hidden workspace on player profiles, through the RPC handlers on real PostgreSQL.

One rolled-back transaction. ``player`` and ``mate`` beat ``rival`` 2-1 in one tournament of a public workspace and in one
of a hidden workspace, with the same character and map; everything of the hidden one is named ``secret-…``.
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from datetime import UTC, datetime
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.models.achievements.achievement import AchievementEvaluationResult, AchievementRule
from shared.services.realtime import Resource, resource_generation
from shared.services.user_cache import invalidate_after_commit
from shared.testing import create_test_async_engine, ensure_test_postgres
from shared.testing.facts import put_facts
from src.core import db
from src.rpc import achievement_reads
from src.rpc import statistics as statistics_rpc
from src.rpc import users as users_rpc
from tests.conftest import RpcHarness, build_query
from tests.encounter_seed import add_observed_game, seed_encounter, seed_scoring_rule

OW = "overwatch"
Stat = enums.LogStatsName

# Every read about one player that takes a workspace, with what else it needs.
READS: dict[str, dict[str, Any]] = {
    "users.get_profile": {},
    "users.tournaments": {},
    "users.encounters": {"entities": ["tournament", "teams"]},
    "users.matches_summary": {},
    "users.maps": {"entities": ["characters", "character_stats"]},
    "users.maps_summary": {},
    "users.characters": {},
    "users.teammates": {"sort": "winrate"},
    "users.rivals": {},
    "users.compare": {},
    "users.compare_characters": {"baseline": "target_user"},
    "achievements.user": {"entities": ["tournaments", "matches"], "include_locked": True},
}


class HiddenCommunityProfilesTest(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = self._open()
        for target, name in (
            (users_rpc, "_SF"),
            (achievement_reads, "_SF"),
            (statistics_rpc, "_SF"),
            (db, "olap_session_maker"),
        ):
            patcher = patch.object(target, name, self._open)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.rpc = RpcHarness().register(users_rpc, achievement_reads, statistics_rpc)
        await self._seed()

    async def asyncTearDown(self) -> None:
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    def _open(self) -> AsyncSession:
        return AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")

    async def _add(self, row: Any) -> Any:
        self.session.add(row)
        await self.session.flush()
        return row

    async def _seed(self) -> None:
        self.tag = uuid.uuid4().hex[:10]
        self.secret = f"secret-{self.tag}"
        entities = {}
        for kind in ("character", "map"):
            statement = sa.insert(models.CatalogEntity).values(
                discipline=OW, kind=kind, name=f"{kind} {self.tag}", slug=f"{kind}-{self.tag}", image_path=""
            )
            entities[kind] = (await self.session.execute(statement.returning(models.CatalogEntity.id))).scalar_one()
        self.users = {
            key: (await self._add(models.User(name=f"zz{self.tag}-{key}"))).id for key in ("player", "mate", "rival")
        }
        self.public, _ = await self._community(f"open-{self.tag}", entities, placement=1)
        self.hidden, self.hidden_tournament = await self._community(self.secret, entities, placement=4, is_hidden=True)
        await self.session.commit()

    async def _community(
        self, name: str, entities: dict[str, int], *, placement: int, is_hidden: bool = False
    ) -> tuple[int, int]:
        workspace = await self._add(models.Workspace(slug=name, name=name, is_hidden=is_hidden))
        members = {}
        for key, slot in (("player", 1), ("mate", 1), ("rival", 2)):
            member = await self._add(models.WorkspaceMember(workspace_id=workspace.id, player_id=self.users[key]))
            members[key] = (member.id, slot)
        tournament, teams, encounter = await self._duel(workspace.id, name, list(members.values()))
        player = members["player"][0]
        await self._add(
            models.ParticipantResult(
                tournament_id=tournament.id,
                workspace_member_id=player,
                final_team_id=teams[0].id,
                placement=placement,
                field_size=8,
            )
        )
        await self.session.run_sync(
            lambda sync: add_observed_game(
                sync,
                encounter_id=encounter.id,
                map_entity_id=entities["map"],
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=[
                    (member, slot, entity, Stat.HeroTimePlayed, 600)
                    for member, slot in members.values()
                    for entity in (None, entities["character"])
                ],
            )
        )
        match_id = await self.session.scalar(
            sa.select(models.StatsMatch.id).where(models.StatsMatch.encounter_id == encounter.id)
        )
        seats = (
            await self.session.scalars(
                sa.select(models.EncounterTeam.id)
                .where(models.EncounterTeam.encounter_id == encounter.id)
                .order_by(models.EncounterTeam.slot)
            )
        ).all()
        kill = await self.session.scalar(
            sa.select(models.EventType.id).where(models.EventType.discipline == OW, models.EventType.code == "kill")
        )
        await self._add(
            models.StatsEvent(
                match_id=match_id,
                segment=1,
                t=1,
                type_id=kill,
                actor_member_id=player,
                actor_team_id=seats[0],
                target_member_id=members["rival"][0],
                target_team_id=seats[1],
            )
        )
        for kind in ("earned", "locked"):
            rule = await self._add(
                AchievementRule(
                    workspace_id=workspace.id,
                    slug=f"{name}-{kind}",
                    name=f"{name}-{kind}",
                    description_ru="ru",
                    description_en="en",
                    discipline=OW,
                    category="overall",
                    scope="global",
                    grain="user",
                    condition_tree={},
                    depends_on=[],
                    enabled=True,
                    rule_version=1,
                )
            )
            if kind == "earned":
                await self._add(
                    AchievementEvaluationResult(
                        achievement_rule_id=rule.id,
                        workspace_member_id=player,
                        tournament_id=tournament.id,
                        match_id=match_id,
                        qualified_at=datetime.now(UTC),
                        rule_version=1,
                    )
                )
        return workspace.id, tournament.id

    async def _duel(
        self, workspace_id: int, name: str, members: list[tuple[int, int]], preset: str = "wins"
    ) -> tuple[models.Tournament, list[models.Team], models.Encounter]:
        """A finished tournament of one 2-1 duel; ``members`` are ``(member id, slot)``. Its maps are undecided under
        a ``points`` preset: the score counts points."""
        tournament = await self._add(
            models.Tournament(
                workspace_id=workspace_id,
                discipline=OW,
                name=name,
                slug=name,
                status=enums.TournamentStatus.COMPLETED,
                is_finished=True,
            )
        )
        teams = [
            await self._add(models.Team(tournament_id=tournament.id, name=f"{name} {side}", balancer_name=side))
            for side in ("won", "lost")
        ]
        for member, slot in members:
            await self._add(
                models.Player(
                    name=name, tournament_id=tournament.id, team_id=teams[slot - 1].id, workspace_member_id=member
                )
            )
        rule_id = await seed_scoring_rule(self.session, workspace_id, preset)
        encounter = await seed_encounter(
            self.session, tournament, rule_id, [(teams[0], 2), (teams[1], 1)], name=f"{name} final"
        )
        return tournament, teams, encounter

    async def _playtime(self, scope: object, user: str, identity: dict | None = None) -> dict:
        """The public statistics read of one user's character shares, under the profile's cache key."""
        data: dict[str, Any] = {
            "discipline": OW,
            "query": build_query({"workspace_id": scope, "user_id": self.users[user]}),
        }
        return await self.rpc.call(
            "rpc.stats.statistics.character_playtime", data | ({} if identity is None else {"identity": identity})
        )

    async def _read(self, name: str, scope: object, identity: dict | None = None, **params: Any) -> dict:
        query = {"discipline": OW, "workspace_id": scope, "target_user_id": self.users["rival"]}
        data: dict[str, Any] = {"id": self.users["player"], "query": build_query(query | READS.get(name, {}) | params)}
        if identity is not None:
            data["identity"] = identity
        return await self.rpc.call(f"rpc.stats.{name}", data)

    async def _numbers(self, identity: dict | None = None) -> dict[str, Any]:
        """What the all-communities reads count of the player, one figure per aggregate."""
        found: dict[str, Any] = {}
        for name in READS:
            response = await self._read(name, "all", identity)
            assert response["ok"], (name, response)
            found[name] = response["data"]
        self.all_scope = json.dumps(found)
        profile, compare = found["users.get_profile"], found["users.compare"]
        target = (await self._read("users.compare", "all", identity, baseline="target_user"))["data"]
        every_game = (await self._read("users.get_profile", "all", identity, discipline="all"))["data"]
        metrics = {row["key"]: row["subject_value"] for row in compare["metrics"]}
        assert metrics == {row["key"]: row["subject_value"] for row in target["metrics"]}
        [character] = found["users.characters"]["results"]
        [played_map] = found["users.maps"]["results"]
        return {
            "tournaments": (profile["tournaments_count"], len(profile["tournaments"])),
            "every game": (every_game["maps_total"], [game["tournaments_count"] for game in every_game["games"]]),
            "maps": profile["maps_total"],
            "placement": profile["avg_placement"],
            "roles": sum(role["tournaments"] for role in profile["roles"]),
            "tournament list": len(found["users.tournaments"]["results"]),
            "encounters": found["users.encounters"]["total"],
            "opponents": len(found["users.matches_summary"]["opponents"]),
            "map games": (played_map["count"], found["users.maps_summary"]["overall"]["total_games"]),
            "map characters": [row["games"] for row in played_map["character_stats"]],
            "character": (character["games"], next(s["overall"] for s in character["stats"])),
            "teammates": found["users.teammates"]["total"],
            "rivals": (found["users.rivals"]["maps"], found["users.rivals"]["results"][0]["kills"]),
            "achievements": len([row for row in found["achievements.user"] if self.tag in row["slug"]]),
            "compare": tuple(
                metrics[key] for key in ("tournaments_count", "maps_total", "achievements_count", "avg_placement")
            ),
            "head to head": target["baseline"]["head_to_head"]["wins"],
            "compare characters": found["users.compare_characters"]["left_playtime_seconds"],
        }

    async def test_all_communities_reads_leave_the_hidden_one_out_until_it_opens(self) -> None:
        outside = {
            "tournaments": (1, 1),
            "every game": (3, [1]),
            "maps": 3,
            "placement": 1,
            "roles": 1,
            "tournament list": 1,
            "encounters": 1,
            "opponents": 1,
            "map games": (1, 1),
            "map characters": [1],
            "character": (1, 600),
            "teammates": 0,  # a teammate shares at least two tournaments
            "rivals": (1, 1),
            "achievements": 2,
            "compare": (1, 3, 1, 1),
            "head to head": 1,
            "compare characters": 600,
        }
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        for identity in (None, member, {"user_id": 1, "is_active": True, "is_superuser": True}):
            self.assertEqual(await self._numbers(identity), outside)
            self.assertNotIn(self.secret, self.all_scope)

        # What app-service does when an admin opens the workspace: the cached answers above miss at once.
        await self.session.execute(
            sa.update(models.Workspace).where(models.Workspace.id == self.hidden).values(is_hidden=False)
        )
        await self.session.commit()
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))
        self.assertEqual(
            await self._numbers(),
            {
                "tournaments": (2, 2),
                "every game": (6, [2]),
                "maps": 6,
                "placement": 2.5,
                "roles": 2,
                "tournament list": 2,
                "encounters": 2,
                "opponents": 2,
                "map games": (2, 2),
                "map characters": [2],
                "character": (2, 1200),
                "teammates": 1,
                "rivals": (2, 2),
                "achievements": 4,
                "compare": (2, 6, 2, 2.5),
                "head to head": 2,
                "compare characters": 1200,
            },
        )
        for name in (*READS, "users.draft_card"):
            self.assertTrue((await self._read(name, self.hidden))["ok"], name)

    async def test_the_hidden_community_itself_reads_for_its_members_only(self) -> None:
        reads = (*READS, "users.draft_card")
        outsider = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.public}]}
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        superuser = {"user_id": 1, "is_active": True, "is_superuser": True}
        for name in reads:
            # The member reads first, so an outsider would get a cached answer if the gate came after the cache.
            for identity in (member, superuser):
                self.assertTrue((await self._read(name, self.hidden, identity))["ok"], name)
            for identity in (outsider, None):
                refused = await self._read(name, self.hidden, identity)
                self.assertEqual((refused.get("error") or {}).get("code"), "not_found", name)
                unknown = await self._read(name, 2**40, identity)
                self.assertEqual(refused, unknown, name)

        profile = (await self._read("users.get_profile", self.hidden, member))["data"]
        self.assertEqual((profile["tournaments_count"], profile["maps_total"], profile["characters_count"]), (1, 3, 1))
        self.assertEqual((await self._read("users.rivals", self.hidden, member))["data"]["maps"], 1)
        # One tournament is gated by itself, whatever the scope beside it.
        characters = await self._read("users.characters", "all", member, tournament_id=self.hidden_tournament)
        self.assertEqual([row["games"] for row in characters["data"]["results"]], [1])

    async def test_the_public_playtime_read_and_the_profile_share_one_policy_in_either_order(self) -> None:
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}

        async def profile(user: str) -> int:
            data = {
                "id": self.users[user],
                "query": build_query({"discipline": OW, "workspace_id": self.hidden}),
                "identity": member,
            }
            return (await self.rpc.call("rpc.stats.users.get_profile", data))["data"]["characters_count"]

        # Two players, for two cold caches.
        self.assertEqual(await profile("player"), 1)
        self.assertEqual((await self._playtime(self.hidden, "player")).get("error", {}).get("code"), "not_found")

        self.assertEqual((await self._playtime(self.hidden, "mate")).get("error", {}).get("code"), "not_found")
        self.assertEqual((await self._playtime(self.hidden, "mate", member))["data"]["total"], 1)
        self.assertEqual(await profile("mate"), 1)

    async def test_a_character_keeps_only_what_the_public_may_see(self) -> None:
        async def observe(tournament_id: int, *values: tuple[Stat, float]) -> None:
            line = (
                await self.session.execute(
                    sa.select(models.StatsMatchLine)
                    .join(models.StatsMatch, models.StatsMatch.id == models.StatsMatchLine.match_id)
                    .join(models.Encounter, models.Encounter.id == models.StatsMatch.encounter_id)
                    .join(
                        models.WorkspaceMember, models.WorkspaceMember.id == models.StatsMatchLine.workspace_member_id
                    )
                    .where(
                        models.Encounter.tournament_id == tournament_id,
                        models.WorkspaceMember.player_id == self.users["player"],
                        models.StatsMatchLine.entity_id.is_not(None),
                    )
                )
            ).scalar_one()
            stat_ids = dict(
                (
                    await self.session.execute(
                        sa.select(models.StatDef.code, models.StatDef.id).where(models.StatDef.discipline == OW)
                    )
                ).all()
            )
            facts = [
                {
                    "match_id": line.match_id,
                    "encounter_team_id": line.encounter_team_id,
                    "workspace_member_id": line.workspace_member_id,
                    "entity_id": line.entity_id,
                    "stat_id": stat_ids[stat.value],
                    "value": value,
                }
                for stat, value in values
            ]
            await self.session.run_sync(put_facts, facts)

        public_tournament = await self.session.scalar(
            sa.select(models.Tournament.id).where(models.Tournament.workspace_id == self.public)
        )
        # Eliminations only in the hidden tournament; the healing record is the hidden one's, the damage one is not.
        await observe(public_tournament, (Stat.HealingDealt, 10), (Stat.HeroDamageDealt, 90))
        await observe(
            self.hidden_tournament, (Stat.HealingDealt, 80), (Stat.HeroDamageDealt, 20), (Stat.Eliminations, 7)
        )
        await self.session.execute(sa.text("REFRESH MATERIALIZED VIEW stats.mv_entity_global_stats"))
        await self.session.commit()

        async def records() -> dict[str, str | None]:
            response = await self._read("users.characters", "all")
            assert response["ok"], response
            self.characters = json.dumps(response["data"])
            [character] = response["data"]["results"]
            averages = {row["name"]: row["avg_10_all"] for row in character["stats"]}
            self.assertEqual((averages["healing_dealt"], averages["hero_damage_dealt"]), (45, 55))
            return {
                row["name"]: row["best_all"] and row["best_all"]["tournament_name"]
                for row in character["stats"]
                if row["name"] != Stat.HeroTimePlayed
            }

        self.assertEqual(await records(), {"healing_dealt": None, "hero_damage_dealt": f"open-{self.tag}"})
        self.assertNotIn(self.secret, self.characters)

        await self.session.execute(
            sa.update(models.Workspace).where(models.Workspace.id == self.hidden).values(is_hidden=False)
        )
        await self.session.commit()
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))
        self.assertEqual(
            await records(),
            {"healing_dealt": self.secret, "hero_damage_dealt": f"open-{self.tag}", "eliminations": self.secret},
        )

    async def test_a_character_without_match_lengths_has_no_average(self) -> None:
        await self.session.execute(
            sa.update(models.StatsMatch)
            .where(models.StatsMatch.workspace_id.in_((self.public, self.hidden)))
            .values(duration_s=None)
        )
        await self.session.commit()
        await self.session.execute(sa.text("REFRESH MATERIALIZED VIEW stats.mv_entity_global_stats"))
        await self.session.commit()
        [character] = (await self._read("users.characters", "all"))["data"]["results"]
        self.assertEqual(
            [(row["overall"], row["avg_10"], row["avg_10_all"]) for row in character["stats"]], [(600, None, None)]
        )

    async def test_teammates_whose_decided_maps_are_all_hidden_have_a_zero_winrate(self) -> None:
        members: dict[int, list[tuple[int, int]]] = {}
        for key in ("first", "second"):
            user = await self._add(models.User(name=f"zz{self.tag}-{key}"))
            self.users[key] = user.id
            for workspace in (self.public, self.hidden):
                member = await self._add(models.WorkspaceMember(workspace_id=workspace, player_id=user.id))
                members.setdefault(workspace, []).append((member.id, 1))
        for name in ("one", "two"):
            await self._duel(self.public, f"{name}-{self.tag}", members[self.public], preset="points")
        await self._duel(self.hidden, f"{self.secret}-two", members[self.hidden])
        await self.session.commit()

        data = {
            "id": self.users["first"],
            "query": build_query({"discipline": OW, "workspace_id": "all", "sort": "winrate"}),
        }
        [teammate] = (await self.rpc.call("rpc.stats.users.teammates", data))["data"]["results"]
        self.assertEqual(
            (teammate["user"]["id"], teammate["tournaments"], teammate["winrate"]), (self.users["second"], 2, 0)
        )

    async def test_one_tournament_of_the_hidden_community_is_not_found_by_outsiders(self) -> None:
        for name in ("users.tournament", "users.tournament_encounters", "users.tournament_leaderboard"):
            data = {
                "id": self.users["player"],
                "tournament_id": str(self.hidden_tournament),
                "query": {"stat": ["eliminations"]},
            }
            member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
            self.assertTrue((await self.rpc.call(f"rpc.stats.{name}", data | {"identity": member}))["ok"], name)
            self.assertEqual((await self.rpc.call(f"rpc.stats.{name}", data))["error"]["code"], "not_found", name)
