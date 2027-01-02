"""A hidden workspace, and a hidden tournament of a public one, on player profiles and in the lists, through the RPC
handlers on real PostgreSQL.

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
from shared.repository import CatalogRoleRepository
from shared.services.realtime import Resource, resource_generation
from shared.services.tournament.visibility import community_history_scope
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


# Every list that takes a workspace.
LISTS: dict[str, dict[str, Any]] = {
    "users.overview": {},
    "users.overview_stats": {},
    "users.overview_catalog": {},
    "achievements.list": {"entities": ["count"]},
    "statistics.champion": {"sort": "value", "order": "desc"},
    "statistics.winrate": {"sort": "value", "order": "desc"},
}


# ``_numbers`` while the public tournament alone counts, and with a second one of the same shape beside it.
ONE_TOURNAMENT: dict[str, Any] = {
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
TWO_TOURNAMENTS: dict[str, Any] = {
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
        entities = self.entities = {}
        for kind in ("character", "map"):
            statement = sa.insert(models.CatalogEntity).values(
                discipline=OW, kind=kind, name=f"{kind} {self.tag}", slug=f"{kind}-{self.tag}", image_path=""
            )
            entities[kind] = (await self.session.execute(statement.returning(models.CatalogEntity.id))).scalar_one()
        self.users = {
            key: (await self._add(models.User(name=f"zz{self.tag}-{key}"))).id for key in ("player", "mate", "rival")
        }
        self.public, self.public_tournament = await self._community(f"open-{self.tag}", placement=1)
        self.hidden, self.hidden_tournament = await self._community(self.secret, placement=4, is_hidden=True)
        await self.session.commit()

    async def _community(self, name: str, *, placement: int, is_hidden: bool = False) -> tuple[int, int]:
        workspace = await self._add(models.Workspace(slug=name, name=name, is_hidden=is_hidden))
        members = {}
        for key, slot in (("player", 1), ("mate", 1), ("rival", 2)):
            member = await self._add(models.WorkspaceMember(workspace_id=workspace.id, player_id=self.users[key]))
            members[key] = (member.id, slot)
        tournament_id, match_id = await self._event(workspace.id, name, members, placement=placement)
        for kind in ("earned", "locked"):
            rule_id = await self._rule(workspace.id, f"{name}-{kind}", [])
            if kind == "earned":
                await self._award(rule_id, members["player"][0], tournament_id, match_id)
        return workspace.id, tournament_id

    async def _award(self, rule_id: int, member_id: int, tournament_id: int, match_id: int) -> None:
        await self._add(
            AchievementEvaluationResult(
                achievement_rule_id=rule_id,
                workspace_member_id=member_id,
                tournament_id=tournament_id,
                match_id=match_id,
                qualified_at=datetime.now(UTC),
                rule_version=1,
            )
        )

    async def _observed(self, encounter_id: int, members: dict[str, tuple[int, int]]) -> int:
        """One observed 600 s map of the encounter; the id of its match."""
        await self.session.run_sync(
            lambda sync: add_observed_game(
                sync,
                encounter_id=encounter_id,
                map_entity_id=self.entities["map"],
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=[
                    (member, slot, entity, Stat.HeroTimePlayed, 600)
                    for member, slot in members.values()
                    for entity in (None, self.entities["character"])
                ],
            )
        )
        return await self.session.scalar(
            sa.select(models.StatsMatch.id).where(models.StatsMatch.encounter_id == encounter_id)
        )

    async def _event(
        self,
        workspace_id: int,
        name: str,
        members: dict[str, tuple[int, int]],
        *,
        placement: int,
        is_hidden: bool = False,
    ) -> tuple[int, int]:
        """A tournament of one duel with everything a profile counts; its id and its match's."""
        tournament, teams, encounter = await self._duel(workspace_id, name, list(members.values()), is_hidden=is_hidden)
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
        match_id = await self._observed(encounter.id, members)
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
        return tournament.id, match_id

    async def _duel(
        self,
        workspace_id: int,
        name: str,
        members: list[tuple[int, int]],
        preset: str = "wins",
        *,
        is_hidden: bool = False,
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
                is_hidden=is_hidden,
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

    async def _numbers(self, identity: dict | None = None, scope: object = "all") -> dict[str, Any]:
        """What the reads of the scope count of the player, one figure per aggregate."""
        found: dict[str, Any] = {}
        for name in READS:
            response = await self._read(name, scope, identity)
            assert response["ok"], (name, response)
            found[name] = response["data"]
        self.all_scope = json.dumps(found)
        profile, compare = found["users.get_profile"], found["users.compare"]
        target = (await self._read("users.compare", scope, identity, baseline="target_user"))["data"]
        every_game = (await self._read("users.get_profile", scope, identity, discipline="all"))["data"]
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
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        for identity in (None, member, {"user_id": 1, "is_active": True, "is_superuser": True}):
            self.assertEqual(await self._numbers(identity), ONE_TOURNAMENT)
            self.assertNotIn(self.secret, self.all_scope)

        # What app-service does when an admin opens the workspace: the cached answers above miss at once.
        await self.session.execute(
            sa.update(models.Workspace).where(models.Workspace.id == self.hidden).values(is_hidden=False)
        )
        await self.session.commit()
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))
        self.assertEqual(await self._numbers(), TWO_TOURNAMENTS)
        for name in (*READS, "users.draft_card"):
            self.assertTrue((await self._read(name, self.hidden))["ok"], name)

    async def _seed_out_of_sight(self) -> int:
        """In the public community: a hidden preview of the same shape, a scrim and a mix of the same players. The
        player's first award is earned again in the preview, and a second one only there. Returns the preview's id."""
        members = {
            key: (
                await self.session.scalar(
                    sa.select(models.WorkspaceMember.id).where(
                        models.WorkspaceMember.workspace_id == self.public,
                        models.WorkspaceMember.player_id == self.users[key],
                    )
                ),
                slot,
            )
            for key, slot in (("player", 1), ("mate", 1), ("rival", 2))
        }
        preview, match_id = await self._event(
            self.public, f"{self.secret}-preview", members, placement=4, is_hidden=True
        )
        self.earned = await self.session.scalar(
            sa.select(AchievementRule.id).where(AchievementRule.slug == f"open-{self.tag}-earned")
        )
        self.preview_only = await self._rule(self.public, f"open-{self.tag}-preview", [])
        for rule_id in (self.earned, self.preview_only):
            await self._award(rule_id, members["player"][0], preview, match_id)

        # A scrim: two teams without a roster in a hidden container, the players known from its log alone.
        _, _, scrim = await self._duel(self.public, f"{self.secret}-scrims", [], is_hidden=True)
        await self._observed(scrim.id, members)

        rule_id = await seed_scoring_rule(self.session, self.public)
        mix = await self._add(
            models.CustomGame(workspace_id=self.public, name=f"Mix {self.tag}", scoring_rule_id=rule_id)
        )
        game = await self._add(
            models.Encounter(
                workspace_id=self.public,
                discipline=OW,
                custom_game_id=mix.id,
                scoring_rule_id=rule_id,
                name=f"Mix {self.tag}",
                slot_count=2,
                best_of=1,
                status=enums.EncounterStatus.OPEN,
            )
        )
        for slot in (1, 2):
            await self._add(models.EncounterTeam(encounter_id=game.id, slot=slot, name=f"Side {slot}", score=0))
        await self._observed(game.id, members)
        self.mix_encounter = game.id
        await self.session.commit()
        return preview

    async def test_a_hidden_tournament_stays_out_of_a_players_history_until_it_is_shown(self) -> None:
        preview = await self._seed_out_of_sight()
        in_public = {"user_id": 1, "is_active": True}
        member = in_public | {"workspaces": [{"workspace_id": self.public}]}
        organizer = in_public | {"workspaces": [{"workspace_id": self.public, "rbac_roles": ["admin"]}]}
        # The award earned only in the preview is there, not earned.
        alone = ONE_TOURNAMENT | {"achievements": 3}

        for scope in ("all", self.public):
            # Cached for everybody, so the organizer, who reads first, gets what anybody gets.
            for identity in (organizer, member, None):
                with self.subTest(scope=scope, identity=identity):
                    self.assertEqual(await self._numbers(identity, scope), alone)
                    self.assertNotIn(self.secret, self.all_scope)
            awards = (await self._read("achievements.user", scope))["data"]
            self.assertEqual(
                {row["slug"].rsplit("-", 1)[1]: row["count"] for row in awards if self.tag in row["slug"]},
                {"earned": 1, "locked": 0, "preview": 0},
            )
        card = (await self._read("users.draft_card", self.public))["data"]
        self.assertEqual((card["tournaments"], card["maps"], card["characters"][0]["maps"]), (1, 3, 1))

        # By its id the preview answers whoever may see it.
        for name in ("users.characters", "users.maps", "achievements.user"):
            self.assertTrue((await self._read(name, "all", organizer, tournament_id=preview))["data"], name)
            for identity in (member, None):
                refused = await self._read(name, "all", identity, tournament_id=preview)
                self.assertEqual((refused.get("error") or {}).get("code"), "not_found", name)
        characters = await self._read("users.characters", "all", organizer, tournament_id=preview)
        self.assertEqual([row["games"] for row in characters["data"]["results"]], [1])

        # What tournament-service does when an organizer shows it: the cached answers above miss at once.
        await self.session.execute(
            sa.update(models.Tournament).where(models.Tournament.id == preview).values(is_hidden=False)
        )
        await self.session.commit()
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_STRUCTURE))
        for scope in ("all", self.public):
            self.assertEqual(await self._numbers(scope=scope), TWO_TOURNAMENTS | {"achievements": 3})
            self.assertNotIn(f"{self.secret}-scrims", self.all_scope)

    async def test_the_lists_count_nothing_of_a_hidden_tournament(self) -> None:
        await self._seed_out_of_sight()
        for scope in ("all", self.public):
            rows = await self._list("users.overview", scope, query=self.tag)
            player = next(row for row in rows["results"] if row["id"] == self.users["player"])
            self.assertEqual(
                (
                    player["tournaments_count"],
                    player["achievements_count"],
                    player["maps_won"],
                    player["best_placement"],
                    [character["playtime_seconds"] for character in player["top_characters"]],
                ),
                (1, 1, 2, 1, [600]),
            )
            stats = await self._list("users.overview_stats", scope, query=self.tag)
            self.assertEqual(stats["avg_tournaments_per_player"], 1)

            board = await self.rpc.call(
                "rpc.stats.statistics.character_leaderboard",
                {
                    "discipline": OW,
                    "id": self.entities["character"],
                    "query": build_query({"workspace_id": scope, "stat": "eliminations"}),
                },
            )
            self.assertEqual(
                {row["team"] for row in board["data"]["results"]}, {f"open-{self.tag} won", f"open-{self.tag} lost"}
            )

        for rule_id, earners in ((self.earned, [f"open-{self.tag}"]), (self.preview_only, [])):
            data = {"id": rule_id, "query": build_query({"entities": ["count"]})}
            listed = (await self.rpc.call("rpc.stats.achievements.users", data))["data"]
            self.assertEqual([row["last_tournament"]["name"] for row in listed["results"]], earners)
            self.assertEqual(listed["total"], len(earners))

    async def test_the_scope_of_a_history_keeps_a_mix(self) -> None:
        await self._seed_out_of_sight()
        encounter = models.Encounter
        found = await self.session.execute(
            sa.select(encounter.tournament_id, encounter.id).where(
                encounter.workspace_id == self.public,
                community_history_scope(encounter.workspace_id, encounter.tournament_id, None),
            )
        )
        by_tournament = dict(found.all())
        self.assertEqual(set(by_tournament), {self.public_tournament, None})
        self.assertEqual(by_tournament[None], self.mix_encounter)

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

    async def _rule(self, workspace_id: int, slug: str, earners: list[str]) -> int:
        rule = await self._add(
            AchievementRule(
                workspace_id=workspace_id,
                slug=slug,
                name=slug,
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
        for key in earners:
            member = await self.session.scalar(
                sa.select(models.WorkspaceMember.id).where(
                    models.WorkspaceMember.workspace_id == workspace_id,
                    models.WorkspaceMember.player_id == self.users[key],
                )
            )
            await self._add(
                AchievementEvaluationResult(
                    achievement_rule_id=rule.id,
                    workspace_member_id=member,
                    qualified_at=datetime.now(UTC),
                    rule_version=1,
                )
            )
        return rule.id

    async def _seed_loner(self) -> None:
        """A player of the hidden community alone, who won four tournaments there."""
        self.users["loner"] = (await self._add(models.User(name=f"zz{self.tag}-loner"))).id
        member = await self._add(models.WorkspaceMember(workspace_id=self.hidden, player_id=self.users["loner"]))
        for index in range(4):
            tournament, teams, _ = await self._duel(self.hidden, f"{self.secret}-{index}", [(member.id, 1)])
            await self._add(
                models.ParticipantResult(
                    tournament_id=tournament.id,
                    workspace_member_id=member.id,
                    final_team_id=teams[0].id,
                    placement=1,
                    field_size=2,
                )
            )

    async def _list(self, name: str, scope: object, identity: dict | None = None, **params: Any) -> dict:
        query = {"discipline": OW, "workspace_id": scope} | LISTS[name] | params
        data: dict[str, Any] = {"query": build_query(query)}
        if identity is not None:
            data["identity"] = identity
        response = await self.rpc.call(f"rpc.stats.{name}", data)
        assert response["ok"], (name, response)
        return response["data"]

    async def _open_the_hidden_community(self) -> None:
        await self.session.execute(
            sa.update(models.Workspace).where(models.Workspace.id == self.hidden).values(is_hidden=False)
        )
        await self.session.commit()
        await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))

    async def test_the_hidden_communitys_lists_are_empty_but_for_its_members(self) -> None:
        await self._seed_loner()
        await self.session.commit()
        outsider = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.public}]}
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        superuser = {"user_id": 1, "is_active": True, "is_superuser": True}
        totals = {
            "users.overview": 4,
            "users.overview_stats": 4,
            "users.overview_catalog": 4,
            "achievements.list": 2,
            "statistics.champion": 1,
            "statistics.winrate": 1,
        }
        # The sort whose order is cached: a member reads it first.
        for name, params in (*((name, {}) for name in LISTS), ("users.overview", {"sort": "tournaments_count"})):
            for identity in (member, superuser):
                found = await self._list(name, self.hidden, identity, **params)
                self.assertEqual(found.get("total", found.get("total_players")), totals[name], name)
            for identity in (outsider, None):
                found = await self._list(name, self.hidden, identity, **params)
                self.assertFalse(any(value for key, value in found.items() if key not in ("page", "per_page")), found)
                self.assertEqual(found, await self._list(name, 2**40, identity, **params), name)
                # The public community is its own.
                self.assertTrue(await self._list(name, self.public, identity, **params))
        self.assertEqual((await self._list("users.overview", self.public))["total"], 3)

    async def test_the_lists_of_all_communities_leave_the_hidden_one_out_until_it_opens(self) -> None:
        await self._seed_loner()
        await self.session.commit()
        ids = {user_id: key for key, user_id in self.users.items()}

        async def lists(identity: dict | None = None) -> dict[str, Any]:
            rows = await self._list("users.overview", "all", identity, query=self.tag, sort="name", order="asc")
            by_count = await self._list(
                "users.overview", "all", identity, sort="tournaments_count", order="desc", per_page=100
            )
            stats = await self._list("users.overview_stats", "all", identity, query=self.tag)
            logged = await self._list("users.overview", "all", identity, query=self.tag, has_logs=True)
            catalog = await self._list("users.overview_catalog", "all", identity, query=self.tag)
            rules = await self._list("achievements.list", "all", identity, per_page=-1)
            boards = [
                await self._list(f"statistics.{board}", "all", identity, per_page=-1)
                for board in ("champion", "winrate")
            ]
            self.everything = json.dumps([rows, catalog, rules, *boards])
            player = next(row for row in rows["results"] if row["id"] == self.users["player"])
            return {
                "directory": (rows["total"], [ids[row["id"]] for row in rows["results"]]),
                "by tournaments": {ids[row["id"]] for row in by_count["results"] if row["id"] in ids},
                "player": (
                    player["tournaments_count"],
                    player["achievements_count"],
                    player["maps_won"],
                    player["best_placement"],
                    [character["playtime_seconds"] for character in player["top_characters"]],
                ),
                "stats": (stats["total_players"], stats["with_logs_count"], stats["avg_tournaments_per_player"]),
                "with logs": logged["total"],
                "catalog": catalog["total"],
                "rules": sorted(row["slug"] for row in rules["results"] if self.tag in row["slug"]),
                "boards": [
                    {ids[row["id"]]: row["value"] for row in board["results"] if row["id"] in ids} for board in boards
                ],
            }

        everybody = {
            "directory": (3, ["mate", "player", "rival"]),
            "by tournaments": {"mate", "player", "rival"},
            "player": (1, 1, 2, 1, [600]),
            "stats": (3, 3, 1),
            "with logs": 3,
            "catalog": 3,
            "rules": [f"open-{self.tag}-earned", f"open-{self.tag}-locked"],
            "boards": [{"player": 1}, {}],
        }
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        for identity in (None, member, {"user_id": 1, "is_active": True, "is_superuser": True}):
            self.assertEqual(await lists(identity), everybody)
            self.assertNotIn(self.secret, self.everything)

        await self._open_the_hidden_community()
        self.assertEqual(
            await lists(),
            {
                "directory": (4, ["loner", "mate", "player", "rival"]),
                "by tournaments": {"loner", "mate", "player", "rival"},
                "player": (2, 2, 4, 1, [1200]),
                "stats": (4, 3, 2.5),
                "with logs": 3,
                "catalog": 4,
                "rules": [
                    f"{name}-{kind}" for name in (f"open-{self.tag}", self.secret) for kind in ("earned", "locked")
                ],
                "boards": [{"loner": 4, "player": 1}, {"loner": 0.67}],
            },
        )

    async def _seed_facts_of(self, key: str, workspace_id: int, *, is_hidden: bool = False) -> None:
        """A member of the public community whose one ranked tank entry and one logged game are in a tournament of
        ``workspace_id``."""
        self.users[key] = (await self._add(models.User(name=f"zz{self.tag}-via{key}"))).id
        await self._add(models.WorkspaceMember(workspace_id=self.public, player_id=self.users[key]))
        member = await self._add(models.WorkspaceMember(workspace_id=workspace_id, player_id=self.users[key]))
        tournament, _, encounter = await self._duel(
            workspace_id, f"{self.tag}-{key}", [(member.id, 1)], is_hidden=is_hidden
        )
        seat = await self.session.scalar(sa.select(models.Player).where(models.Player.tournament_id == tournament.id))
        seat.rank = 3000
        tank = (await CatalogRoleRepository().rated_rows(self.session, discipline=OW, workspace_id=None))["tank"]
        await self._add(models.PlayerRole(player_id=seat.id, dimension_id=tank.dimension_id, role_id=tank.id))
        map_id = await self.session.scalar(
            sa.select(models.CatalogEntity.id).where(models.CatalogEntity.slug == f"map-{self.tag}")
        )
        await self.session.run_sync(
            lambda sync: add_observed_game(
                sync,
                encounter_id=encounter.id,
                map_entity_id=map_id,
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=[(member.id, 1, None, Stat.HeroTimePlayed, 600)],
            )
        )

    async def test_facts_of_the_hidden_community_qualify_nobody_for_another_list(self) -> None:
        other = await self._add(models.Workspace(slug=f"other-{self.tag}", name=f"other-{self.tag}"))
        await self._seed_facts_of("open", other.id)
        await self._seed_facts_of("hidden", self.hidden)
        await self._seed_facts_of("preview", other.id, is_hidden=True)
        await self.session.commit()
        ids = {user_id: key for key, user_id in self.users.items()}
        via = {"query": f"zz{self.tag}-via"}
        ranked = await self._list("users.overview", other.id, **via)
        division = next(row["roles"] for row in ranked["results"] if row["roles"])[0]["division"]
        filters = {
            "has_logs": {"has_logs": True},
            "role": {"role": json.dumps({"dimension": "player_role", "role": "tank"})},
            "divisions": {"divisions": [division]},
        }

        async def found(scope: object, identity: dict | None = None, **params: Any) -> list[Any]:
            rows = await self._list("users.overview", scope, identity, **via, **params)
            ordered = await self._list("users.overview", scope, identity, **via, **params, sort="tournaments_count")
            catalog = await self._list("users.overview_catalog", scope, identity, **via, **params)
            stats = await self._list("users.overview_stats", scope, identity, **via, **params)
            cards = [card for letter in catalog["letters"] for card in letter["users"]]
            names = [
                sorted(ids[row["id"]] for row in listed) for listed in (rows["results"], ordered["results"], cards)
            ]
            self.assertEqual(names, [names[0]] * 3)
            self.assertEqual({rows["total"], catalog["total"], stats["total_players"]}, {len(names[0])})
            return [names[0], stats["with_logs_count"], stats["division_counts"]]

        one = [{"division": division, "count": 1}]
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}
        for scope in (self.public, "all"):
            with self.subTest(scope=scope, filter=None):
                self.assertEqual(await found(scope), [["hidden", "open", "preview"], 1, one])
            # A visible community's facts still count in another's list.
            for name, params in filters.items():
                with self.subTest(scope=scope, filter=name):
                    self.assertEqual(await found(scope, **params), [["open"], 1, one])
        # The hidden community's own list, for its member, reads its own facts.
        for name, params in filters.items():
            with self.subTest(scope="hidden", filter=name):
                self.assertEqual(await found(self.hidden, member, **params), [["hidden"], 1, one])

    async def test_a_name_only_the_hidden_community_has_does_not_hold_back_the_similar_ones(self) -> None:
        for name, workspace_id in (("nightfall", self.hidden), ("nightfell", self.public)):
            user = await self._add(models.User(name=f"{name}{self.tag[:4]}"))
            await self._add(models.WorkspaceMember(workspace_id=workspace_id, player_id=user.id))
        await self.session.commit()

        async def search() -> list[str]:
            rows = await self._list("users.overview", "all", query=f"nightfall{self.tag[:4]}")
            return [row["name"] for row in rows["results"]]

        self.assertEqual(await search(), [f"nightfell{self.tag[:4]}"])
        await self._open_the_hidden_community()
        self.assertEqual(await search(), [f"nightfall{self.tag[:4]}"])

    async def test_an_achievement_of_the_hidden_community_is_its_members_alone(self) -> None:
        # The hidden copy is the older one, and the catalogue shows a rule's oldest copy.
        slug = f"shared-{self.tag}"
        hidden = await self._rule(self.hidden, slug, ["rival"])
        public = await self._rule(self.public, slug, ["player", "mate"])
        await self.session.commit()
        member = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": self.hidden}]}

        async def one(rule_id: int, identity: dict | None, **query: Any) -> tuple[Any, list[int]]:
            data = {"id": rule_id, "query": build_query({"entities": ["count"], **query}), "identity": identity}
            rule = await self.rpc.call("rpc.stats.achievements.get", data)
            earners = (await self.rpc.call("rpc.stats.achievements.users", data))["data"]
            self.assertEqual(earners["total"], len(earners["results"]))
            count = rule["data"]["count"] if rule["ok"] else rule["error"]["code"]
            return count, sorted(row["user"]["id"] for row in earners["results"])

        player, mate, rival = (self.users[key] for key in ("player", "mate", "rival"))
        for scope in ({}, {"workspace_id": "all"}, {"workspace_id": self.hidden}, {"workspace_id": self.public}):
            self.assertEqual(await one(hidden, None, **scope), ("not_found", []))
            self.assertEqual(await one(hidden, {"user_id": 2, "is_active": True}, **scope), ("not_found", []))
        self.assertEqual(await one(hidden, None), await one(2**40, None))
        self.assertEqual(await one(hidden, member), (1, [rival]))
        self.assertEqual(await one(hidden, member, workspace_id="all"), (3, [player, mate, rival]))
        for identity in (None, member):
            self.assertEqual(await one(public, identity), (2, [player, mate]))
            self.assertEqual(await one(public, identity, workspace_id="all"), (2, [player, mate]))

        listed = await self._list("achievements.list", "all", per_page=-1)
        self.assertEqual([(row["id"], row["count"]) for row in listed["results"] if row["slug"] == slug], [(public, 2)])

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
