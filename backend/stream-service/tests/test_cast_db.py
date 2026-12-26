"""The broadcast's RPCs on real PostgreSQL: state, controls, the on-air log, the teams' notification, the OBS report.

One rolled-back transaction per test; skipped when the test database is unreachable.
"""

from __future__ import annotations

import asyncio
import importlib
import sys
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import fakeredis.aioredis
import sqlalchemy as sa
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.models.identity.rbac import role_permissions
from shared.models.platform.notification import Notification
from shared.models.stream.cast import CastMatch, CastMoment, CastState, CastStyle, CastTournamentStyle
from shared.rbac import assign_workspace_system_role, ensure_workspace_system_roles
from shared.repository.cast import CastRepository
from shared.rpc.identity import MissingIdentityError
from shared.testing import create_test_async_engine, ensure_test_postgres
from src.rpc import cast as rpc
from src.schemas.stream import TournamentCastRead
from src.services import cast as cast_module
from src.services.cast import (
    OBS_TTL_SECONDS,
    REPORT_LIMIT,
    REPORT_WINDOW_SECONDS,
    broadcast_key,
    cast_service,
    obs_key,
)

# The module, not the function of the same name its package exports.
realtime_emit = importlib.import_module("shared.services.realtime.emit")

DISCIPLINE = "overwatch"


