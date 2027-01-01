"""Integration tests for the draft service layer against a real Postgres.

Requires a reachable database via POSTGRES_* env vars (use a disposable DB such
as anak_dev — NEVER production). Skips cleanly if the DB is unreachable.
"""

from __future__ import annotations

import asyncio
import os
import sys
import traceback
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest import IsolatedAsyncioTestCase

# psycopg async cannot run on Windows' default ProactorEventLoop.
if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


import sqlalchemy as sa  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker  # noqa: E402

from shared import models  # noqa: E402
from shared.core.enums import (  # noqa: E402
    DraftPickStatus,
    DraftPlayerStatus,
    DraftStatus,
)
from shared.core.errors import ApiHTTPException  # noqa: E402
from shared.domain.roster_shape import RosterShape  # noqa: E402
from shared.domain.team_format import FormatDimension, FormatRule, TeamFormat  # noqa: E402
from shared.models.catalog import CatalogRole  # noqa: E402
from shared.models.draft import DraftPick  # noqa: E402
from shared.models.identity.user import User  # noqa: E402
from shared.models.platform.realtime import WorkspaceEvent  # noqa: E402
from shared.models.registration.registration import (  # noqa: E402
    Registration,
    RegistrationEntry,
    RegistrationIdentity,
    RegistrationRole,
)
from shared.models.tenancy.workspace import Workspace, WorkspaceMember  # noqa: E402
from shared.models.tournament import Tournament  # noqa: E402
from shared.models.tournament.flow import FlowNode  # noqa: E402
from shared.repository import CatalogRoleRepository  # noqa: E402
from shared.schemas.role import RoleRef  # noqa: E402
from shared.services.team_format import save_tournament_format  # noqa: E402
from shared.testing import create_test_async_engine  # noqa: E402
from shared.testing.factories import add_entry  # noqa: E402
from src import schemas  # noqa: E402
from src.domain.draft.entities import PoolSeat  # noqa: E402
from src.rpc import draft as draft_rpc  # noqa: E402
from src.services.draft import board as draft_board  # noqa: E402
from src.services.draft import clock as draft_clock  # noqa: E402
from src.services.draft import export as draft_export  # noqa: E402
from src.services.draft import journal, lifecycle, loaders, queue, selection  # noqa: E402
from src.services.draft import realtime as draft_realtime  # noqa: E402
from src.services.draft.feasibility import feasibility_service  # noqa: E402
from src.services.draft.rosters import draft_rosters  # noqa: E402
from tests.factories import add_input, formation_node, new_member, wire_input  # noqa: E402


class _CapturingBroker:
    """Hands back the registered handler so a gate can be exercised for real."""

    def __init__(self) -> None:
        self.handlers: dict = {}

    def subscriber(self, subject: str):
        def decorator(function):
            self.handlers[subject] = function
            return function

        return decorator


class _LoudLogger:
    """The envelope swallows unexpected errors as ``internal``; a test must see them."""

    def warning(self, *args, **kwargs) -> None:
        return None

    def exception(self, *args, **kwargs) -> None:
        traceback.print_exc()


def _identity(user_id: int, workspace_id: int, team_actions: list[str]) -> dict:
    """A gateway identity payload holding exactly these workspace grants."""
    return {
        "user_id": user_id,
        "is_active": True,
        "workspaces": [
            {
                "workspace_id": workspace_id,
                "rbac_roles": [],
                "rbac_permissions": [{"resource": "team", "action": action} for action in team_actions],
            }
        ],
    }


# The 3-slot roster these tests draft for. It replaces the old
# `rounds=2, team_size=3` pair: `role_targets_for_team_size(3)` resolved to
# 1 tank / 2 damage / 0 support, which is exactly this shape, and `draft_rounds`
# derives the same 2 rounds the calls used to pass explicitly.
_SHAPE = RosterShape(entries=tuple({"tank": 1, "damage": 2}.items()))


_UNIQUE = 0


def _uniq() -> int:
    global _UNIQUE
    _UNIQUE += 1
    return _UNIQUE


class DraftIntegrationTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        self._suffix = f"draft-it-{os.getpid()}-{_uniq()}"
        # A handler opened through ``c.envelope`` takes its session from the
        # module-global factory, whose pooled connections are bound to whichever
        # event loop touched them first -- and every test method here runs in its
        # own loop. Point it at this test's NullPool factory instead, or the
        # second handler test in a process fails on a cross-loop future rather
        # than on what it is asserting.
        self._rpc_session_factory = draft_rpc._SF
        draft_rpc._SF = self.Session
        self.addCleanup(setattr, draft_rpc, "_SF", self._rpc_session_factory)
        async with self.Session() as s:
            ws = Workspace(slug=f"ws-{self._suffix}", name=f"WS {self._suffix}")
            s.add(ws)
            await s.flush()
            # ``slug`` is NOT NULL and globally unique (migration tslug0001): the
            # public tournament route carries no workspace segment, so the
            # per-test suffix has to go into the slug too, not just the name.
            tourn = Tournament(
                workspace_id=ws.id,
                name=f"T {self._suffix}",
                slug=f"t-{self._suffix}",
                status=DraftStatus.SETUP.value,
            )
            # Tournament.status is TournamentStatus; "live" is a plain, non-finished value.
            tourn.status = "live"
            s.add(tourn)
            await s.flush()
            await save_tournament_format(
                s,
                tourn,
                TeamFormat(
                    discipline="overwatch",
                    name="Three seats",
                    starter_min=3,
                    starter_max=3,
                    dimensions=(FormatDimension("player_role", "enforced"),),
                    rules=(FormatRule("player_role", "tank", 1, 1), FormatRule("player_role", "damage", 2, 2)),
                ),
            )
            users = []
            for i in range(3):
                u = User(name=f"cap-{self._suffix}-{i}")
                s.add(u)
                users.append(u)
            auth_users = []
            for i in range(3):
                au = models.AuthUser(
                    username=f"auth-cap-{self._suffix}-{i}",
                    email=f"auth-cap-{self._suffix}-{i}@example.test",
                )
                s.add(au)
                auth_users.append(au)
            await s.flush()
            # A draft seat is now a reference to a balancer registration, and a
            # registration's identity is its workspace_member. Captain identity
            # (both the domain player id and the auth user id the on-clock guard
            # accepts) therefore has to exist BEFORE any registration is written.
            for user, auth_user in zip(users, auth_users, strict=True):
                user.auth_user_id = auth_user.id
            members = [WorkspaceMember(workspace_id=ws.id, player_id=u.id) for u in users]
            for member in members:
                s.add(member)
            await s.flush()
            self.workspace_id = ws.id
            self.tournament_id = tourn.id
            self.formation_node_id = await formation_node(s, tourn.id, mode="draft")
            self.registration_node_id = await wire_input(s, self.formation_node_id)
            self.pool_user_ids: list[int] = []
            self.captain_user_ids = [u.id for u in users]
            self.captain_auth_user_ids = [u.id for u in auth_users]
            self.captain_member_ids = [m.id for m in members]
            self.export_user_ids = []
            await s.commit()

    async def asyncTearDown(self) -> None:
        if not hasattr(self, "Session"):
            await self.engine.dispose()
            return
        async with self.Session() as s:
            from shared.models.draft import DraftSession

            ids = (
                await s.scalars(sa.select(DraftSession.id).where(DraftSession.tournament_id == self.tournament_id))
            ).all()
            # Rows created by export() + realtime publisher.
            await s.execute(
                sa.delete(WorkspaceEvent).where(
                    sa.or_(
                        WorkspaceEvent.tournament_id == self.tournament_id,
                        WorkspaceEvent.topic.in_([f"draft:{sid}:board" for sid in ids]),
                    )
                )
            )
            for sid in ids:
                await s.execute(sa.delete(DraftSession).where(DraftSession.id == sid))
            await s.execute(sa.delete(models.Player).where(models.Player.tournament_id == self.tournament_id))
            await s.execute(sa.delete(models.Team).where(models.Team.tournament_id == self.tournament_id))
            await s.execute(sa.delete(Tournament).where(Tournament.id == self.tournament_id))
            # players.user.auth_user_id is a plain column on User (no separate
            # link-table row to clean up); deleting the User rows below is enough.
            await s.execute(
                sa.delete(User).where(User.id.in_(self.captain_user_ids + self.export_user_ids + self.pool_user_ids))
            )
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(self.captain_auth_user_ids)))
            await s.execute(sa.delete(Workspace).where(Workspace.id == self.workspace_id))
            await s.commit()
        await self.engine.dispose()

    async def _registration(
        self,
        s,
        *,
        tag: str,
        ranks: dict[str, int | None],
        primary: str | None = None,
        workspace_member_id: int | None = None,
    ) -> int:
        """One approved, in-pool ``registration.registration`` with its role rows.

        ``ranks`` is ``{slot_code: rank}`` in priority order; a ``None`` rank
        leaves the role DECLARED but unranked, which is what makes it unplayable
        and the registration unseatable.
        """
        if workspace_member_id is None:
            workspace_member_id, user_id = await new_member(s, self.workspace_id, tag)
            self.pool_user_ids.append(user_id)
        await add_input(s, self.registration_node_id, workspace_member_id)
        reg = Registration(
            tournament_id=self.tournament_id,
            display_name=tag,
            workspace_member_id=workspace_member_id,
        )
        s.add(reg)
        await s.flush()
        await add_entry(s, self.registration_node_id, reg.id, status="approved", balancer_status="ready")
        s.add(
            RegistrationIdentity(
                registration_id=reg.id,
                provider="battlenet",
                position=0,
                handle=tag,
                handle_normalized=tag.lower(),
            )
        )
        lead = primary or next(iter(ranks))
        catalog_roles = await CatalogRoleRepository().rated_rows(s, discipline="overwatch", workspace_id=None)
        for priority, (role, rank) in enumerate(ranks.items()):
            s.add(
                RegistrationRole(
                    registration_id=reg.id,
                    catalog_role=catalog_roles[role],
                    dimension_id=catalog_roles[role].dimension_id,
                    is_primary=role == lead,
                    priority=priority,
                    rank_value=rank,
                    is_active=True,
                )
            )
        await s.flush()
        return reg.id

    async def _captain_seats(self, s) -> list[PoolSeat]:
        """Three TANK captains, each bound to a workspace member (= an identity)."""
        seats = []
        for i, member_id in enumerate(self.captain_member_ids):
            registration_id = await self._registration(
                s,
                tag=f"Cap{self._suffix}-{i}#1",
                ranks={"tank": 3400 + i * 10},
                workspace_member_id=member_id,
            )
            seats.append(PoolSeat(registration_id=registration_id, draft_position=i + 1, team_name=f"Cap{i}"))
        return seats

    async def _player_seats(self, s) -> list[PoolSeat]:
        # Captains are TANK in this fixture. A 3-slot roster therefore needs two
        # DPS picks per team; keep enough DPS players for the start preflight.
        roles = ["damage"] * 6 + ["tank", "support", "support"]
        seats = []
        for i, role in enumerate(roles):
            registration_id = await self._registration(s, tag=f"P{self._suffix}-{i}#1", ranks={role: 3000 + i * 50})
            seats.append(PoolSeat(registration_id=registration_id))
        return seats

    async def _seats(self, s) -> list[PoolSeat]:
        return [*await self._captain_seats(s), *await self._player_seats(s)]

    async def _new_session(self, s):
        draft = await lifecycle.lifecycle_service.create_session(
            s,
            tournament_id=self.tournament_id,
            formation_node_id=self.formation_node_id,
            workspace_id=self.workspace_id,
            shape=_SHAPE,
        )
        await lifecycle.lifecycle_service.seed(s, draft, seats=await self._seats(s))
        await s.commit()
        return draft

    async def test_a_hidden_tournaments_draft_is_read_by_whoever_sees_it_and_its_staff(self) -> None:
        """Everybody else gets the 404 of a missing tournament or draft, a captain of the draft included."""
        async with self.Session() as s:
            draft = await self._new_session(s)
            preview_id = self.captain_auth_user_ids[1]
            s.add(models.TournamentPreviewAccess(tournament_id=self.tournament_id, auth_user_id=preview_id))
            await s.commit()
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        node = {"query": {"formation_node_id": [str(self.formation_node_id)]}}
        reads = {
            "rpc.balancer.draft.tournament_board": ({"id": self.tournament_id, **node}, {"id": 2_000_000_000, **node}),
            "rpc.balancer.draft.session_get": ({"id": draft.id}, {"id": 2_000_000_000}),
            "rpc.balancer.draft.session_board": ({"id": draft.id}, {"id": 2_000_000_000}),
        }
        captain = _identity(self.captain_auth_user_ids[0], self.workspace_id, [])
        insiders = {
            "admin": {**captain, "is_superuser": True},
            "staff": _identity(self.captain_auth_user_ids[2], self.workspace_id, ["read"]),
            "preview": _identity(preview_id, self.workspace_id, []),
        }

        async def ask(subject: str, data: dict, identity: dict | None) -> dict:
            return await broker.handlers[subject]({**data, "identity": identity}, None)

        for subject, (data, _) in reads.items():
            self.assertTrue((await ask(subject, data, None))["ok"], f"{subject} is public while the tournament is")
        async with self.Session() as s:
            (await s.get_one(Tournament, self.tournament_id)).is_hidden = True
            await s.commit()
        for subject, (data, missing) in reads.items():
            for who, identity in {"anonymous": None, "captain": captain}.items():
                with self.subTest(subject=subject, viewer=who):
                    refused = await ask(subject, data, identity)
                    self.assertEqual("not_found", refused["error"]["code"], refused)
                    self.assertEqual((await ask(subject, missing, identity))["error"], refused["error"])
            for who, identity in insiders.items():
                with self.subTest(subject=subject, viewer=who):
                    self.assertTrue((reply := await ask(subject, data, identity))["ok"], reply)

        # Hidden only because its community is: any member sees it, as they see the tournament.
        async with self.Session() as s:
            (await s.get_one(Tournament, self.tournament_id)).is_hidden = False
            (await s.get_one(Workspace, self.workspace_id)).is_hidden = True
            await s.commit()
        for subject, (data, _) in reads.items():
            with self.subTest(subject=subject, hidden="community"):
                self.assertEqual("not_found", (await ask(subject, data, None))["error"]["code"])
                self.assertTrue((reply := await ask(subject, data, captain))["ok"], reply)

    async def _provision_export_identities(self, session) -> None:
        rows = (
            await session.execute(
                sa.select(Registration.workspace_member_id, RegistrationIdentity.handle)
                .join(
                    RegistrationIdentity,
                    RegistrationIdentity.registration_id == Registration.id,
                )
                .where(Registration.tournament_id == self.tournament_id)
            )
        ).all()
        for member_id, tag in rows:
            if member_id is not None:
                member = await session.get(WorkspaceMember, member_id)
                user = await session.get(User, member.player_id)
                user.name = tag
            else:
                user = User(name=tag)
                session.add(user)
                await session.flush()
                self.export_user_ids.append(user.id)
        await session.commit()

    async def test_seed_creates_snake_picks_and_ready(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            self.assertEqual(draft.status, DraftStatus.READY.value)
            picks = (await s.scalars(sa.select(DraftPick).where(DraftPick.session_id == draft.id))).all()
            # 3 teams x 2 rounds = 6 picks
            self.assertEqual(len(picks), 6)
            self.assertEqual(sorted(p.overall_no for p in picks), [1, 2, 3, 4, 5, 6])
            # round 2 is reversed (snake): pick 4 -> team of seat 2 (draft_position 3)
            by_no = {p.overall_no: p for p in picks}
            teams = (
                await s.scalars(sa.select(lifecycle.DraftTeam).where(lifecycle.DraftTeam.session_id == draft.id))
            ).all()
            pos_by_team = {t.id: t.draft_position for t in teams}
            self.assertEqual(pos_by_team[by_no[1].draft_team_id], 1)
            self.assertEqual(pos_by_team[by_no[4].draft_team_id], 3)

    async def test_start_arms_first_pick(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            self.assertEqual(draft.status, DraftStatus.LIVE.value)
            self.assertIsNotNone(draft.current_pick_id)
            current = await s.get(DraftPick, draft.current_pick_id)
            self.assertEqual(current.status, DraftPickStatus.ON_CLOCK.value)
            self.assertEqual(current.overall_no, 1)
            self.assertIsNotNone(current.clock_expires_at)

    async def _set_node(self, s, **values) -> None:
        await s.execute(sa.update(FlowNode).values(**values).where(FlowNode.id == self.formation_node_id))
        await s.commit()

    async def test_start_gated_on_a_forming_formation_node(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await self._set_node(s, status="draft")

            with self.assertRaises(ApiHTTPException) as ctx:
                await lifecycle.lifecycle_service.start(s, draft)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail[0]["code"], "formation_not_forming")
            self.assertEqual(draft.status, DraftStatus.READY.value)

            await self._set_node(s, status="forming")
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            self.assertEqual(draft.status, DraftStatus.LIVE.value)

    async def test_start_phase_gate_is_bypassed_for_superusers(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await self._set_node(s, status="draft")

            await lifecycle.lifecycle_service.start(s, draft, force=True)
            await s.commit()
            self.assertEqual(draft.status, DraftStatus.LIVE.value)

    async def test_session_create_needs_a_draft_formation_node(self) -> None:
        async def _create(s):
            return await lifecycle.lifecycle_service.create_for_tournament(
                s,
                schemas.DraftSessionCreateRequest(formation_node_id=self.formation_node_id),
                tournament_id=self.tournament_id,
                workspace_id=self.workspace_id,
                actor_user_id=self.captain_auth_user_ids[0],
            )

        async with self.Session() as s:
            await self._set_node(s, config={"mode": "balancer"})
            with self.assertRaises(ApiHTTPException) as ctx:
                await _create(s)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail[0]["code"], "tournament_not_draft_formation")

            await self._set_node(s, config={"mode": "draft"})
            draft = await _create(s)
            await s.commit()
            self.assertEqual(draft.status, DraftStatus.SETUP.value)

    async def test_a_session_older_than_the_formation_rule_cannot_seed_or_start(self) -> None:
        async with self.Session() as s:
            # Seeded while the tournament ran a draft; it forms its teams by the
            # balancer now -- as a session created before the create guard can.
            draft = await self._new_session(s)
            await self._set_node(s, config={"mode": "balancer"})

            with self.assertRaises(ApiHTTPException) as ctx:
                await lifecycle.lifecycle_service.seed(s, draft, seats=[])
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail[0]["code"], "tournament_not_draft_formation")
            for force in (False, True):
                with self.assertRaises(ApiHTTPException) as ctx:
                    await lifecycle.lifecycle_service.start(s, draft, force=force)
                self.assertEqual(ctx.exception.status_code, 409)
                self.assertEqual(ctx.exception.detail[0]["code"], "tournament_not_draft_formation")
            self.assertEqual(draft.status, DraftStatus.READY.value)

    async def test_session_settings_lock_once_the_draft_starts(self) -> None:
        patch = schemas.DraftSessionPatchRequest(pick_time_seconds=90)
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.patch_session(s, draft.id, patch, actor_user_id=1)
            await s.commit()
            self.assertEqual(draft.pick_time_seconds, 90)

            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            with self.assertRaises(ApiHTTPException) as ctx:
                await lifecycle.lifecycle_service.patch_session(
                    s, draft.id, schemas.DraftSessionPatchRequest(pick_time_seconds=30), actor_user_id=1
                )
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail[0]["code"], "draft_settings_locked")
            self.assertEqual(draft.pick_time_seconds, 90)

    async def test_select_advances_board(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(
                lifecycle.DraftTeam,
                current.draft_team_id,
                options=loaders.team_options(),
                populate_existing=True,
            )
            available = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer).where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                )
            ).all()
            chosen = min(available, key=lambda player: player.id)  # First seeded seat is damage.
            res = await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role=None,
                actor_user_id=team.captain_user_id,
                actor_auth_user_id=None,
                actor_player_ids=[team.captain_user_id],
                is_admin=False,
            )
            await s.commit()
            self.assertEqual(res.pick.status, DraftPickStatus.COMPLETED.value)
            self.assertIsNotNone(res.next_pick)
            self.assertEqual(res.next_pick.overall_no, 2)
            await s.refresh(chosen)
            self.assertEqual(chosen.status, DraftPlayerStatus.PICKED.value)
            self.assertEqual(chosen.drafted_by_team_id, current.draft_team_id)

    async def test_select_off_role_records_role_and_its_rank(self) -> None:
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            # A registration that leads TANK@3000 and can also play DPS@2500.
            flex_registration_id = await self._registration(
                s,
                tag=f"Flex{self._suffix}#1",
                ranks={"tank": 3000, "damage": 2500},
                primary="tank",
            )
            await lifecycle.lifecycle_service.seed(
                s,
                draft,
                seats=[*await self._seats(s), PoolSeat(registration_id=flex_registration_id)],
            )
            await s.commit()
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(
                lifecycle.DraftTeam,
                current.draft_team_id,
                options=loaders.team_options(),
                populate_existing=True,
            )
            chosen = await s.scalar(
                sa.select(lifecycle.DraftPlayer).where(
                    lifecycle.DraftPlayer.session_id == draft.id,
                    lifecycle.DraftPlayer.registration_id == flex_registration_id,
                )
            )
            res = await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role="damage",
                actor_user_id=team.captain_user_id,
                actor_auth_user_id=None,
                actor_player_ids=[team.captain_user_id],
                is_admin=False,
            )
            await s.commit()
            # The pick records the drafted off-role and its rank (not primary TANK@3000).
            self.assertEqual(res.pick.target_role, "damage")
            self.assertEqual(res.pick.target_rank_value, 2500)

    async def test_select_allows_captain_auth_user_without_team_import(self) -> None:
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            # Captain identity comes from the registration's member: the auth
            # user id resolves through ``workspace_member.player.auth_user_id``,
            # so no imported team row is involved anywhere on this path.
            await lifecycle.lifecycle_service.seed(s, draft, seats=await self._seats(s))
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()

            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(
                lifecycle.DraftTeam,
                current.draft_team_id,
                options=loaders.team_options(),
                populate_existing=True,
            )
            chosen = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer)
                    .where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                    .order_by(lifecycle.DraftPlayer.id.asc())
                )
            ).first()

            res = await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role=None,
                actor_user_id=None,
                actor_auth_user_id=team.captain_auth_user_id,
                actor_player_ids=[],
                is_admin=False,
            )
            await s.commit()

            self.assertEqual(res.pick.status, DraftPickStatus.COMPLETED.value)
            self.assertIsNone(res.pick.picked_by_user_id)

    async def test_select_allows_linked_public_player_id(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(
                lifecycle.DraftTeam,
                current.draft_team_id,
                options=loaders.team_options(),
                populate_existing=True,
            )
            chosen = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer)
                    .where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                    .order_by(lifecycle.DraftPlayer.id.asc())
                )
            ).first()

            res = await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role=None,
                actor_user_id=None,
                actor_auth_user_id=self.captain_auth_user_ids[0],
                actor_player_ids=[team.captain_user_id],
                is_admin=False,
            )
            await s.commit()

            self.assertEqual(res.pick.status, DraftPickStatus.COMPLETED.value)

    async def test_select_rejects_wrong_captain(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            chosen = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer)
                    .where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                    .order_by(lifecycle.DraftPlayer.id.asc())
                )
            ).first()

            with self.assertRaises(ApiHTTPException) as ctx:
                await selection.selection_service.select(
                    s,
                    draft,
                    current,
                    player_id=chosen.id,
                    expected_version=current.version,
                    target_role=None,
                    actor_user_id=None,
                    actor_auth_user_id=self.captain_auth_user_ids[-1],
                    actor_player_ids=[self.captain_user_ids[-1]],
                    is_admin=False,
                )

            self.assertEqual(ctx.exception.status_code, 403)

    async def test_select_allows_admin_bypass(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            chosen = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer)
                    .where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                    .order_by(lifecycle.DraftPlayer.id.asc())
                )
            ).first()

            res = await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role=None,
                actor_user_id=None,
                actor_auth_user_id=None,
                actor_player_ids=[],
                is_admin=True,
            )
            await s.commit()

            self.assertEqual(res.pick.status, DraftPickStatus.COMPLETED.value)

    async def _first_available(self, s, draft) -> lifecycle.DraftPlayer:
        return (
            await s.scalars(
                sa.select(lifecycle.DraftPlayer)
                .where(
                    lifecycle.DraftPlayer.session_id == draft.id,
                    lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                )
                .order_by(lifecycle.DraftPlayer.id.asc())
            )
        ).first()

    async def test_a_stale_version_on_a_pick_still_on_the_clock_says_the_board_changed(self) -> None:
        """Not "already resolved": the pick is still on the clock, only the token moved."""
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            chosen = await self._first_available(s, draft)

            with self.assertRaises(ApiHTTPException) as ctx:
                await selection.selection_service.select(
                    s,
                    draft,
                    current,
                    player_id=chosen.id,
                    expected_version=current.version - 1,
                    target_role=None,
                    actor_user_id=None,
                    actor_auth_user_id=None,
                    actor_player_ids=[],
                    is_admin=True,
                )

            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail[0]["code"], "draft_pick_stale_version")

    async def test_a_version_bumped_mid_request_is_reported_as_a_changed_board(self) -> None:
        """The race path: the row was read at v, overtime moved it to v+1 before the UPDATE ran."""
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            chosen = await self._first_available(s, draft)
            async with self.Session() as clock:
                await clock.execute(
                    sa.update(DraftPick).where(DraftPick.id == current.id).values(version=DraftPick.version + 1)
                )
                await clock.commit()

            with self.assertRaises(ApiHTTPException) as ctx:
                await selection.selection_service.select(
                    s,
                    draft,
                    current,
                    player_id=chosen.id,
                    expected_version=current.version,
                    target_role=None,
                    actor_user_id=None,
                    actor_auth_user_id=None,
                    actor_player_ids=[],
                    is_admin=True,
                )

            self.assertEqual(ctx.exception.detail[0]["code"], "draft_pick_stale_version")

    async def test_finalize_race_only_one_winner(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            v = current.version
            won_first = await selection.selection_service.picks_repo.finalize_if_on_clock(
                s,
                current.id,
                status=DraftPickStatus.COMPLETED,
                player_id=None,
                picked_by_member_id=None,
                is_autopick=False,
                is_admin_override=False,
                expected_version=v,
            )
            # Second writer with the same expected_version must lose.
            won_second = await selection.selection_service.picks_repo.finalize_if_on_clock(
                s,
                current.id,
                status=DraftPickStatus.AUTOPICKED,
                player_id=None,
                picked_by_member_id=None,
                is_autopick=True,
                is_admin_override=False,
                expected_version=v,
            )
            await s.commit()
            self.assertTrue(won_first)
            self.assertFalse(won_second)

    async def test_autopick_picks_available_and_advances(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            res = await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
            await s.commit()
            self.assertIn(res.pick.status, {DraftPickStatus.AUTOPICKED.value})
            self.assertIsNotNone(res.pick.picked_player_id)
            self.assertTrue(res.pick.is_autopick)
            self.assertIsNotNone(res.next_pick)

    async def test_one_active_draft_per_formation_node(self) -> None:
        async with self.Session() as s:
            await self._new_session(s)
        async with self.Session() as s2:
            with self.assertRaises(ApiHTTPException):
                await lifecycle.lifecycle_service.create_session(
                    s2,
                    tournament_id=self.tournament_id,
                    formation_node_id=self.formation_node_id,
                    workspace_id=self.workspace_id,
                    shape=_SHAPE,
                )
                await s2.commit()

    async def test_delete_session_erases_teams_players_and_picks(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            draft_id = draft.id

            await lifecycle.lifecycle_service.delete_session(s, draft)
            await s.commit()

            from shared.models.draft import DraftPlayer, DraftSession, DraftTeam

            for model in (DraftSession, DraftTeam, DraftPlayer, DraftPick):
                column = DraftSession.id if model is DraftSession else model.session_id
                remaining = (await s.scalars(sa.select(model.id).where(column == draft_id))).all()
                self.assertEqual(list(remaining), [], f"{model.__name__} rows survived the delete")

        # The active-session index is free again, so a fresh draft can be set up.
        async with self.Session() as s2:
            replacement = await lifecycle.lifecycle_service.create_session(
                s2,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            await s2.commit()
            self.assertNotEqual(replacement.id, draft_id)

    async def test_delete_session_erases_a_cancelled_draft(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.cancel(s, draft)
            await s.commit()
            draft_id = draft.id

            await lifecycle.lifecycle_service.delete_session(s, draft)
            await s.commit()

            from shared.models.draft import DraftSession

            self.assertIsNone(await s.get(DraftSession, draft_id))

    async def test_full_run_autopick_to_completion_then_export(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()

            # Autopick every pick until the draft completes.
            guard = 0
            while True:
                await s.refresh(draft)
                if draft.status != DraftStatus.LIVE.value:
                    break
                guard += 1
                self.assertLess(guard, 50, "draft did not converge")
                current = await s.get(DraftPick, draft.current_pick_id)
                await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
                await s.commit()

            self.assertEqual(draft.status, DraftStatus.COMPLETED.value)
            await self._provision_export_identities(s)

            _, removed, imported, advisories = await draft_export.export_service.export(s, draft)
            self.assertEqual(advisories, [])
            await s.commit()
            self.assertEqual(removed, 0)
            self.assertEqual(imported, 3)
            self.assertEqual(draft.export_status, "success")
            self.assertIsNotNone(draft.exported_at)

            teams = (
                await s.scalars(sa.select(models.Team).where(models.Team.tournament_id == self.tournament_id))
            ).all()
            self.assertEqual(len(teams), 3)
            dteams = (
                await s.scalars(sa.select(lifecycle.DraftTeam).where(lifecycle.DraftTeam.session_id == draft.id))
            ).all()
            self.assertTrue(all(t.exported_team_id is not None for t in dteams))

    async def test_export_rejects_incomplete_draft(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            with self.assertRaises(ApiHTTPException):
                await draft_export.export_service.export(s, draft)

    async def test_export_refuses_players_without_a_handle_before_writing(self) -> None:
        """A handle-less captain used to be skipped while a team named after them was created captainless."""
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            while draft.status == DraftStatus.LIVE.value:
                current = await s.get(DraftPick, draft.current_pick_id)
                await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
                await s.commit()
                await s.refresh(draft)
            await self._provision_export_identities(s)
            captain = f"Cap{self._suffix}-0#1"
            await s.execute(sa.delete(RegistrationIdentity).where(RegistrationIdentity.handle == captain))
            await s.commit()

            with self.assertRaises(ApiHTTPException) as caught:
                await draft_export.export_service.export(s, draft)

            self.assertEqual(caught.exception.status_code, 422)
            [detail] = caught.exception.detail
            self.assertEqual(detail["code"], "missing_handle")
            self.assertIn(captain, detail["msg"])
            await s.rollback()
            teams = await s.scalars(sa.select(models.Team).where(models.Team.tournament_id == self.tournament_id))
            self.assertEqual(teams.all(), [])

    async def test_clock_fires_autopick_when_expired(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            current = await s.get(DraftPick, draft.current_pick_id)
            current.clock_expires_at = datetime.now(UTC) - timedelta(seconds=1)  # force overdue
            await s.commit()
            pick_id = current.id
            session_id = draft.id

        fired = await draft_clock.draft_clock_service.fire_autopick_if_expired(self.Session, session_id)
        self.assertTrue(fired)
        async with self.Session() as s:
            pick = await s.get(DraftPick, pick_id)
            self.assertEqual(pick.status, DraftPickStatus.AUTOPICKED.value)
            self.assertTrue(pick.is_autopick)

    async def test_clock_noop_when_not_expired(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()  # clock_expires_at ~45s in the future
            session_id = draft.id
        fired = await draft_clock.draft_clock_service.fire_autopick_if_expired(self.Session, session_id)
        self.assertFalse(fired)

    async def test_board_snapshot_carries_event_cursor(self) -> None:
        # Reconnect/replay correctness: /board reports last_event_id so the
        # client can subscribe with after_event_id and converge.
        async with self.Session() as s:
            draft = await self._new_session(s)
            await draft_realtime.publish_draft_event(
                s,
                draft_session=draft,
                event_type="draft.session_updated",
                payload={"session_id": draft.id, "status": draft.status},
            )
            await s.commit()
            topic = f"draft:{draft.id}:board"
            max_id = await s.scalar(sa.select(sa.func.max(WorkspaceEvent.id)).where(WorkspaceEvent.topic == topic))
            board = await draft_board.board_service.build_board(s, draft)
            self.assertIsNotNone(board.last_event_id)
            self.assertEqual(board.last_event_id, max_id)
            # all pool players present (rosters renderable), not just available
            self.assertGreater(len(board.players), 0)

    async def test_export_is_idempotent(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()
            guard = 0
            while True:
                await s.refresh(draft)
                if draft.status != DraftStatus.LIVE.value:
                    break
                guard += 1
                self.assertLess(guard, 50)
                current = await s.get(DraftPick, draft.current_pick_id)
                await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
                await s.commit()
            await self._provision_export_identities(s)

            _, removed1, imported1, _ = await draft_export.export_service.export(s, draft)
            await s.commit()
            self.assertEqual((removed1, imported1), (0, 3))

            # Re-export: prior teams are removed first, then re-created.
            _, removed2, imported2, _ = await draft_export.export_service.export(s, draft)
            await s.commit()
            self.assertEqual(removed2, 3)
            self.assertEqual(imported2, 3)
            teams = (
                await s.scalars(sa.select(models.Team).where(models.Team.tournament_id == self.tournament_id))
            ).all()
            self.assertEqual(len(teams), 3)

    async def _build_balancer_pool(self, s, n: int) -> list[int]:
        """Create n approved, in-pool Registration rows (with roles). Returns ids."""
        roles = ["tank", "damage", "support"]
        return [
            await self._registration(s, tag=f"Pool{self._suffix}-{i}#1", ranks={roles[i % 3]: 3000 + i * 25})
            for i in range(n)
        ]

    async def test_seed_from_pool_uses_existing_balancer_pool(self) -> None:
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            pool_ids = await self._build_balancer_pool(s, 9)
            captain_ids = pool_ids[:3]
            await lifecycle.lifecycle_service.seed_from_pool(s, draft, captain_registration_ids=captain_ids)
            await s.commit()

            self.assertEqual(draft.status, DraftStatus.READY.value)
            teams = (
                await s.scalars(sa.select(lifecycle.DraftTeam).where(lifecycle.DraftTeam.session_id == draft.id))
            ).all()
            self.assertEqual(len(teams), 3)  # one team per captain
            players = (
                await s.scalars(sa.select(lifecycle.DraftPlayer).where(lifecycle.DraftPlayer.session_id == draft.id))
            ).all()
            self.assertEqual(len(players), 9)  # 3 captains + 6 pool, all derived from balancer
            captains = [p for p in players if p.is_captain]
            self.assertEqual(len(captains), 3)
            # Roles and ranks are NOT copied onto the seat any more; they are
            # resolved from the registration on every read, which is what makes a
            # rank typed in the balancer after seeding show up without a re-seed.
            rosters = await draft_rosters.load(s, draft, list(players))
            self.assertEqual(len(rosters), 9)
            leads = {rosters[p.id].primary.role for p in players}
            self.assertEqual(leads, {"tank", "damage", "support"})
            available = [p for p in players if p.status == DraftPlayerStatus.AVAILABLE.value]
            self.assertEqual(len(available), 6)
            # ranks read back from the pool
            self.assertTrue(all(rosters[p.id].best_rank >= 3000 for p in players))

    async def test_load_drops_an_available_seat_pulled_from_the_pool_but_keeps_a_picked_one(self) -> None:
        # A registration excluded (or banned, or soft-deleted) mid-draft used to
        # keep its roster -- and therefore stayed pickable -- because every seat
        # resolved with ``include_deleted`` and no pool filter. An AVAILABLE seat
        # must now resolve through the pool predicate; a PICKED seat must not,
        # or a frozen pick would vanish off the board.
        async with self.Session() as s:
            draft = await self._new_session(s)
            players = (
                await s.scalars(sa.select(lifecycle.DraftPlayer).where(lifecycle.DraftPlayer.session_id == draft.id))
            ).all()
            captain = next(p for p in players if p.status == DraftPlayerStatus.PICKED.value)
            available = next(p for p in players if p.status == DraftPlayerStatus.AVAILABLE.value)
            await s.execute(
                sa.update(RegistrationEntry)
                .where(RegistrationEntry.registration_id == available.registration_id)
                .values(balancer_status="excluded")
            )
            await s.execute(
                sa.update(Registration)
                .where(Registration.id == captain.registration_id)
                .values(deleted_at=datetime.now(UTC))
            )
            await s.commit()

            rosters = await draft_rosters.load(s, draft, list(players))

            self.assertNotIn(available.id, rosters)
            self.assertIn(captain.id, rosters)
            self.assertEqual(len(rosters), len(players) - 1)

    async def test_seed_from_pool_weakest_first_orders_seats_by_rank(self) -> None:
        from shared.core.enums import DraftCaptainOrder

        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            pool_ids = await self._build_balancer_pool(s, 9)
            # ranks = 3000 + i*25, so captains[0..2] have ranks 3000 < 3025 < 3050
            captain_ids = pool_ids[:3]
            await lifecycle.lifecycle_service.seed_from_pool(
                s, draft, captain_registration_ids=captain_ids, captain_order=DraftCaptainOrder.WEAKEST_FIRST
            )
            await s.commit()

            teams = (
                await s.scalars(sa.select(lifecycle.DraftTeam).where(lifecycle.DraftTeam.session_id == draft.id))
            ).all()
            captains = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer).where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.is_captain.is_(True),
                    )
                )
            ).all()
            cap_by_team = {c.drafted_by_team_id: c for c in captains}
            rosters = await draft_rosters.load(s, draft, list(captains))
            ordered = sorted(teams, key=lambda team: team.draft_position)
            ranks_in_seat_order = [rosters[cap_by_team[team.id].id].best_rank for team in ordered]
            # position 1 picks first = weakest captain
            self.assertEqual(ranks_in_seat_order, [3000, 3025, 3050])

    async def test_seed_refuses_a_registration_the_balancer_ranks_on_no_role(self) -> None:
        # The old seeder labelled such a player ``damage`` with a NULL rank and
        # let them into the pool, where autopick scored them 0 and took them
        # last. There is no honest default, so seeding must refuse and name who
        # needs a rank -- before writing any team, player or pick row.
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            draft_id = draft.id
            seats = await self._seats(s)
            unranked_id = await self._registration(
                s, tag=f"NoRank{self._suffix}#1", ranks={"damage": None, "support": None}
            )
            await s.commit()

            with self.assertRaises(ApiHTTPException) as ctx:
                await lifecycle.lifecycle_service.seed(s, draft, seats=[*seats, PoolSeat(registration_id=unranked_id)])

            self.assertEqual(ctx.exception.status_code, 422)
            self.assertEqual(ctx.exception.detail[0]["code"], "draft_pool_unranked")
            self.assertIn(f"NoRank{self._suffix}#1", ctx.exception.detail[0]["msg"])
            await s.rollback()
            # ``rollback`` expires every instance, so the status is re-read from
            # the database rather than off the in-memory row -- which is the
            # stronger assertion anyway: the refused seed left SETUP committed.
            status = await s.scalar(
                sa.select(lifecycle.DraftSession.status).where(lifecycle.DraftSession.id == draft_id)
            )
            self.assertEqual(status, DraftStatus.SETUP.value)
            for model in (lifecycle.DraftTeam, lifecycle.DraftPlayer, DraftPick):
                rows = (await s.scalars(sa.select(model.id).where(model.session_id == draft_id))).all()
                self.assertEqual(list(rows), [], f"{model.__name__} rows were written on the refused seed")

    async def test_can_create_new_draft_after_cancel(self) -> None:
        async with self.Session() as s:
            first = await self._new_session(s)
            await lifecycle.lifecycle_service.cancel(s, first)
            await s.commit()
            self.assertEqual(first.status, DraftStatus.CANCELLED.value)
        # A cancelled draft must not block creating a fresh one.
        async with self.Session() as s:
            second = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            await s.commit()
            self.assertEqual(second.status, DraftStatus.SETUP.value)
            self.assertNotEqual(second.id, first.id)

    async def test_seed_from_pool_rejects_captain_not_in_pool(self) -> None:
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            await self._build_balancer_pool(s, 4)
            with self.assertRaises(ApiHTTPException):
                await lifecycle.lifecycle_service.seed_from_pool(s, draft, captain_registration_ids=[999999])

    async def test_realtime_publisher_persists_event(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await draft_realtime.publish_draft_event(
                s,
                draft_session=draft,
                event_type="draft.session_updated",
                payload={"session_id": draft.id, "status": draft.status},
            )
            await s.commit()
            topic = f"draft:{draft.id}:board"
            row = await s.scalar(
                sa.select(WorkspaceEvent).where(
                    WorkspaceEvent.topic == topic,
                    WorkspaceEvent.event_type == "draft.session_updated",
                )
            )
            self.assertIsNotNone(row)
            self.assertEqual(row.payload["session_id"], draft.id)

    async def test_rollback_reverts_pick_and_players(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            await lifecycle.lifecycle_service.start(s, draft)
            await s.commit()

            # Execute first pick
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(
                lifecycle.DraftTeam,
                current.draft_team_id,
                options=loaders.team_options(),
                populate_existing=True,
            )
            available = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer).where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                    )
                )
            ).all()
            chosen = min(available, key=lambda player: player.id)  # First seeded seat is damage.

            await selection.selection_service.select(
                s,
                draft,
                current,
                player_id=chosen.id,
                expected_version=current.version,
                target_role=None,
                actor_user_id=team.captain_user_id,
                actor_player_ids=[team.captain_user_id],
                is_admin=True,
            )
            await s.commit()

            # Now draft status is LIVE, pick 1 is completed, pick 2 is on_clock
            await s.refresh(draft)
            self.assertEqual(draft.status, DraftStatus.LIVE.value)
            await s.refresh(chosen)
            self.assertEqual(chosen.status, DraftPlayerStatus.PICKED.value)

            # A pick that ran into overtime before it resolved (the timeout
            # autopick path) must come back on its main clock.
            await s.refresh(current)
            current.overtime_started_at = datetime.now(UTC)
            await s.commit()

            # Rollback
            await lifecycle.lifecycle_service.rollback(s, draft)
            await s.commit()

            # Draft status should be PAUSED, current pick back to pick 1 (on_clock), player status available
            await s.refresh(draft)
            self.assertEqual(draft.status, DraftStatus.PAUSED.value)
            self.assertEqual(draft.current_pick_id, current.id)

            await s.refresh(current)
            self.assertEqual(current.status, DraftPickStatus.ON_CLOCK.value)
            self.assertIsNone(current.picked_player_id)
            self.assertIsNone(current.overtime_started_at)
            self.assertIsNone(current.target_rank_value)

            await s.refresh(chosen)
            self.assertEqual(chosen.status, DraftPlayerStatus.AVAILABLE.value)
            self.assertIsNone(chosen.drafted_by_team_id)

    async def _autopick(self, s, draft) -> DraftPick:
        """The pick on the clock, resolved by the autopick; the caller commits."""
        current = await s.get(DraftPick, draft.current_pick_id, populate_existing=True)
        await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
        return current

    async def _move(self, s, draft, action: str, **kwargs):
        """A lifecycle move as the organizer's request makes it; the caller commits."""
        return await lifecycle.lifecycle_service.transition(
            s,
            draft.id,
            getattr(lifecycle.lifecycle_service, action),
            event_type=f"draft.{action}",
            audit_action=action,
            actor_auth_user_id=None,
            **kwargs,
        )

    async def _until_blocked(self, holder, task: asyncio.Task) -> None:
        """Wait until another backend really waits for a lock ``holder``'s transaction has."""
        pid = await holder.scalar(sa.text("SELECT pg_backend_pid()"))
        async with self.engine.connect() as probe:
            # A transaction would see the activity as it was at its first look.
            probe = await probe.execution_options(isolation_level="AUTOCOMMIT")
            for _ in range(200):
                self.assertFalse(task.done(), "finished without waiting for the lock")
                if await probe.scalar(
                    sa.text("SELECT EXISTS (SELECT FROM pg_stat_activity WHERE :pid = ANY(pg_blocking_pids(pid)))"),
                    {"pid": pid},
                ):
                    return
                await asyncio.sleep(0.05)
        self.fail("never waited for the lock")

    async def test_rollback_refuses_another_pick_than_the_organizer_saw(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            first, second = await self._autopick(s, draft), await self._autopick(s, draft)
            await s.commit()

            with self.assertRaises(ApiHTTPException) as caught:
                await self._move(s, draft, "rollback", expected_pick_id=first.id)
            self.assertEqual(
                (caught.exception.status_code, caught.exception.detail[0]["code"]), (409, "rollback_not_last_pick")
            )
            await s.rollback()
            await s.refresh(draft)
            await s.refresh(second)
            self.assertEqual((draft.status, second.status), ("live", "autopicked"))

            await self._move(s, draft, "rollback", expected_pick_id=second.id)
            await s.commit()
            self.assertEqual((draft.status, draft.current_pick_id), ("paused", second.id))

    async def _move_under_a_pick(self, action: str, *, expect_first: bool = False):
        """A move asked for while the second pick is made but not committed: its task, both picks, who was taken."""
        async with self.Session() as s:
            draft = await self._live_draft(s)
            first = await self._autopick(s, draft)
            await s.commit()

        async def move() -> None:
            async with self.Session() as other:
                await self._move(other, draft, action, **({"expected_pick_id": first.id} if expect_first else {}))
                await other.commit()

        async with self.Session() as captain:
            second = await self._autopick(captain, await captain.get(lifecycle.DraftSession, draft.id))
            taken = second.picked_player_id
            moving = asyncio.create_task(move())
            await self._until_blocked(captain, moving)
            await captain.commit()
        return moving, first, second, taken

    async def test_rollback_that_loses_to_a_pick_in_flight_is_refused(self) -> None:
        moving, _, second, taken = await self._move_under_a_pick("rollback", expect_first=True)
        with self.assertRaises(ApiHTTPException) as caught:
            await moving
        self.assertEqual(caught.exception.detail[0]["code"], "rollback_not_last_pick")
        async with self.Session() as s:
            pick = await s.get(DraftPick, second.id)
            draft = await s.get(lifecycle.DraftSession, second.session_id)
            self.assertEqual((pick.status, pick.picked_player_id, draft.status), ("autopicked", taken, "live"))

    async def test_rollback_from_an_old_page_undoes_the_pick_in_flight_whole(self) -> None:
        moving, first, second, taken = await self._move_under_a_pick("rollback")
        await moving
        async with self.Session() as s:
            draft = await s.get(lifecycle.DraftSession, second.session_id)
            self.assertEqual((draft.status, draft.current_pick_id), ("paused", second.id))
            self.assertEqual((await s.get(DraftPick, first.id)).status, "autopicked")
            undone = await s.get(DraftPick, second.id)
            self.assertEqual((undone.status, undone.picked_player_id), ("on_clock", None))
            self.assertEqual((await s.get(lifecycle.DraftPlayer, taken)).status, "available")

    async def test_pause_under_a_pick_in_flight_stops_the_next_ones_clock(self) -> None:
        moving, _, second, _ = await self._move_under_a_pick("pause")
        await moving
        async with self.Session() as s:
            draft = await s.get(lifecycle.DraftSession, second.session_id)
            current = await s.get(DraftPick, draft.current_pick_id)
            self.assertEqual((draft.status, current.overall_no), ("paused", second.overall_no + 1))
            self.assertIsNone(current.clock_expires_at)
            self.assertGreater(current.clock_remaining_ms, 0)

    async def test_two_organizers_roll_the_same_pick_back_once(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            first, second = await self._autopick(s, draft), await self._autopick(s, draft)
            await s.commit()
        seen = {"expected_pick_id": second.id, "expected_player_id": second.picked_player_id}

        async def roll_back() -> None:
            async with self.Session() as other:
                await self._move(other, draft, "rollback", **seen)
                await other.commit()

        async with self.Session() as organizer:
            await self._move(organizer, draft, "rollback", **seen)
            late = asyncio.create_task(roll_back())
            await self._until_blocked(organizer, late)
            await organizer.commit()
        with self.assertRaises(ApiHTTPException) as caught:
            await late
        self.assertEqual(caught.exception.detail[0]["code"], "rollback_not_last_pick")
        async with self.Session() as s:
            self.assertEqual((await s.get(DraftPick, first.id)).status, "autopicked")
            self.assertEqual((await s.get(lifecycle.DraftSession, draft.id)).current_pick_id, second.id)

    async def test_rollback_leaves_the_pick_made_again_after_another_rollback(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            pick = await self._autopick(s, draft)
            await s.commit()
            alice = pick.picked_player_id
            bob = (await self._pool_by_role(s, draft))["damage"][0]

            await self._move(s, draft, "rollback", expected_pick_id=pick.id, expected_player_id=alice)
            await self._move(s, draft, "resume")
            await s.refresh(pick)
            await selection.selection_service.select(
                s,
                draft,
                pick,
                player_id=bob,
                expected_version=pick.version,
                target_role=None,
                actor_user_id=None,
                is_admin=True,
            )
            await s.commit()

            with self.assertRaises(ApiHTTPException) as caught:
                await self._move(s, draft, "rollback", expected_pick_id=pick.id, expected_player_id=alice)
            self.assertEqual(caught.exception.detail[0]["code"], "rollback_not_last_pick")
            await s.rollback()
            await s.refresh(draft)
            await s.refresh(pick)
            self.assertEqual((pick.status, pick.picked_player_id), ("completed", bob))

            await self._move(s, draft, "rollback", expected_pick_id=pick.id, expected_player_id=bob)
            self.assertEqual(draft.current_pick_id, pick.id)

    async def test_an_organizers_pick_is_for_the_team_they_saw_on_the_clock(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            seen = {"expected_version": current.version, "expected_team_id": current.draft_team_id + 1}
            service = selection.selection_service
            for act in (
                lambda: service.autopick(s, draft, current, **seen),
                lambda: service.override(s, draft, current, player_id=1, actor_user_id=None, **seen),
            ):
                with self.assertRaises(ApiHTTPException) as caught:
                    await act()
                self.assertEqual(
                    (caught.exception.status_code, caught.exception.detail[0]["code"]), (409, "pick_not_on_clock")
                )

    async def test_pick_that_loses_to_a_rollback_is_refused(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            first = await self._autopick(s, draft)
            await s.commit()

        async def pick() -> None:
            async with self.Session() as other:
                await self._autopick(other, await other.get(lifecycle.DraftSession, draft.id))
                await other.commit()

        async with self.Session() as organizer:
            await self._move(organizer, draft, "rollback", expected_pick_id=first.id)
            picking = asyncio.create_task(pick())
            await self._until_blocked(organizer, picking)
            await organizer.commit()
        with self.assertRaises(ApiHTTPException) as caught:
            await picking
        self.assertEqual(caught.exception.status_code, 409)
        async with self.Session() as s:
            again = await s.get(lifecycle.DraftSession, draft.id)
            self.assertEqual((again.status, again.current_pick_id), ("paused", first.id))

    # --- Draft Room: captain queue, team fit, organizer journal -------------

    async def _live_draft(self, s):
        draft = await self._new_session(s)
        await lifecycle.lifecycle_service.start(s, draft)
        await s.commit()
        return draft

    async def _pool_by_role(self, s, draft) -> dict[str, list]:
        """Available non-captain seats grouped by lead role, weakest first.

        The fixture's pool is 6 damage / 1 tank / 2 support at ranks 3000+50i,
        and a 1-tank/2-damage shape with three tank captains needs exactly all
        six damage players -- so DAMAGE is the only globally safe role here, and
        every support/tank seat is a deliberately unsafe queue entry.
        """
        players = (
            await s.scalars(
                sa.select(lifecycle.DraftPlayer)
                .where(
                    lifecycle.DraftPlayer.session_id == draft.id,
                    lifecycle.DraftPlayer.status == DraftPlayerStatus.AVAILABLE.value,
                )
                .options(*loaders.player_options())
            )
        ).all()
        rosters = await draft_rosters.load(s, draft, players)
        grouped: dict[str, list] = {}
        for player in players:
            roster = rosters.get(player.id)
            if roster is None or roster.primary is None:
                continue
            grouped.setdefault(roster.primary.role, []).append((roster.best_rank or 0, player.id))
        return {role: [pid for _, pid in sorted(rows)] for role, rows in grouped.items()}

    async def test_queue_skips_unsafe_entries_and_hands_autopick_its_first_safe_one(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(lifecycle.DraftTeam, current.draft_team_id)
            pool = await self._pool_by_role(s, draft)
            # A support seat has no safe option at all (every damage slot would
            # strand), and the WEAKEST damage is the one no fit strategy picks --
            # so taking it proves the queue decided, not the strategy.
            unsafe_first = pool["support"][0]
            weakest_damage = pool["damage"][0]

            queued = await queue.queue_service.write(s, draft, team, [unsafe_first, weakest_damage])
            await s.commit()

            self.assertEqual(queued.player_ids, [unsafe_first, weakest_damage])
            preview = queued.autopick_preview
            self.assertIsNotNone(preview)
            self.assertEqual(preview.player_id, weakest_damage)
            self.assertEqual(preview.role.role, "damage")
            self.assertEqual(preview.source, "queue")

            result = await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
            await s.commit()
            # Preview and autopick are one code path: the board must land on
            # exactly the player the captain was shown.
            self.assertEqual(result.pick.picked_player_id, preview.player_id)
            self.assertEqual(result.pick.target_role, preview.role.role)

    async def test_an_empty_queue_leaves_autopick_on_its_fit_strategy(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(lifecycle.DraftTeam, current.draft_team_id)
            pool = await self._pool_by_role(s, draft)

            preview = (await queue.queue_service.read(s, draft, team)).autopick_preview
            self.assertIsNotNone(preview)
            self.assertEqual(preview.source, "fit")
            # BEST_FIT over an untouched queue takes the strongest damage seat.
            self.assertEqual(preview.player_id, pool["damage"][-1])

            result = await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
            await s.commit()
            self.assertEqual(result.pick.picked_player_id, preview.player_id)

    async def test_a_queue_preview_is_only_offered_to_the_team_on_the_clock(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            other = (
                await s.scalars(
                    sa.select(lifecycle.DraftTeam).where(
                        lifecycle.DraftTeam.session_id == draft.id,
                        lifecycle.DraftTeam.id != current.draft_team_id,
                    )
                )
            ).all()[0]

            self.assertIsNone((await queue.queue_service.read(s, draft, other)).autopick_preview)

    async def test_queue_refuses_a_captain_a_stranger_and_keeps_first_placement(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            team = await s.get(lifecycle.DraftTeam, current.draft_team_id)
            pool = await self._pool_by_role(s, draft)
            captain_id = (
                await s.scalars(
                    sa.select(lifecycle.DraftPlayer.id).where(
                        lifecycle.DraftPlayer.session_id == draft.id,
                        lifecycle.DraftPlayer.is_captain.is_(True),
                    )
                )
            ).all()[0]

            for rejected in (captain_id, -1):
                with self.assertRaises(ApiHTTPException) as ctx:
                    await queue.queue_service.write(s, draft, team, [rejected])
                self.assertEqual(ctx.exception.status_code, 422)

            first, second = pool["damage"][0], pool["damage"][1]
            stored = await queue.queue_service.write(s, draft, team, [first, second, first])
            self.assertEqual(stored.player_ids, [first, second])

    async def test_a_closed_draft_keeps_its_queues_read_only(self) -> None:
        async with self.Session() as s:
            draft = await self._new_session(s)
            team = (
                await s.scalars(sa.select(lifecycle.DraftTeam).where(lifecycle.DraftTeam.session_id == draft.id))
            ).all()[0]
            await lifecycle.lifecycle_service.cancel(s, draft)
            await s.commit()

            with self.assertRaises(ApiHTTPException) as ctx:
                await queue.queue_service.write(s, draft, team, [])
            self.assertEqual(ctx.exception.status_code, 409)

    async def test_team_fit_scores_only_seatable_roles_on_a_1_to_99_scale(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            pool = await self._pool_by_role(s, draft)

            scores = await feasibility_service.team_fit_scores(s, draft, team_id=current.draft_team_id)

            # The captain already fills this shape's single tank slot and there
            # are no flex slots, so damage is the only role left to seat.
            self.assertEqual({score.role for score in scores}, {"damage"})
            self.assertEqual({score.player_id for score in scores}, set(pool["damage"]))
            self.assertTrue(all(1 <= score.score <= 99 for score in scores))
            # Min-max normalization: the spread always reaches both ends.
            self.assertEqual(min(score.score for score in scores), 1)
            self.assertEqual(max(score.score for score in scores), 99)

    async def test_team_fit_is_empty_once_the_draft_is_over(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            team_id = current.draft_team_id
            await lifecycle.lifecycle_service.cancel(s, draft)
            await s.commit()

            self.assertEqual(await feasibility_service.team_fit_scores(s, draft, team_id=team_id), [])

    async def test_a_fit_read_after_a_pick_never_offers_the_drafted_player(self) -> None:
        # Every team's fit at one board state shares that state's candidate list; a pick is a new
        # state (its event), so a list built before it must never answer after it.
        async with self.Session() as s:
            draft = await self._live_draft(s)
            first = await s.get(DraftPick, draft.current_pick_id)
            await feasibility_service.team_fit_scores(s, draft, team_id=first.draft_team_id)
            await lifecycle.lifecycle_service.autopick_pick(
                s, draft, first, expected_version=first.version, actor_auth_user_id=self.captain_auth_user_ids[0]
            )
            await s.commit()
            await s.refresh(draft)
            await s.refresh(first)
            following = await s.get(DraftPick, draft.current_pick_id)

            scores = await feasibility_service.team_fit_scores(s, draft, team_id=following.draft_team_id)

            self.assertTrue(scores)
            self.assertNotIn(first.picked_player_id, {score.player_id for score in scores})

    async def test_journal_reads_newest_first_and_names_only_human_actors(self) -> None:
        async with self.Session() as s:
            draft = await self._live_draft(s)
            actor_auth_user_id = self.captain_auth_user_ids[0]
            await journal.journal_service.record_lifecycle(
                s, draft, action="started", actor_auth_user_id=actor_auth_user_id
            )
            await s.commit()

            current = await s.get(DraftPick, draft.current_pick_id)
            await selection.selection_service.autopick(s, draft, current, expected_version=current.version)
            await s.commit()

            entries = (await journal.journal_service.list_entries(s, draft, limit=100)).entries
            actions = [entry.action for entry in entries]
            self.assertEqual(actions[0], "pick_autopicked")
            self.assertIn("started", actions)
            self.assertLess(actions.index("pick_autopicked"), actions.index("started"))

            autopicked = entries[0]
            # The clock has no account behind it, so the journal names nobody.
            self.assertIsNone(autopicked.actor_auth_user_id)
            self.assertIsNone(autopicked.actor_name)
            self.assertEqual(autopicked.reason, "expiry")
            self.assertEqual(autopicked.pick_no, current.overall_no)
            self.assertEqual(autopicked.team_id, current.draft_team_id)
            self.assertEqual(autopicked.player_id, current.picked_player_id)

            started = next(entry for entry in entries if entry.action == "started")
            self.assertEqual(started.actor_auth_user_id, actor_auth_user_id)
            self.assertEqual(started.actor_name, f"auth-cap-{self._suffix}-0")

    async def test_journal_is_readable_only_with_the_organizer_grant(self) -> None:
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        handler = broker.handlers["rpc.balancer.draft.journal"]

        async with self.Session() as s:
            draft = await self._live_draft(s)
            session_id = draft.id

        forbidden = await handler({"id": session_id, "identity": _identity(1, self.workspace_id, ["read"])}, None)
        self.assertFalse(forbidden["ok"])
        self.assertEqual(forbidden["error"]["code"], "forbidden")

        allowed = await handler({"id": session_id, "identity": _identity(1, self.workspace_id, ["create"])}, None)
        self.assertTrue(allowed["ok"])
        self.assertEqual(allowed["data"]["session_id"], session_id)

    async def test_team_scoped_reads_admit_the_teams_own_captain_and_nobody_stray(self) -> None:
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())

        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            session_id, team_id = draft.id, current.draft_team_id
            captain_auth_user_id = (await s.get(lifecycle.DraftTeam, team_id)).captain_auth_user_id

        stranger = _identity(captain_auth_user_id + 9999, self.workspace_id, [])
        captain = _identity(captain_auth_user_id, self.workspace_id, [])
        organizer = _identity(captain_auth_user_id + 9999, self.workspace_id, ["read", "create"])

        for subject in ("rpc.balancer.draft.team_fit", "rpc.balancer.draft.queue_get"):
            handler = broker.handlers[subject]
            base = {"id": session_id, "team_id": team_id}

            denied = await handler({**base, "identity": stranger}, None)
            self.assertFalse(denied["ok"], subject)
            self.assertEqual(denied["error"]["code"], "forbidden", subject)

            # The seat itself is the grant: a captain holds no workspace RBAC.
            self.assertTrue((await handler({**base, "identity": captain}, None))["ok"], subject)
            self.assertTrue((await handler({**base, "identity": organizer}, None))["ok"], subject)

            missing = await handler({"id": session_id, "team_id": -1, "identity": organizer}, None)
            self.assertEqual(missing["error"]["code"], "not_found", subject)

    async def test_the_queue_write_gate_is_stricter_than_the_fit_read(self) -> None:
        # A workspace member who may only READ teams can see the fit column but
        # must not rewrite somebody else's autopick priority.
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())

        async with self.Session() as s:
            draft = await self._live_draft(s)
            current = await s.get(DraftPick, draft.current_pick_id)
            session_id, team_id = draft.id, current.draft_team_id
            captain_auth_user_id = (await s.get(lifecycle.DraftTeam, team_id)).captain_auth_user_id

        reader = {
            "id": session_id,
            "team_id": team_id,
            "identity": _identity(captain_auth_user_id + 9999, self.workspace_id, ["read"]),
        }

        self.assertTrue((await broker.handlers["rpc.balancer.draft.team_fit"](reader, None))["ok"])

        denied = await broker.handlers["rpc.balancer.draft.queue_set"]({**reader, "payload": {"player_ids": []}}, None)
        self.assertEqual(denied["error"]["code"], "forbidden")

    async def test_tournament_routes_refuse_a_session_of_another_tournament(self) -> None:
        # An organizer of THIS workspace names their own tournament in the path
        # and a session of a tournament in a workspace they hold nothing in.
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        async with self.Session() as s:
            other_ws = Workspace(slug=f"ws-other-{self._suffix}", name=f"WS other {self._suffix}")
            s.add(other_ws)
            await s.flush()
            other = Tournament(
                workspace_id=other_ws.id, name=f"T other {self._suffix}", slug=f"t-other-{self._suffix}", status="live"
            )
            s.add(other)
            await s.flush()
            foreign = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=other.id,
                formation_node_id=await formation_node(s, other.id, mode="draft"),
                workspace_id=other_ws.id,
                shape=_SHAPE,
            )
            await s.commit()
            foreign_id, other_id, other_ws_id = foreign.id, other.id, other_ws.id

        async def _cleanup() -> None:
            async with self.Session() as s:
                await s.execute(
                    sa.delete(lifecycle.DraftSession).where(lifecycle.DraftSession.tournament_id == other_id)
                )
                await s.execute(sa.delete(WorkspaceEvent).where(WorkspaceEvent.tournament_id == other_id))
                await s.execute(sa.delete(Tournament).where(Tournament.id == other_id))
                await s.execute(sa.delete(Workspace).where(Workspace.id == other_ws_id))
                await s.commit()

        self.addAsyncCleanup(_cleanup)

        base = {
            "id": foreign_id,
            "tournament_id": self.tournament_id,
            "identity": _identity(1, self.workspace_id, ["read", "create"]),
        }
        payloads = {
            "rpc.balancer.draft.session_patch": {"pick_time_seconds": 99},
            "rpc.balancer.draft.seed": {"pool_captains": [{"registration_id": 1}], "preview_only": True},
        }
        for verb in (
            "session_patch",
            "seed",
            "export",
            "export_ranks",
            "session_delete",
        ):
            subject = f"rpc.balancer.draft.{verb}"
            result = await broker.handlers[subject]({**base, "payload": payloads.get(subject, {})}, None)
            self.assertFalse(result["ok"], subject)
            self.assertEqual(result["error"]["code"], "not_found", subject)

        async with self.Session() as s:
            untouched = await s.get(lifecycle.DraftSession, foreign_id)
            self.assertEqual((untouched.status, untouched.pick_time_seconds), (DraftStatus.SETUP.value, 45))

    async def test_session_lifecycle_answers_to_the_sessions_own_workspace(self) -> None:
        # The lifecycle routes name only the session: its own workspace decides, so an organizer of this workspace
        # cannot pause a draft of a workspace they hold nothing in.
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        async with self.Session() as s:
            other_ws = Workspace(slug=f"ws-life-{self._suffix}", name=f"WS life {self._suffix}")
            s.add(other_ws)
            await s.flush()
            other = Tournament(
                workspace_id=other_ws.id, name=f"T life {self._suffix}", slug=f"t-life-{self._suffix}", status="live"
            )
            s.add(other)
            await s.flush()
            foreign = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=other.id,
                formation_node_id=await formation_node(s, other.id, mode="draft"),
                workspace_id=other_ws.id,
                shape=_SHAPE,
            )
            await s.commit()
            foreign_id, other_id, other_ws_id = foreign.id, other.id, other_ws.id
            own = await self._live_draft(s)
            own_id = own.id

        async def _cleanup() -> None:
            async with self.Session() as s:
                await s.execute(
                    sa.delete(lifecycle.DraftSession).where(lifecycle.DraftSession.tournament_id == other_id)
                )
                await s.execute(sa.delete(Tournament).where(Tournament.id == other_id))
                await s.execute(sa.delete(Workspace).where(Workspace.id == other_ws_id))
                await s.commit()

        self.addAsyncCleanup(_cleanup)
        # A real account: the journal names the actor of every lifecycle move.
        organizer = _identity(self.captain_auth_user_ids[0], self.workspace_id, ["read", "create"])

        refused = await broker.handlers["rpc.balancer.draft.cancel"]({"id": foreign_id, "identity": organizer}, None)
        paused = await broker.handlers["rpc.balancer.draft.pause"]({"id": own_id, "identity": organizer}, None)

        self.assertEqual("forbidden", refused["error"]["code"])
        self.assertTrue(paused["ok"], paused)
        self.assertEqual("paused", paused["data"]["status"])

    async def test_a_tournament_role_edit_answers_to_the_organizer_grant(self) -> None:
        # R-B1: the role edit authorizes on the session's own owner -- here the tournament workspace's team.create.
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        handler = broker.handlers["rpc.balancer.draft.player_role_edit"]
        async with self.Session() as s:
            draft = await self._new_session(s)
            player_id, version = (
                await s.execute(
                    sa.select(models.DraftPlayer.id, models.DraftPlayer.version)
                    .join(Registration, Registration.id == models.DraftPlayer.registration_id)
                    .join(RegistrationRole, RegistrationRole.registration_id == Registration.id)
                    .where(models.DraftPlayer.session_id == draft.id, models.DraftPlayer.is_captain.is_(False))
                    .where(RegistrationRole.catalog_role.has(code="damage"))
                    .limit(1)
                )
            ).one()
        request = {
            "id": player_id,
            "session_id": draft.id,
            "payload": {
                "expected_version": version,
                "role": {"dimension": "player_role", "role": "tank"},
                "rank_value": 2500,
                "reason": "Emergency tank",
                "preview_only": True,
            },
        }

        refused = await handler({**request, "identity": _identity(1, self.workspace_id, ["read"])}, None)
        edited = await handler({**request, "identity": _identity(1, self.workspace_id, ["create"])}, None)

        self.assertEqual("forbidden", refused["error"]["code"])
        self.assertTrue(edited["ok"], edited)
        self.assertEqual((player_id, False), (edited["data"]["player_id"], edited["data"]["committed"]))

    async def test_all_role_input_boundaries_reject_foreign_dimensions_and_sub_roles(self) -> None:
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        async with self.Session() as s:
            draft = await self._live_draft(s)
            pick = await s.get(DraftPick, draft.current_pick_id)
            players = (
                (await s.scalars(sa.select(models.DraftPlayer).where(models.DraftPlayer.session_id == draft.id)))
                .unique()
                .all()
            )
            player = next(player for player in players if not player.is_captain)
            captain = next(player for player in players if player.is_captain)
            roles = await CatalogRoleRepository().rated_rows(s, discipline="overwatch", workspace_id=None)
            s.add(
                CatalogRole(
                    dimension_id=roles["damage"].dimension_id,
                    code="damage_custom",
                    name="Custom",
                    workspace_id=self.workspace_id,
                    parent_role_id=roles["damage"].id,
                )
            )
            await s.commit()
            # Parent is derived output, never an alternative lookup key.
            resolved = await lifecycle.lifecycle_service.resolve_role(
                s, draft, RoleRef(dimension="player_role", role="damage", parent="tank")
            )
            self.assertEqual(resolved, "damage")
            self.assertIsNone(await lifecycle.lifecycle_service.resolve_role(s, draft, None))

        identity = _identity(self.captain_auth_user_ids[0], self.workspace_id, ["create"])
        for ref, error in (
            ({"dimension": "lane", "role": "damage"}, "role_dimension_mismatch"),
            ({"dimension": "player_role", "role": "damage_custom", "parent": "damage"}, "unknown_role"),
        ):
            cases = (
                (
                    "seed",
                    {"id": draft.id, "tournament_id": self.tournament_id},
                    {
                        "expected_version": draft.version,
                        "pool_captains": [{"registration_id": captain.registration_id, "role": ref}],
                    },
                ),
                (
                    "player_role_edit",
                    {"id": player.id, "session_id": draft.id},
                    {
                        "expected_version": player.version,
                        "role": ref,
                        "rank_value": 2500,
                        "reason": "Role boundary",
                        "preview_only": True,
                    },
                ),
                (
                    "pick_select",
                    {"id": pick.id},
                    {
                        "expected_version": pick.version,
                        "player_id": player.id,
                        "target_role": ref,
                    },
                ),
                (
                    "pick_override",
                    {"id": pick.id},
                    {
                        "expected_version": pick.version,
                        "player_id": player.id,
                        "target_role": ref,
                    },
                ),
            )
            for subject, path, payload in cases:
                with self.subTest(subject=subject, ref=ref):
                    result = await broker.handlers[f"rpc.balancer.draft.{subject}"](
                        {**path, "identity": identity, "payload": payload}, None
                    )
                    self.assertFalse(result["ok"])
                    self.assertEqual(result["error"]["code"], "unprocessable")
                    self.assertIn(error, result["error"]["message"])

    async def test_linked_captain_pin_seeds_in_preview_and_commit(self) -> None:
        broker = _CapturingBroker()
        draft_rpc.register(broker, _LoudLogger())
        async with self.Session() as s:
            draft = await lifecycle.lifecycle_service.create_session(
                s,
                tournament_id=self.tournament_id,
                formation_node_id=self.formation_node_id,
                workspace_id=self.workspace_id,
                shape=_SHAPE,
            )
            captains = [seat for seat in await self._seats(s) if seat.draft_position is not None]
            pool = await draft_rosters.pool(s, draft)
            self.assertTrue(all(pool[seat.registration_id].player_id is not None for seat in captains))
            await s.commit()
            payload = {
                "expected_version": draft.version,
                "pool_captains": [
                    {"registration_id": captain.registration_id, "role": {"dimension": "player_role", "role": "tank"}}
                    for captain in captains
                ],
            }
        for preview in (True, False):
            result = await broker.handlers["rpc.balancer.draft.seed"](
                {
                    "id": draft.id,
                    "tournament_id": self.tournament_id,
                    "identity": _identity(self.captain_auth_user_ids[0], self.workspace_id, ["create"]),
                    "payload": {**payload, "preview_only": preview},
                },
                None,
            )
            self.assertTrue(result["ok"], result)
            async with self.Session() as s:
                seeded = (
                    (
                        await s.scalars(
                            sa.select(models.DraftPlayer).where(
                                models.DraftPlayer.session_id == draft.id,
                                models.DraftPlayer.is_captain,
                            )
                        )
                    )
                    .unique()
                    .all()
                )
                self.assertEqual(len(seeded), 0 if preview else 3)
                self.assertTrue(all(player.captain_role == "tank" for player in seeded))
                self.assertTrue(all(player.workspace_member_id is not None for player in seeded))
