"""The ranks table against PostgreSQL: ranks the organizer typed are written as they are, and the preview's suggestions."""

from __future__ import annotations

import asyncio
import sys
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.domain.forms import FormField, FormSchema, FormSection
from shared.services.ontology import project_disciplines
from shared.testing import create_test_async_engine
from shared.testing.factories import registration_node
from src.rpc import _helpers as helpers
from src.rpc import registration_admin
from src.services.registration.lifecycle import lifecycle_service
from tests._rpc_fakes import CapturingBroker, make_identity

NOW = datetime.now(UTC)
#: Division 3 is the low one, 1 the open-topped high one; the communities share the numbers, not the ranks.
HOME_TIERS = ((3, 1000, 1999), (2, 2000, 2999), (1, 3000, None))
AWAY_TIERS = ((3, 100, 199), (2, 200, 299), (1, 300, None))


def _role(code: str) -> dict[str, str]:
    return {"dimension": "player_role", "role": code}


def _line(registration_id: int, code: str, rank: int, seen: int | None) -> dict[str, Any]:
    return {
        "registration_id": registration_id,
        "role": _role(code),
        "rank_value": rank,
        "expected_rank_value": seen,
    }


class RanksTableTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self) -> None:
        self.tag = uuid.uuid4().hex[:8]
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        # Every commit lands in a savepoint; the outer rollback leaves the shared test database as it was.
        self.Session = async_sessionmaker(
            self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
        )
        async with self.Session() as s:
            await project_disciplines(s)
            self.home, self.home_grid = await self._community(s, "home", HOME_TIERS)
            self.away, self.away_grid = await self._community(s, "away", AWAY_TIERS)
            self.tournament_id = (await self._tournament(s, self.home, self.home_grid, "now", days_ago=0)).id
            self.node_id = await registration_node(s, self.tournament_id)
            self.ana = await self._register(s, "Ana", tank=1500, damage=None)
            self.bob = await self._register(s, "Bob", support=None)
            await s.commit()
        self.broker = CapturingBroker()
        registration_admin.register(self.broker, SimpleNamespace(exception=lambda *a, **k: None))

    async def asyncTearDown(self) -> None:
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    async def _community(self, s: Any, name: str, tiers: tuple) -> tuple[int, int]:
        slug = f"{name}-{self.tag}"
        workspace = models.Workspace(slug=slug, name=slug, disciplines_enabled=["overwatch"])
        s.add(workspace)
        await s.flush()
        grid = models.DivisionGrid(workspace_id=workspace.id, discipline="overwatch", slug=slug, name=slug)
        s.add(grid)
        await s.flush()
        version = models.DivisionGridVersion(grid_id=grid.id, version=1, label="v1", status="published")
        s.add(version)
        await s.flush()
        s.add_all(
            models.DivisionGridTier(
                version_id=version.id,
                slug=f"d{number}",
                number=number,
                name=f"Division {number}",
                sort_order=number,
                rank_min=low,
                rank_max=high,
                icon_url="/x.png",
            )
            for number, low, high in tiers
        )
        await s.flush()
        return workspace.id, version.id

    async def _tournament(
        self, s: Any, workspace_id: int, version_id: int, name: str, *, days_ago: int, **fields: Any
    ) -> models.Tournament:
        start = NOW - timedelta(days=days_ago)
        tournament = models.Tournament(
            workspace_id=workspace_id,
            name=name,
            slug=f"{name}-{self.tag}-{workspace_id}",
            discipline="overwatch",
            division_grid_version_id=version_id,
            start_date=start,
            end_date=start,
            **{"is_hidden": False, **fields},
        )
        s.add(tournament)
        await s.flush()
        return tournament

    async def _register(self, s: Any, name: str, *, node_id: int | None = None, **ranks: int | None) -> int:
        entry = await lifecycle_service.create_manual_registration(
            s,
            node_id or self.node_id,
            display_name=None,
            admin_notes=None,
            answers={"identity_battlenet": [f"{name}{self.tag}#1111"]},
            roles=[
                {
                    "role": _role(code),
                    "priority": index,
                    "is_primary": index == 0,
                    "rank_value": rank,
                    "is_active": True,
                }
                for index, (code, rank) in enumerate(ranks.items())
            ],
        )
        entry.balancer_status = "not_in_balancer"
        await s.commit()
        return entry.registration_id

    async def _player_id(self, s: Any, registration_id: int) -> int:
        registration = await s.get(models.Registration, registration_id)
        member = await s.get(models.WorkspaceMember, registration.workspace_member_id)
        return member.player_id

    async def _play(self, s: Any, tournament: models.Tournament, player_id: int, code: str, rank: int) -> None:
        member = await s.scalar(
            sa.select(models.WorkspaceMember).where(
                models.WorkspaceMember.workspace_id == tournament.workspace_id,
                models.WorkspaceMember.player_id == player_id,
            )
        )
        if member is None:
            member = models.WorkspaceMember(workspace_id=tournament.workspace_id, player_id=player_id)
            s.add(member)
        team = models.Team(name="T", balancer_name="T", tournament_id=tournament.id, avg_sr=0, total_sr=0)
        s.add(team)
        await s.flush()
        leaf = await s.scalar(
            sa.select(models.CatalogRole)
            .join(models.RoleDimension, models.RoleDimension.id == models.CatalogRole.dimension_id)
            .where(
                models.RoleDimension.discipline == "overwatch",
                models.RoleDimension.code == "player_role",
                models.CatalogRole.code == code,
            )
        )
        s.add(
            models.Player(
                name="p",
                rank=rank,
                tournament_id=tournament.id,
                workspace_member_id=member.id,
                team_id=team.id,
                assignments=[models.PlayerRole(dimension_id=leaf.dimension_id, role_id=leaf.id)],
            )
        )
        await s.flush()

    async def _call(
        self, method: str, payload: dict[str, Any], *actions: str, roles: tuple[str, ...] = ()
    ) -> dict[str, Any]:
        identity = make_identity(
            workspaces=[
                {
                    "workspace_id": self.home,
                    "rbac_roles": list(roles),
                    "rbac_permissions": [
                        {"resource": "registration", "action": action}
                        for action in actions or ("read", "update", "roles")
                    ],
                }
            ]
        )
        with patch.object(helpers.db, "async_session_maker", self.Session):
            return await self.broker.handlers[f"rpc.tournament.reg_rank_autofill_{method}"](
                {
                    "identity": identity,
                    "id": self.tournament_id,
                    "query": {"registration_node_id": [str(self.node_id)]},
                    "payload": payload,
                },
                None,
            )

    async def _ranks(self, registration_id: int) -> dict[str, int | None]:
        async with self.Session() as s:
            rows = await s.scalars(
                sa.select(models.RegistrationRole).where(models.RegistrationRole.registration_id == registration_id)
            )
            return {row.role: row.rank_value for row in rows}

    async def _balancer_status(self, registration_id: int) -> str:
        async with self.Session() as s:
            return await s.scalar(
                sa.select(models.RegistrationEntry.balancer_status).where(
                    models.RegistrationEntry.registration_id == registration_id
                )
            )

    async def _audit_rows(self) -> list[models.AuditLog]:
        async with self.Session() as s:
            return list(
                await s.scalars(
                    sa.select(models.AuditLog).where(
                        models.AuditLog.workspace_id == self.home,
                        models.AuditLog.action == "registration.rank_autofill",
                    )
                )
            )

    async def test_typed_ranks_are_written_and_only_ready_players_join_the_pool(self) -> None:
        envelope = await self._call(
            "apply",
            {
                "add_to_balancer": True,
                "ranks": [
                    _line(self.ana, "tank", 1650, 1500),
                    _line(self.bob, "support", 2050, None),
                ],
            },
        )

        assert envelope["ok"], envelope
        assert (envelope["data"]["role_updates"], envelope["data"]["balancer_additions"]) == (2, 1)
        # Ana's damage has no rank yet: it was not typed, so it is left alone and she stays out of the pool.
        assert await self._ranks(self.ana) == {"tank": 1650, "damage": None}
        assert await self._ranks(self.bob) == {"support": 2050}
        assert await self._balancer_status(self.ana) == "not_in_balancer"
        assert await self._balancer_status(self.bob) == "ready"
        (row,) = await self._audit_rows()
        ana, bob = (f"#{self.ana} Ana{self.tag}#1111", f"#{self.bob} Bob{self.tag}#1111")
        assert row.before_json == {"ranks": {ana: {"tank": 1500}, bob: {"support": None}}}
        assert row.after_json["ranks_written"] == 2
        assert row.after_json["ranks"] == {ana: {"tank": 1650}, bob: {"support": 2050}}

    async def test_one_bad_line_refuses_the_whole_request(self) -> None:
        async with self.Session() as s:
            other = await self._tournament(s, self.home, self.home_grid, "other", days_ago=0)
            other_node = await registration_node(s, other.id)
            foreign = await self._register(s, "Eve", node_id=other_node, tank=1200)
        good = _line(self.bob, "support", 1300, None)
        ana_tank = _line(self.ana, "tank", 1700, 1500)
        for bad, code in (
            ({**ana_tank, "registration_id": foreign}, "registration_entry_not_found"),
            ({**ana_tank, "role": _role("support")}, "illegal_role"),
            ({**ana_tank, "rank_value": 999}, "rank_below_grid"),
            ({**ana_tank, "expected_rank_value": 1400}, "ranks_changed"),
            ({**ana_tank, "expected_rank_value": None}, "ranks_changed"),
            (good, None),
        ):
            with self.subTest(bad=bad):
                envelope = await self._call("apply", {"add_to_balancer": True, "ranks": [good, bad]})
                assert not envelope["ok"]
                if code is not None:
                    assert envelope["error"]["details"]["fields"][0]["code"] == code, envelope["error"]
        assert await self._ranks(self.bob) == {"support": None}
        assert await self._ranks(self.ana) == {"tank": 1500, "damage": None}
        assert await self._ranks(foreign) == {"tank": 1200}
        assert await self._balancer_status(self.bob) == "not_in_balancer"
        assert await self._audit_rows() == []

    async def test_a_stale_batch_is_refused_by_the_names_of_the_changed_players(self) -> None:
        envelope = await self._call(
            "apply", {"ranks": [_line(self.ana, "tank", 1700, 1400), _line(self.bob, "support", 1300, None)]}
        )
        (refusal,) = envelope["error"]["details"]["fields"]
        assert (refusal["code"], refusal["players"], refusal["more"]) == ("ranks_changed", f"Ana{self.tag}#1111", 0)

    async def test_a_player_whose_ranks_are_all_saved_joins_without_a_rank_to_write(self) -> None:
        async with self.Session() as s:
            cat = await self._register(s, "Cat", tank=1200)
        envelope = await self._call(
            "apply", {"add_to_balancer": True, "registration_ids": [cat, self.ana], "ranks": []}
        )
        assert (envelope["data"]["role_updates"], envelope["data"]["balancer_additions"]) == (0, 1)
        assert await self._balancer_status(cat) == "ready"
        assert await self._balancer_status(self.ana) == "not_in_balancer"

    async def test_where_everyone_plays_every_role_one_typed_rank_is_enough_and_one_from_the_chain_is_not(self) -> None:
        async with self.Session() as s:
            schema = FormSchema(
                sections=[
                    FormSection(
                        key="roles", fields=[FormField(key="roles", kind="builtin", params={"flex_mode": "all_roles"})]
                    )
                ]
            )
            form = models.RegistrationForm(tournament_id=self.tournament_id, workspace_id=self.home)
            s.add(form)
            await s.flush()
            form.current_version = models.RegistrationFormVersion(
                form_id=form.id, number=1, schema_json=schema.model_dump(mode="json")
            )
            past = await self._tournament(s, self.home, self.home_grid, "past", days_ago=30, is_finished=True)
            for registration_id in (self.ana, self.bob):
                await self._play(s, past, await self._player_id(s, registration_id), "support", 2100)
            await s.execute(
                sa.update(models.RegistrationRole)
                .where(models.RegistrationRole.registration_id == self.ana)
                .values(rank_value=None)
            )
            await s.commit()

        chain = {"registration_ids": [self.bob], "allow_partial": True, "add_to_balancer": True}
        envelope = await self._call("apply", chain)
        assert (envelope["data"]["role_updates"], envelope["data"]["balancer_additions"]) == (1, 0)
        assert await self._ranks(self.bob) == {"support": 2100}
        assert await self._balancer_status(self.bob) == "not_in_balancer"

        typed = {"add_to_balancer": True, "ranks": [_line(self.ana, "tank", 2100, None)]}
        envelope = await self._call("apply", typed)
        assert (envelope["data"]["role_updates"], envelope["data"]["balancer_additions"]) == (1, 1)
        assert await self._balancer_status(self.ana) == "ready"

    async def test_typed_ranks_need_the_roles_grant(self) -> None:
        line = _line(self.bob, "support", 1300, None)
        envelope = await self._call("apply", {"ranks": [line]}, "read", "update")
        assert envelope["error"]["code"] == "forbidden"
        assert await self._ranks(self.bob) == {"support": None}

    async def _suggested(self, registration_id: int, role: str, *, roles: tuple[str, ...] = ()) -> dict[str, Any]:
        envelope = await self._call("preview", {}, roles=roles)
        assert envelope["ok"], envelope
        (player,) = (p for p in envelope["data"]["players"] if p["registration_id"] == registration_id)
        (row,) = (r for r in player["roles"] if r["role"]["role"] == role)
        return row

    async def test_the_best_native_rank_counts_what_was_held_inside_the_window(self) -> None:
        async with self.Session() as s:
            player_id = await self._player_id(s, self.bob)
            account = await s.scalar(sa.select(models.SocialAccount).where(models.SocialAccount.user_id == player_id))
            s.add(
                models.RankAccountState(
                    discipline="overwatch", social_account_id=account.id, handle=account.username, last_success_at=NOW
                )
            )
            # 3500 was gone before the window opened; 2300, reached before it too, still held then; 1400 is the rank now.
            for days_ago, rank in ((300, 3500), (200, 2300), (100, 1700), (1, 1400)):
                s.add(
                    models.UserRankSnapshot(
                        discipline="overwatch",
                        user_id=player_id,
                        social_account_id=account.id,
                        handle=account.username,
                        platform="pc",
                        role="support",
                        rank_value=rank,
                        is_ranked=True,
                        captured_at=NOW - timedelta(days=days_ago),
                    )
                )
            await s.commit()

        row = await self._suggested(self.bob, "support")
        # On the tournament's grid, like the chain's numbers; the expired 3500 would read as 3000.
        assert (row["native_rank_value"], row["best_rank_value"]) == (1000, 2000)

    async def test_the_previous_tournament_is_this_communitys_before_anyone_elses(self) -> None:
        async with self.Session() as s:
            ana, bob = await self._player_id(s, self.ana), await self._player_id(s, self.bob)
            mine = await self._tournament(s, self.home, self.home_grid, "mine", days_ago=60, is_finished=True)
            later = await self._tournament(s, self.home, self.home_grid, "later", days_ago=-30, is_finished=True)
            public = await self._tournament(s, self.away, self.away_grid, "public", days_ago=20, is_finished=True)
            hidden = await self._tournament(
                s, self.away, self.away_grid, "hidden", days_ago=10, is_finished=True, is_hidden=True
            )
            running = await self._tournament(s, self.away, self.away_grid, "running", days_ago=5)
            await self._play(s, mine, ana, "tank", 1830)
            await self._play(s, later, ana, "tank", 1010)
            await self._play(s, public, ana, "tank", 250)
            await self._play(s, public, bob, "support", 250)
            await self._play(s, hidden, bob, "support", 150)
            await self._play(s, running, bob, "support", 150)
            await s.commit()

        own = await self._suggested(self.ana, "tank")
        assert (own["previous_rank_value"], own["previous_tournament_name"]) == (1830, "mine")
        elsewhere = await self._suggested(self.bob, "support")
        # 250 is division 2 there, and division 2 starts at 2000 here.
        assert (elsewhere["previous_rank_value"], elsewhere["previous_tournament_name"]) == (2000, "public")

    async def test_a_hidden_tournament_of_this_community_is_named_only_to_who_may_see_it(self) -> None:
        async with self.Session() as s:
            ana = await self._player_id(s, self.ana)
            hidden = await self._tournament(s, self.home, self.home_grid, "hidden", days_ago=9, is_hidden=True)
            await self._play(s, hidden, ana, "tank", 2100)
            await self._register(s, "Bob", node_id=await registration_node(s, hidden.id), support=2200)
            await s.commit()

        for registration_id, role, rank in ((self.ana, "tank", 2100), (self.bob, "support", 2200)):
            staff = await self._suggested(registration_id, role)
            assert (staff["previous_rank_value"], staff["previous_tournament_name"]) == (None, None)
            admin = await self._suggested(registration_id, role, roles=("admin",))
            assert (admin["previous_rank_value"], admin["previous_tournament_name"]) == (rank, "hidden")

    async def test_another_communitys_registration_is_never_a_suggestion(self) -> None:
        async with self.Session() as s:
            away = await self._tournament(s, self.away, self.away_grid, "away", days_ago=20, is_finished=True)
            await self._register(s, "Bob", node_id=await registration_node(s, away.id), support=250)

        row = await self._suggested(self.bob, "support")
        assert (row["previous_rank_value"], row["previous_tournament_name"]) == (None, None)