class CastDbCase(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop  # psycopg async cannot run on the Proactor loop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint")
        self.redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
        self.tag = uuid.uuid4().hex[:10]
        self.emitted: list[Any] = []

        async def spy(session: Any, *, scope: Any, data: Any, **kwargs: Any) -> None:
            self.emitted.append((scope, data))
            await realtime_emit.emit(session, scope=scope, data=data, **kwargs)

        patcher = patch.object(cast_module, "emit", AsyncMock(side_effect=spy))
        patcher.start()
        self.addCleanup(patcher.stop)
        await self._seed()

    async def asyncTearDown(self) -> None:
        await self.redis.aclose()
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    async def _add(self, *rows: object) -> None:
        self.session.add_all(rows)
        await self.session.flush()

    async def _seed(self) -> None:
        self.ws = models.Workspace(slug=f"cast-{self.tag}", name=self.tag, disciplines_enabled=[DISCIPLINE])
        self.caster = AuthUser(email=f"c-{self.tag}@example.com", username=f"c-{self.tag}")
        await self._add(self.ws, self.caster)
        self.rule = models.ScoringRule(
            workspace_id=self.ws.id, preset="wins", game_formula="win", end_formula="games >= best_of"
        )
        await self._add(self.rule)
        self.cup = await self._tournament("cup")
        self.alpha, self.bravo = await self._team(self.cup, "Alpha"), await self._team(self.cup, "Bravo")
        self.first = await self._match(self.cup, self.alpha, self.bravo)
        self.second = await self._match(self.cup, self.bravo, self.alpha)

    async def _tournament(self, name: str, **columns: Any) -> models.Tournament:
        tournament = models.Tournament(
            **{
                "workspace_id": self.ws.id,
                "discipline": DISCIPLINE,
                "name": name,
                "slug": f"{name}-{self.tag}",
                "status": enums.TournamentStatus.LIVE,
                "start_date": datetime(2026, 12, 24, tzinfo=UTC),
                "end_date": datetime(2026, 12, 24, tzinfo=UTC) + timedelta(days=1),
                **columns,
            }
        )
        await self._add(tournament)
        return tournament

    async def _team(self, tournament: models.Tournament, name: str) -> models.Team:
        """A team with one player who has an account and one who has none."""
        team = models.Team(tournament_id=tournament.id, name=name, balancer_name=name.lower())
        account = AuthUser(email=f"{name}-{self.tag}@example.com", username=f"{name}-{self.tag}")
        await self._add(team, account)
        for key, auth_user_id in (("in", account.id), ("out", None)):
            user = models.User(name=f"{name}-{key}-{self.tag}", auth_user_id=auth_user_id)
            await self._add(user)
            member = models.WorkspaceMember(workspace_id=self.ws.id, player_id=user.id)
            await self._add(member)
            await self._add(
                models.Player(
                    tournament_id=tournament.id,
                    team_id=team.id,
                    workspace_member_id=member.id,
                    name=key,
                    is_substitution=False,
                    is_newcomer=False,
                    is_newcomer_role=False,
                )
            )
        return team

    async def _match(self, tournament: models.Tournament, *teams: models.Team | None) -> models.Encounter:
        encounter = models.Encounter(
            workspace_id=self.ws.id,
            discipline=DISCIPLINE,
            tournament_id=tournament.id,
            scoring_rule_id=self.rule.id,
            name="match",
            slot_count=2,
        )
        await self._add(encounter)
        await self._add(
            *(
                models.EncounterTeam(
                    encounter_id=encounter.id,
                    tournament_id=tournament.id,
                    slot=slot,
                    team_id=team.id if team else None,
                    name=team.name if team else "TBD",
                )
                for slot, team in enumerate(teams, 1)
            )
        )
        return encounter

    def _request(self, *, permissions: tuple[str, ...] = ("cast.control",), **payload: Any) -> dict[str, Any]:
        """The gateway's envelope for a member of the workspace holding exactly ``permissions``."""
        return {
            "workspace_id": str(self.ws.id),
            "payload": payload,
            "identity": {
                "user_id": self.caster.id,
                "workspaces": [
                    {
                        "workspace_id": self.ws.id,
                        "rbac_roles": ["caster"],
                        "rbac_permissions": [
                            dict(zip(("resource", "action"), name.split("."), strict=True)) for name in permissions
                        ],
                    }
                ],
            },
        }

    async def _patch(self, **payload: Any) -> Any:
        return await rpc.cast_update(self.session, self.redis, self._request(**payload))

    async def _public(self) -> Any:
        return await rpc.cast_state(self.session, {"workspace_id": str(self.ws.id)})

    async def _refused(self, status: int, code: str | None = None, **payload: Any) -> None:
        """The write answers ``status`` and, like the closed RPC session, leaves nothing behind."""
        async with self.session.begin_nested() as savepoint:
            with self.assertRaises(HTTPException) as ctx:
                await self._patch(**payload)
            await savepoint.rollback()
        self.assertEqual(ctx.exception.status_code, status, ctx.exception.detail)
        if code is not None:
            self.assertEqual(ctx.exception.detail[0]["code"], code)

    async def _log(self) -> list[tuple[int, bool]]:
        rows = await self.session.execute(
            sa.select(CastMatch.encounter_id, CastMatch.ended_at.is_(None))
            .where(CastMatch.workspace_id == self.ws.id)
            .order_by(CastMatch.id)
        )
        return [tuple(row) for row in rows.all()]

    async def _notified(self) -> list[Notification]:
        rows = await self.session.scalars(
            sa.select(Notification).where(
                Notification.kind == "encounter.on_air", Notification.source_workspace_id == self.ws.id
            )
        )
        return list(rows.all())

    async def _report(self, **changes: Any) -> None:
        payload = {"scene": "match", "scenes": ["match", "pause"], "streaming": False, "level": 5, **changes}
        await rpc.cast_obs(self.session, self.redis, {"workspace_id": str(self.ws.id), "payload": payload})


class CastDbTest(CastDbCase):
    async def test_the_first_write_creates_the_row_and_every_write_bumps_the_revision(self) -> None:
        before = await self._public()
        self.assertEqual((before.revision, before.tournament_id, before.marks), (0, None, []))
        self.assertIsNone(await CastRepository().get_for_workspace(self.session, self.ws.id))

        first = await self._patch(tournament_id=self.cup.id)
        second = await self._patch(scene="match")

        self.assertEqual((first.revision, second.revision), (1, 2))
        self.assertEqual((second.tournament_id, second.scene, second.scene_command), (self.cup.id, "match", 1))
        read = await self._public()
        self.assertEqual(read.model_dump(exclude={"server_time"}), second.model_dump(exclude={"server_time"}))
        scope, event = self.emitted[-1]
        self.assertEqual(scope.domain_topic(event.domain), f"workspace:{self.ws.id}:cast")
        self.assertEqual((event.event_type, event.durable), ("cast.updated", False))
        self.assertEqual(event.payload, second.model_dump(mode="json"))

    async def test_an_unknown_or_switched_off_workspace_is_404(self) -> None:
        self.ws.is_active = False
        await self.session.flush()
        for workspace_id in (self.ws.id, 0):
            with self.assertRaises(HTTPException) as ctx:
                await rpc.cast_state(self.session, {"workspace_id": str(workspace_id)})
            self.assertEqual(ctx.exception.status_code, 404)
        await self._refused(404, scene="match")

    async def test_the_on_air_log_opens_switches_and_closes(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        await self._patch(encounter_id=self.first.id)
        self.assertEqual(await self._log(), [(self.first.id, True)])
        await self._patch(encounter_id=self.second.id)
        self.assertEqual(await self._log(), [(self.first.id, False), (self.second.id, True)])
        await self._patch(encounter_id=None)
        self.assertEqual(await self._log(), [(self.first.id, False), (self.second.id, False)])

    async def test_a_press_is_timed_once_it_holds_the_lock(self) -> None:
        """Else a press that queued behind another would close its log row before that row began."""
        lock_or_create = cast_service._casts.lock_or_create

        async def queued(*args: Any) -> CastState:
            state = await lock_or_create(*args)
            self.locked_at = datetime.now(UTC)
            return state

        with patch.object(cast_service._casts, "lock_or_create", queued):
            await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)

        started_at = await self.session.scalar(
            sa.select(CastMatch.started_at).where(CastMatch.workspace_id == self.ws.id)
        )
        self.assertGreaterEqual(started_at, self.locked_at)

    async def test_another_tournament_takes_the_match_off_air(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        other = await self._tournament("other")
        state = await self._patch(tournament_id=other.id)
        self.assertEqual((state.tournament_id, state.encounter_id), (other.id, None))
        self.assertEqual(await self._log(), [(self.first.id, False)])

    async def test_a_hidden_tournament_cannot_be_chosen_and_disappears_once_hidden(self) -> None:
        hidden = await self._tournament("hidden", is_hidden=True)
        await self._refused(409, "cast_tournament_hidden", tournament_id=hidden.id)

        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id, next_encounter_id=self.second.id)
        await self._patch(mark={"encounter_id": self.first.id, "position": 1, "team_id": self.alpha.id})
        casts = CastRepository()
        self.assertEqual(
            TournamentCastRead(**(await casts.public_picks(self.session, self.cup.id))._asdict()),
            TournamentCastRead(encounter_id=self.first.id, next_encounter_id=self.second.id),
        )

        self.cup.is_hidden = True
        await self.session.flush()
        public = await self._public()
        written = await self._patch(scene="pause")
        for state in (public.model_dump(), written.model_dump(), self.emitted[-1][1].payload):
            self.assertEqual(
                (state["tournament_id"], state["encounter_id"], state["next_encounter_id"], state["marks"]),
                (None, None, None, []),
            )
        self.assertIsNone(await casts.public_picks(self.session, self.cup.id))
        await self._refused(409, "cast_tournament_hidden", encounter_id=self.second.id)

        # A hidden workspace hides its ordinary tournaments too.
        self.cup.is_hidden = False
        self.ws.is_hidden = True
        await self.session.flush()
        self.assertIsNone((await self._public()).tournament_id)

    async def test_only_a_ready_match_of_the_chosen_tournament_goes_on_air(self) -> None:
        await self._refused(409, "cast_no_tournament", encounter_id=self.first.id)
        await self._patch(tournament_id=self.cup.id)
        other = await self._tournament("other")
        foreign = await self._match(other, await self._team(other, "Gamma"), await self._team(other, "Delta"))
        half_known = await self._match(self.cup, self.alpha, None)
        half_seated = await self._match(self.cup, self.alpha)

        await self._refused(404, encounter_id=foreign.id)
        await self._refused(404, next_encounter_id=0)
        await self._refused(404, tournament_id=0)
        for encounter in (half_known, half_seated):
            await self._refused(409, "cast_match_not_ready", encounter_id=encounter.id)
            await self._refused(409, "cast_match_not_ready", next_encounter_id=encounter.id)
        self.assertEqual(await self._log(), [])

    async def test_a_tournament_of_another_workspace_is_404(self) -> None:
        elsewhere = models.Workspace(slug=f"else-{self.tag}", name="else", disciplines_enabled=[DISCIPLINE])
        await self._add(elsewhere)
        foreign = await self._tournament("foreign", workspace_id=elsewhere.id)
        await self._refused(404, tournament_id=foreign.id)

    async def test_the_caster_answers_the_teams_of_a_picked_match_only(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id, next_encounter_id=self.second.id)
        await self._patch(lobby={"encounter_id": self.first.id, "state": "joined"})
        both = await self._patch(lobby={"encounter_id": self.second.id, "state": "released"})
        self.assertEqual((both.lobby, both.next_lobby), ("joined", "released"))

        await self._patch(encounter_id=self.second.id)
        late = {"encounter_id": self.first.id, "state": "joined"}
        await self._refused(409, "cast_match_changed", lobby=late)
        public = await self._public()
        self.assertEqual((public.lobby, public.next_lobby), ("released", None))

    async def test_only_the_players_of_the_match_read_whom_to_invite(self) -> None:
        player = models.User(name=f"caster-{self.tag}", auth_user_id=self.caster.id)
        await self._add(player)
        await self._add(
            models.SocialAccount(user_id=player.id, provider="battlenet", username="Old#1"),
            models.SocialAccount(user_id=player.id, provider="battlenet", username="Caster#2130", is_verified=True),
            # Typed by hand on the profile, longer than any BattleTag: it must not fail the first pick.
            models.SocialAccount(user_id=player.id, provider="battlenet", username="x" * 200, is_primary=True),
        )
        state = await self._patch(tournament_id=self.cup.id, next_encounter_id=self.first.id)
        self.assertNotIn("Caster#2130", state.model_dump_json())
        self.assertNotIn("Caster#2130", str(self.emitted[-1][1].payload))
        self.assertEqual((await rpc.cast_control(self.session, self.redis, self._request())).invite_tag, "Caster#2130")

        # What he typed himself is never replaced by the account's own tag.
        await self._patch(invite_tag="  Observer#77 ")
        await self._patch(encounter_id=self.first.id)

        async def ask(auth_user_id: int, encounter_id: int) -> Any:
            data = {
                "workspace_id": str(self.ws.id),
                "encounter_id": str(encounter_id),
                "identity": {"user_id": auth_user_id},
            }
            return await rpc.cast_invite(self.session, data)

        rosters = await cast_service._recipients.team_roster_auth_user_ids(self.session, [self.alpha.id, self.bravo.id])
        for (account,) in rosters.values():
            self.assertEqual((await ask(account, self.first.id)).invite_tag, "Observer#77")
        account = rosters[self.alpha.id][0]
        for who, encounter_id, status in ((self.caster.id, self.first.id, 403), (account, self.second.id, 404)):
            with self.assertRaises(HTTPException) as ctx:
                await ask(who, encounter_id)
            self.assertEqual(ctx.exception.status_code, status)
        self.assertIsNone((await rpc.cast_control(self.session, self.redis, self._request())).obs)
        await self._patch(invite_tag="   ")
        self.assertIsNone((await ask(account, self.first.id)).invite_tag)

        self.cup.is_hidden = True
        await self.session.flush()
        with self.assertRaises(HTTPException) as ctx:
            await ask(account, self.first.id)
        self.assertEqual(ctx.exception.status_code, 404)

    async def test_a_mark_names_one_of_the_two_teams_on_air(self) -> None:
        third = await self._team(self.cup, "Third")
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        first = {"encounter_id": self.first.id, "position": 1}
        await self._refused(422, "cast_mark_team", mark={**first, "team_id": third.id})

        marked = await self._patch(mark={**first, "team_id": self.bravo.id})
        self.assertEqual([m.model_dump() for m in marked.marks], [{"position": 1, "team_id": self.bravo.id}])
        self.assertEqual((await self._patch(mark={**first, "team_id": None})).marks, [])

    async def test_a_late_press_never_lands_on_the_next_match(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        for on_air in (self.second.id, None):
            await self._patch(encounter_id=on_air)
            for team_id in (self.alpha.id, None):
                late = {"encounter_id": self.first.id, "position": 1, "team_id": team_id}
                await self._refused(409, "cast_match_changed", mark=late)

    async def test_a_press_made_with_another_match_on_air_changes_nothing(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id, seen_encounter_id=None)
        for seen in (self.second.id, None):
            await self._refused(409, "cast_match_changed", encounter_id=None, seen_encounter_id=seen)
        self.assertEqual((await self._public()).encounter_id, self.first.id)
        self.assertEqual((await self._patch(scene="match", seen_encounter_id=self.first.id)).scene, "match")

        # A hidden tournament shows the panel no match, and the caster must still get out of it.
        self.cup.is_hidden = True
        await self.session.flush()
        other = await self._tournament("other")
        self.assertEqual((await self._patch(tournament_id=other.id, seen_encounter_id=None)).tournament_id, other.id)

    async def test_the_teams_are_told_once_per_match(self) -> None:
        await self._patch(tournament_id=self.cup.id, next_encounter_id=self.first.id)
        await self._patch(next_encounter_id=None)
        await self._patch(next_encounter_id=self.first.id)

        rows = await self._notified()
        self.assertEqual(len(rows), 2)  # one account on each team
        self.assertEqual(len({row.recipient_auth_user_id for row in rows}), 2)
        self.assertEqual(
            rows[0].payload_json,
            {
                "encounter_id": self.first.id,
                "tournament_id": self.cup.id,
                "tournament_name": "cup",
                "team_names": ["Alpha", "Bravo"],
            },
        )
        self.assertEqual(rows[0].dedupe_key, f"encounter:{self.first.id}:cast")

    async def test_a_match_put_on_air_by_the_same_press_warns_nobody(self) -> None:
        state = await self._patch(
            tournament_id=self.cup.id, next_encounter_id=self.first.id, encounter_id=self.first.id
        )
        self.assertEqual((state.encounter_id, state.next_encounter_id), (self.first.id, None))
        self.assertEqual(await self._notified(), [])

    async def test_a_finished_match_warns_nobody(self) -> None:
        self.first.status = enums.EncounterStatus.COMPLETED
        self.first.result_status = enums.EncounterResultStatus.CONFIRMED
        self.first.result_source = "admin"
        await self.session.flush()
        state = await self._patch(tournament_id=self.cup.id, next_encounter_id=self.first.id)
        self.assertEqual(state.next_encounter_id, self.first.id)
        self.assertEqual(await self._notified(), [])

    async def test_the_controls_need_cast_control(self) -> None:
        for permissions in ((), ("match.read",), ("cast.style",)):
            request = self._request(permissions=permissions, scene="match")
            for call in (
                rpc.cast_update(self.session, self.redis, request),
                rpc.cast_control(self.session, self.redis, request),
            ):
                with self.assertRaises(HTTPException) as ctx:
                    await call
                self.assertEqual(ctx.exception.status_code, 403)
        with self.assertRaises(MissingIdentityError):
            await rpc.cast_update(
                self.session, self.redis, {"workspace_id": str(self.ws.id), "payload": {"scene": "match"}}
            )
        self.assertIsNone(await CastRepository().get_for_workspace(self.session, self.ws.id))

    async def test_a_workspace_seeded_before_the_role_existed_gets_it(self) -> None:
        roles = await ensure_workspace_system_roles(self.session, self.ws.id)
        await self.session.delete(roles["caster"])
        await self.session.flush()

        caster = (await ensure_workspace_system_roles(self.session, self.ws.id))["caster"]

        granted = await self.session.scalars(
            sa.select(models.Permission.name)
            .join(role_permissions, role_permissions.c.permission_id == models.Permission.id)
            .where(role_permissions.c.role_id == caster.id)
        )
        request = self._request(permissions=tuple(granted.all()), scene="match")
        self.assertEqual((await rpc.cast_update(self.session, self.redis, request)).scene, "match")

    async def test_touch_announces_a_running_broadcast_only(self) -> None:
        await cast_service.touch(self.session, self.ws.id)
        self.assertEqual(self.emitted, [])
        self.assertIsNone(await CastRepository().get_for_workspace(self.session, self.ws.id))

        await self._patch(tournament_id=self.cup.id)
        await cast_service.touch(self.session, self.ws.id)
        self.assertEqual([event.payload["revision"] for _, event in self.emitted], [1, 2])

    async def test_obs_set_up_before_the_first_tournament_counts_once_the_panel_was_opened(self) -> None:
        await self._report()
        self.assertIsNone((await rpc.cast_control(self.session, self.redis, self._request())).obs)
        await self._report()
        self.assertIsNotNone((await rpc.cast_control(self.session, self.redis, self._request())).obs)

    async def test_a_switched_off_workspace_publishes_nothing(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        casts = CastRepository()
        self.assertIsNotNone(await casts.public_picks(self.session, self.cup.id))
        self.emitted.clear()
        self.ws.is_active = False
        await self.session.flush()

        await cast_service.touch(self.session, self.ws.id)
        await self._report()

        self.assertEqual((self.emitted, await self.redis.keys("*")), ([], []))
        self.assertIsNone(await casts.public_picks(self.session, self.cup.id))

    async def test_a_flood_of_obs_reports_is_cut_off_until_the_next_window(self) -> None:
        await self._patch(scene="match")
        self.emitted.clear()
        now = datetime(2026, 12, 24, 18, 0, tzinfo=UTC)
        with patch.object(cast_module, "datetime", wraps=datetime) as clock:
            clock.now.return_value = now
            for turn in range(REPORT_LIMIT + 5):
                await self._report(streaming=turn % 2 == 0)
            self.assertEqual(len(self.emitted), REPORT_LIMIT)
            stored = await self.redis.get(obs_key(self.ws.id))
            await self._report(level=1)
            self.assertEqual(await self.redis.get(obs_key(self.ws.id)), stored)

            # The dropped report was not stored, so it is still news afterwards.
            clock.now.return_value = now + timedelta(seconds=REPORT_WINDOW_SECONDS)
            await self._report(level=1)
        self.assertEqual((len(self.emitted), self.emitted[-1][1].payload["level"]), (REPORT_LIMIT + 1, 1))
        for key in await self.redis.keys(f"{obs_key(self.ws.id)}:*"):
            self.assertTrue(0 < await self.redis.ttl(key) <= REPORT_WINDOW_SECONDS)

    async def test_events_reach_redis_after_the_commit_and_never_after_a_rollback(self) -> None:
        """Through the session's real hooks; only the Redis publish itself is faked."""
        style = CastStyle(workspace_id=self.ws.id, name="own", document={}, revision=4)
        await self._add(style)
        await self._add(CastTournamentStyle(tournament_id=self.cup.id, style_id=style.id))
        await self.session.commit()
        # A rollback expires every loaded row, so nothing below may read one.
        workspace_id, style_id = self.ws.id, style.id
        published: list[tuple[str, str, dict[str, Any]]] = []

        async def publish(_url: str, *, topic: str, envelope: Any) -> None:
            published.append((topic, envelope.event_type, envelope.data))

        async def drain() -> list[tuple[str, str, dict[str, Any]]]:
            await asyncio.gather(*realtime_emit._background_tasks)
            events, published[:] = list(published), []
            return events

        await drain()
        topic = f"workspace:{workspace_id}:cast"
        with (
            patch.object(realtime_emit, "_redis_url", "redis://faked"),
            patch.object(realtime_emit, "publish_event_to_redis_url", publish),
        ):
            await self._patch(tournament_id=self.cup.id)
            ((where, kind, state),) = await drain()
            self.assertEqual((where, kind), (topic, "cast.updated"))
            self.assertEqual(
                (state["revision"], state["style_id"], state["style_revision"]), (1, style_id, style.revision)
            )

            await self._report()
            ((where, kind, seen),) = await drain()
            self.assertEqual((where, kind, seen["scene"]), (topic, "cast.obs", "match"))

            await cast_service.touch(self.session, workspace_id)
            self.assertEqual(await drain(), [])
            await self.session.commit()
            ((_, _, state),) = await drain()
            self.assertEqual(state["revision"], 2)

            request = self._request(scene="pause")
            with patch.object(self.session, "commit", AsyncMock(side_effect=ConnectionError)):
                with self.assertRaises(ConnectionError):
                    await rpc.cast_update(self.session, self.redis, request)
            await self.session.rollback()
            # Not merely late: the next commit of the same session does not carry it either.
            await self.session.commit()
            self.assertEqual(await drain(), [])

    async def test_obs_is_announced_only_when_something_changed(self) -> None:
        report = self._report
        await report()  # nobody runs a broadcast here
        self.assertEqual((await self.redis.keys("*"), self.emitted), ([], []))

        await self._patch(scene="match")
        self.emitted.clear()
        await report()
        await report()
        self.assertEqual([event.event_type for _, event in self.emitted], ["cast.obs"])
        await report(streaming=True)
        self.assertEqual([event.payload["streaming"] for _, event in self.emitted], [False, True])
        self.assertGreater(await self.redis.ttl(obs_key(self.ws.id)), 0)

        control = await rpc.cast_control(self.session, self.redis, self._request())
        self.assertEqual((control.obs.scene, control.obs.streaming, control.state.scene), ("match", True, "match"))
        await self.redis.delete(obs_key(self.ws.id))
        self.assertIsNone((await rpc.cast_control(self.session, self.redis, self._request())).obs)
        rows = await self.session.scalar(
            sa.select(sa.func.count()).select_from(CastState).where(CastState.workspace_id == self.ws.id)
        )
        self.assertEqual(rows, 1)

    async def test_the_caster_who_makes_the_lobby_reads_whom_to_invite(self) -> None:
        async def players() -> list[tuple[int, str, str | None]]:
            control = await rpc.cast_control(self.session, self.redis, self._request())
            return [(player.team_id, player.name, player.battletag) for player in control.players]

        accounts = {
            "in": [("Smurf#1", False, False), ("Proven#2", False, True), ("main", True, False)],
            "out": [("Typed#3", False, False)],
        }
        roster = list(
            await self.session.scalars(
                sa.select(models.Player).where(models.Player.team_id == self.alpha.id).order_by(models.Player.id)
            )
        )
        for player in roster:
            member = await self.session.get(models.WorkspaceMember, player.workspace_member_id)
            await self._add(
                *(
                    models.SocialAccount(
                        user_id=member.player_id,
                        provider="battlenet",
                        username=tag,
                        is_primary=main,
                        is_verified=proven,
                    )
                    for tag, main, proven in accounts[player.name]
                )
            )
        await self._patch(tournament_id=self.cup.id, next_encounter_id=self.first.id)
        self.assertEqual(await players(), [])

        self.assertTrue((await self._patch(caster_hosts=True)).caster_hosts)
        alpha, bravo = self.alpha.id, self.bravo.id
        both = [(alpha, "in", "Proven#2"), (alpha, "out", None), (bravo, "in", None), (bravo, "out", None)]
        self.assertEqual(await players(), both)

        # A substitute takes the place of the one he replaced. The match on air goes before the next one.
        roster[0].is_substitution, roster[0].related_player_id = True, roster[1].id
        await self.session.flush()
        await self._patch(encounter_id=self.second.id)
        self.assertEqual(await players(), [*both[2:], both[0]])

        self.cup.is_hidden = True
        await self.session.flush()
        self.assertEqual(await players(), [])
        self.cup.is_hidden = False
        other = await self._tournament("other")
        self.assertTrue((await self._patch(tournament_id=other.id)).caster_hosts)

    async def _crew_member(self, name: str, role: str, *, player: str | None = None, **columns: Any) -> int:
        """An account with a workspace role, and with a player when ``player`` names one."""
        account = AuthUser(email=f"{name}-{self.tag}@example.com", username=f"{name}-{self.tag}", **columns)
        await self._add(account)
        if player is not None:
            await self._add(
                models.User(name=f"{player}-{self.tag}", auth_user_id=account.id, avatar_url=f"https://a.test/{name}")
            )
        await assign_workspace_system_role(self.session, user_id=account.id, workspace_id=self.ws.id, role_name=role)
        return account.id

    async def test_the_crew_is_whoever_may_run_the_broadcast(self) -> None:
        caster = await self._crew_member("z", "caster", player="Anna")
        owner = await self._crew_member("bob", "owner")
        admin = await self._crew_member("carl", "admin")
        await self._crew_member("viewer", "player")
        await self._crew_member("gone", "caster", is_active=False)

        control = await rpc.cast_control(self.session, self.redis, self._request())

        self.assertEqual(
            [member.model_dump() for member in control.crew],
            [
                {"user_id": caster, "name": f"Anna-{self.tag}", "avatar_url": "https://a.test/z"},
                {"user_id": owner, "name": f"bob-{self.tag}", "avatar_url": None},
                {"user_id": admin, "name": f"carl-{self.tag}", "avatar_url": None},
            ],
        )

    async def test_the_casters_stay_until_the_caster_changes_them(self) -> None:
        anna = await self._crew_member("anna", "caster", player="Anna")
        viewer = await self._crew_member("viewer", "player")
        both = [
            {"name": "Guest", "avatar_url": None},
            {"name": f"Anna-{self.tag}", "avatar_url": "https://a.test/anna"},
        ]
        await self._patch(casters=[{"name": " Guest "}, {"user_id": anna}])
        await self._refused(422, "cast_caster_unknown", casters=[{"name": "x"}, {"user_id": viewer}])

        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        self.cup.is_hidden = True
        await self.session.flush()
        self.assertEqual([caster.model_dump() for caster in (await self._public()).casters], both)
        self.assertEqual(self.emitted[-1][1].payload["casters"], both)

        # Another picture on the account, and the panel sends the name alone: the one on air stays.
        kept = await self._patch(casters=[{"name": f"Anna-{self.tag}"}, {"name": "Newcomer"}])
        self.assertEqual(
            [caster.model_dump() for caster in kept.casters], [both[1], {"name": "Newcomer", "avatar_url": None}]
        )
        # A guest of the same name beside the account is somebody else.
        namesakes = await self._patch(casters=[{"user_id": anna}, {"name": f"Anna-{self.tag}"}])
        self.assertEqual([caster.avatar_url for caster in namesakes.casters], ["https://a.test/anna", None])

        for nobody in (None, []):
            await self._patch(casters=[{"name": "Guest"}])
            self.assertEqual((await self._patch(casters=nobody)).casters, [])

        for wrong in ({}, {"user_id": anna, "name": "x"}, {"name": " "}, {"name": "x" * 41}):
            with self.subTest(wrong), self.assertRaises(ValidationError):
                await self._patch(casters=[wrong])
        with self.assertRaises(ValidationError):
            await self._patch(casters=[{"name": "x"}] * 5)

    async def test_the_clock_runs_to_a_moment_of_the_next_day_at_most(self) -> None:
        now = datetime.now(UTC)
        start = now + timedelta(hours=23)
        state = await self._patch(scene="soon", pause_until=start.isoformat())
        self.assertEqual((state.scene, state.pause_until), ("soon", start))
        for wrong in (now - timedelta(seconds=1), now + timedelta(hours=25)):
            await self._refused(422, "cast_pause_until", pause_until=wrong.isoformat())
        for payload in (
            {"pause_until": start.isoformat(), "pause_minutes": 5},
            {"pause_until": start.replace(tzinfo=None).isoformat()},
        ):
            with self.subTest(payload), self.assertRaises(ValidationError):
                await self._patch(**payload)
        self.assertIsNone((await self._patch(pause_until=None)).pause_until)

    async def test_a_tournament_in_a_theme_has_no_style(self) -> None:
        await self._add(CastTournamentStyle(tournament_id=self.cup.id, theme="arena"))
        state = await self._patch(tournament_id=self.cup.id)
        self.assertEqual((state.theme, state.style_id, state.style_revision), ("arena", None, None))

    async def test_the_matches_shown_are_listed_once_in_their_order(self) -> None:
        async def aired() -> list[int]:
            return (await rpc.cast_control(self.session, self.redis, self._request())).aired

        self.assertEqual(await aired(), [])
        await self._patch(tournament_id=self.cup.id)
        for encounter in (self.second, self.first, self.second):
            await self._patch(encounter_id=encounter.id)
        self.assertEqual(await aired(), [self.second.id, self.first.id])
        other = await self._tournament("other")
        await self._patch(tournament_id=other.id)
        self.assertEqual(await aired(), [])

    async def test_a_plate_is_about_a_team_on_air_and_goes_by_itself(self) -> None:
        third = await self._team(self.cup, "Third")
        await self._patch(tournament_id=self.cup.id)
        await self._refused(422, "cast_banner_team", banner={"title": "x", "team_id": self.alpha.id})
        await self._patch(encounter_id=self.first.id)
        await self._refused(422, "cast_banner_team", banner={"title": "x", "team_id": third.id})

        state = await self._patch(banner={"title": " 5 wins in a row ", "team_id": self.alpha.id})
        plate = state.banner
        self.assertEqual((plate.id, plate.title, plate.kills), (state.revision, "5 wins in a row", None))
        self.assertEqual(plate.until - state.server_time < timedelta(seconds=10), True)
        self.assertIsNone((await self._patch(banner=None)).banner)

        await self._patch(banner={"title": "x"})
        self.cup.is_hidden = True
        await self.session.flush()
        self.assertIsNone((await self._public()).banner)
        self.cup.is_hidden = False
        await self.session.flush()
        self.assertIsNotNone((await self._public()).banner)
        with patch.object(cast_module, "datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime.now(UTC) + timedelta(seconds=10)
            self.assertIsNone((await self._public()).banner)
        other = await self._tournament("other")
        self.assertIsNone((await self._patch(tournament_id=other.id)).banner)

    async def test_a_moment_is_of_the_match_on_air(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        first = await self._patch(moment={"encounter_id": self.first.id})
        second = await self._patch(moment={"encounter_id": self.first.id})
        self.assertEqual((first.replay_command, second.replay_command), (1, 2))
        await self._refused(409, "cast_match_changed", moment={"encounter_id": self.second.id})
        kinds = await self.session.scalars(
            sa.select(CastMoment.kind).where(CastMoment.encounter_id.in_([self.first.id, self.second.id]))
        )
        self.assertEqual(kinds.all(), ["caster", "caster"])

    async def test_the_log_on_air_knows_since_when_obs_is_live(self) -> None:
        async def starts() -> list[datetime | None]:
            rows = await self.session.scalars(
                sa.select(CastMatch.broadcast_started_at)
                .where(CastMatch.workspace_id == self.ws.id)
                .order_by(CastMatch.id)
            )
            return list(rows)

        live = datetime(2026, 12, 24, 18, 0, tzinfo=UTC)
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        await self._report()
        self.assertEqual(await starts(), [None])
        with patch.object(cast_module, "datetime", wraps=datetime) as clock:
            clock.now.return_value = live
            await self._report(streaming=True)
            clock.now.return_value = live + timedelta(seconds=30)
            await self._report(streaming=True)
        self.assertEqual(await starts(), [live])
        self.assertTrue(0 < await self.redis.ttl(broadcast_key(self.ws.id)) <= OBS_TTL_SECONDS)

        await self._patch(encounter_id=self.second.id)
        self.assertEqual(await starts(), [live, live])
        await self._report(streaming=False)
        await self._patch(encounter_id=self.first.id)
        self.assertEqual(await starts(), [live, live, None])
