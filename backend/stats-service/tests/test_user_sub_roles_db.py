"""What the played sub-role read counts, on real PostgreSQL: windows, hidden scopes, the newest label, roles.

One rolled-back transaction per test. Calculated labels use the shipped weights: ``soldier-76`` alone is hitscan,
``genji`` alone projectile, equal time on both a generalist.
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.repository.roles import CatalogRoleRepository
from shared.services.realtime import Resource, resource_generation
from shared.services.user_cache import invalidate_after_commit
from shared.testing import create_test_async_engine, ensure_test_postgres
from shared.testing.cache import configure_test_cache
from src.core import db
from src.rpc import users as users_rpc
from src.services.user.service import UserService
from tests.conftest import RpcHarness, build_query
from tests.encounter_seed import add_observed_game, seed_encounter, seed_scoring_rule

OW = "overwatch"
users = UserService.of(OW)


class UserSubRolesTest(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        configure_test_cache()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = self._open()
        self.tag = uuid.uuid4().hex[:10]
        self.map_id = await self._entity("map", f"map-{self.tag}", parent_id=await self._entity("mode", self.tag))
        self.heroes = {
            slug: await self._entity("character", slug, attrs={"class": role})
            for slug, role in (("soldier-76", "damage"), ("genji", "damage"), ("reinhardt", "tank"))
        }
        self.workspace = await self._workspace()

    async def asyncTearDown(self) -> None:
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    def _open(self) -> AsyncSession:
        return AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")

    async def _entity(self, kind: str, slug: str, **columns: object) -> int:
        entity = models.CatalogEntity
        found = await self.session.scalar(
            sa.select(entity.id).where(entity.discipline == OW, entity.kind == kind, entity.slug == slug)
        )
        if found is not None:
            return found
        statement = sa.insert(entity).values(discipline=OW, kind=kind, name=slug, slug=slug, image_path="", **columns)
        return (await self.session.execute(statement.returning(entity.id))).scalar_one()

    async def _workspace(self, *, is_hidden: bool = False) -> models.Workspace:
        slug = f"{self.tag}-{uuid.uuid4().hex[:6]}"
        workspace = models.Workspace(slug=slug, name=slug, is_hidden=is_hidden)
        self.session.add(workspace)
        await self.session.flush()
        return workspace

    async def _user(self) -> int:
        user = models.User(name=f"zz{uuid.uuid4().hex}")
        self.session.add(user)
        await self.session.flush()
        return user.id

    async def _member(self, workspace: models.Workspace, user_id: int) -> models.WorkspaceMember:
        member = models.WorkspaceMember
        found = await self.session.scalar(
            sa.select(member).where(member.workspace_id == workspace.id, member.player_id == user_id)
        )
        if found is None:
            found = member(workspace_id=workspace.id, player_id=user_id)
            self.session.add(found)
            await self.session.flush()
        return found

    async def _tournament(
        self,
        user_id: int,
        days_ago: int,
        *,
        play: dict[str, float] | None = None,
        label: tuple[str, str] | None = None,
        workspace: models.Workspace | None = None,
        is_hidden: bool = False,
    ) -> int:
        """A tournament ``user_id`` spent ``play`` in (seconds by hero) and was rostered in as ``label`` (role, code)."""
        workspace = workspace or self.workspace
        member = await self._member(workspace, user_id)
        slug = f"t-{uuid.uuid4().hex}"
        tournament = models.Tournament(
            workspace_id=workspace.id,
            discipline=OW,
            name=slug,
            slug=slug,
            start_date=datetime.now(UTC) - timedelta(days=days_ago),
            is_hidden=is_hidden,
        )
        self.session.add(tournament)
        await self.session.flush()
        if label is not None:
            await self._roster(tournament, member, *label)
        if play is not None:
            await self._play(tournament, member, play)
        return tournament.id

    async def _roster(
        self, tournament: models.Tournament, member: models.WorkspaceMember, role: str, code: str
    ) -> None:
        parent = (await CatalogRoleRepository().rated_rows(self.session, discipline=OW, workspace_id=None))[role]
        sub_role = await self.session.scalar(
            sa.select(models.CatalogRole).where(
                models.CatalogRole.workspace_id == tournament.workspace_id, models.CatalogRole.code == code
            )
        )
        if sub_role is None:
            sub_role = models.CatalogRole(
                dimension_id=parent.dimension_id,
                workspace_id=tournament.workspace_id,
                parent_role_id=parent.id,
                code=code,
                name=code,
            )
            self.session.add(sub_role)
        team = models.Team(tournament_id=tournament.id, name=tournament.name, balancer_name=tournament.name)
        self.session.add(team)
        await self.session.flush()
        player = models.Player(
            tournament_id=tournament.id,
            team_id=team.id,
            workspace_member_id=member.id,
            name=tournament.name,
            rank=2000,
            is_substitution=False,
            is_newcomer=False,
            is_newcomer_role=False,
        )
        self.session.add(player)
        await self.session.flush()
        self.session.add(models.PlayerRole(player_id=player.id, dimension_id=parent.dimension_id, role_id=sub_role.id))
        await self.session.flush()

    async def _play(
        self, tournament: models.Tournament, member: models.WorkspaceMember, play: dict[str, float]
    ) -> None:
        rule_id = await seed_scoring_rule(self.session, tournament.workspace_id)
        encounter = await seed_encounter(
            self.session, tournament, rule_id, [(None, 1), (None, 0)], name=tournament.name
        )
        observations = [
            (member.id, 1, self.heroes[slug], enums.LogStatsName.HeroTimePlayed, seconds)
            for slug, seconds in play.items()
        ]
        await self.session.run_sync(
            lambda sync: add_observed_game(
                sync,
                encounter_id=encounter.id,
                map_entity_id=self.map_id,
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=observations,
            )
        )

    async def _read(self, *user_ids: int) -> dict[int, dict[str, str]]:
        found = await users.get_sub_roles(self.session, user_ids)
        return {user.user_id: user.sub_roles for user in found.users}

    async def test_only_play_of_the_last_year_counts(self) -> None:
        recent, both, old = [await self._user() for _ in range(3)]
        await self._tournament(recent, 10, play={"soldier-76": 7200})
        await self._tournament(recent, 400, play={"genji": 7200})
        await self._tournament(both, 10, play={"soldier-76": 7200})
        await self._tournament(both, 300, play={"genji": 7200})
        await self._tournament(old, 400, play={"genji": 7200})
        self.assertEqual(
            {recent: {"damage": "hitscan"}, both: {"damage": "generalist"}}, await self._read(recent, both, old)
        )

    async def test_hidden_tournaments_and_workspaces_never_show(self) -> None:
        hidden_workspace = await self._workspace(is_hidden=True)
        for scope in ({"is_hidden": True}, {"workspace": hidden_workspace}):
            with self.subTest(scope=scope):
                played, labelled, public = [await self._user() for _ in range(3)]
                await self._tournament(played, 10, play={"genji": 7200}, **scope)
                await self._tournament(labelled, 10, label=("damage", "damage_projectile"), **scope)
                # A public label and public play stand, whatever the newer hidden ones say.
                await self._tournament(public, 20, label=("damage", "damage_hitscan"))
                await self._tournament(public, 10, play={"genji": 7200}, label=("damage", "damage_projectile"), **scope)
                self.assertEqual({public: {"damage": "hitscan"}}, await self._read(played, labelled, public))

    async def test_who_asks_never_changes_the_answer_and_opening_the_games_does(self) -> None:
        for target, name in ((users_rpc, "_SF"), (db, "olap_session_maker")):
            patcher = patch.object(target, name, self._open)
            patcher.start()
            self.addCleanup(patcher.stop)
        rpc = RpcHarness().register(users_rpc)

        async def ask(identity: dict, *user_ids: int) -> dict[int, dict[str, str]]:
            query = build_query({"discipline": OW, "user_id": list(user_ids)})
            response = await rpc.call("rpc.stats.users.sub_roles", {"query": query, **identity})
            self.assertTrue(response["ok"], response)
            return {user["user_id"]: user["sub_roles"] for user in response["data"]["users"]}

        for hidden in ("workspace", "tournament"):
            with self.subTest(hidden=hidden):
                workspace = await self._workspace(is_hidden=hidden == "workspace")
                played, labelled = await self._user(), await self._user()
                await self._tournament(played, 20, play={"soldier-76": 7200})
                await self._tournament(labelled, 20, label=("damage", "damage_hitscan"))
                scope = {"workspace": workspace, "is_hidden": hidden == "tournament"}
                await self._tournament(played, 10, play={"genji": 7200}, **scope)
                await self._tournament(labelled, 10, label=("damage", "damage_projectile"), **scope)
                await self.session.commit()

                superuser = {"user_id": 1, "is_active": True, "is_superuser": True}
                insider = {"user_id": 1, "is_active": True, "workspaces": [{"workspace_id": workspace.id}]}
                # The superuser asks first: the cache hands that answer to everybody after them.
                for identity in ({"identity": superuser}, {"identity": insider}, {}):
                    self.assertEqual(
                        {played: {"damage": "hitscan"}, labelled: {"damage": "hitscan"}},
                        await ask(identity, played, labelled),
                    )

                workspace.is_hidden = False
                await self.session.execute(
                    sa.update(models.Tournament)
                    .where(models.Tournament.workspace_id == workspace.id)
                    .values(is_hidden=False)
                )
                await self.session.commit()
                await invalidate_after_commit(resource_generation(Resource.TOURNAMENT_DETAIL))
                self.assertEqual(
                    {played: {"damage": "generalist"}, labelled: {"damage": "projectile"}},
                    await ask({}, played, labelled),
                )

    async def test_the_newest_label_of_the_last_half_year_wins(self) -> None:
        labelled, expired = await self._user(), await self._user()
        # Ids follow creation: the tournament that starts later is the older row.
        later = await self._tournament(labelled, 10, label=("damage", "damage_flank"))
        earlier = await self._tournament(labelled, 100, label=("damage", "damage_hitscan"))
        self.assertLess(later, earlier)
        await self._tournament(expired, 200, label=("damage", "damage_hitscan"), play={"genji": 7200})
        self.assertEqual(
            {labelled: {"damage": "flank"}, expired: {"damage": "projectile"}}, await self._read(labelled, expired)
        )

    async def test_a_tank_has_no_sub_role(self) -> None:
        tank = await self._user()
        await self._tournament(tank, 10, label=("tank", "tank_main"), play={"reinhardt": 7200})
        self.assertEqual({}, await self._read(tank))
