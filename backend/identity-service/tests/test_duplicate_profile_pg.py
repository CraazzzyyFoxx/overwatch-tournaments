"""Somebody proves a BattleTag that another profile carries typed in: who is asked, and what a "yes" does.

Real Postgres: who is asked is one query over handles, rosters and visibility, and "once" is a unique index.
"""

import asyncio
import sys
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from loguru import logger

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from shared import models  # noqa: E402
from shared.testing import real_db_sessionmaker  # noqa: E402
from src import schemas  # noqa: E402
from src.rpc import players as players_rpc  # noqa: E402
from src.services import oauth_accounts as oauth_accounts_module  # noqa: E402
from src.services.oauth_accounts import oauth_accounts  # noqa: E402
from tests._fakes import handler, make_oauth_info  # noqa: E402

TOKEN = {"access_token": "access"}
ASKED, REQUESTED = "profile.duplicate", "profile.merge_requested"
MARCH = datetime(2025, 3, 1, tzinfo=UTC)


class _World:
    """One test's people and tournaments, under a tag of its own; everything is deleted afterwards."""

    def __init__(self, maker: Any) -> None:
        self.maker = maker
        self.tag = uuid.uuid4().hex[:8]
        self.battle_tag = f"{self.tag}#2145"
        self.accounts: set[int] = set()
        self.players: set[int] = set()
        self.workspaces: list[int] = []

    async def account(self, name: str, **columns: Any) -> models.AuthUser:
        async with self.maker() as session:
            account = models.AuthUser(email=f"{self.tag}-{name}@example.test", username=f"{self.tag}-{name}", **columns)
            session.add(account)
            await session.commit()
            self.accounts.add(account.id)
            return account

    async def player(
        self, name: str, *, owned: bool = False, battle_tag: str | None = None, verified: bool = False
    ) -> models.User:
        """A player, with a sign-in account behind it when ``owned`` and a Battle.net handle when given one."""
        account = await self.account(name) if owned else None
        async with self.maker() as session:
            player = models.User(name=f"{self.tag}-{name}", auth_user_id=account.id if account else None)
            session.add(player)
            await session.flush()
            if battle_tag is not None:
                session.add(
                    models.SocialAccount(
                        user_id=player.id,
                        provider="battlenet",
                        username=battle_tag,
                        username_normalized=battle_tag.casefold(),
                        is_verified=verified,
                    )
                )
            await session.commit()
            self.players.add(player.id)
            return player

    async def played(self, *players: models.User, hidden: bool = False, start: datetime = MARCH) -> None:
        """A tournament, in a community of its own, with these players on one team; ``hidden`` hides the community."""
        async with self.maker() as session:
            slug = f"{self.tag}-{len(self.workspaces)}"
            workspace = models.Workspace(slug=slug, name=slug, is_hidden=hidden)
            session.add(workspace)
            await session.flush()
            self.workspaces.append(workspace.id)
            tournament = models.Tournament(workspace_id=workspace.id, name=slug, slug=slug, start_date=start)
            session.add(tournament)
            await session.flush()
            team = models.Team(tournament_id=tournament.id, name="T", balancer_name="T")
            session.add(team)
            for player in players:
                member = models.WorkspaceMember(workspace_id=workspace.id, player_id=player.id)
                session.add(member)
                await session.flush()
                session.add(
                    models.Player(name="P", tournament_id=tournament.id, workspace_member_id=member.id, team_id=team.id)
                )
            await session.commit()

    def _identity(self) -> schemas.OAuthUserInfo:
        return make_oauth_info(
            provider="battlenet",
            provider_user_id=f"bnet-{self.tag}",
            username=self.battle_tag,
            display_name=self.tag,
            email=None,
            raw_data={"battletag": self.battle_tag},
        )

    async def sign_in(self) -> models.AuthUser:
        async with self.maker() as session:
            account = await oauth_accounts.find_or_create_user(session, self._identity(), TOKEN)
            self.accounts.add(account.id)
            own = await session.scalar(sa.select(models.User.id).where(models.User.auth_user_id == account.id))
            self.players.add(own)
            return account

    async def link(self, player: models.User) -> None:
        async with self.maker() as session:
            account = await session.get(models.AuthUser, player.auth_user_id)
            await oauth_accounts.link_to_user(session, account, self._identity(), TOKEN)

    async def told(self, kind: str) -> list[tuple[int, dict]]:
        """``(account, payload)`` of the rows of this kind that this test's accounts got."""
        row = models.Notification
        async with self.maker() as session:
            rows = await session.execute(
                sa.select(row.recipient_auth_user_id, row.payload_json)
                .where(row.kind == kind, row.recipient_auth_user_id.in_(self.accounts))
                .order_by(row.id)
            )
            return [(account, payload) for account, payload in rows]

    async def clean(self) -> None:
        async with self.maker() as session:
            row, outbox = models.Notification, models.EventOutbox
            ids = await session.scalars(
                sa.delete(row)
                .where(sa.or_(row.recipient_auth_user_id.in_(self.accounts), row.actor_auth_user_id.in_(self.accounts)))
                .returning(row.id)
            )
            await session.execute(
                sa.delete(outbox).where(
                    outbox.routing_key == "notification.created",
                    outbox.payload_json["notification_id"].as_string().in_([str(row_id) for row_id in ids]),
                )
            )
            await session.execute(sa.delete(models.Workspace).where(models.Workspace.id.in_(self.workspaces)))
            await session.execute(sa.delete(models.User).where(models.User.id.in_(self.players)))
            await session.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_(self.accounts)))
            await session.commit()


@asynccontextmanager
async def _world() -> AsyncIterator[_World]:
    async with real_db_sessionmaker() as maker:
        world = _World(maker)
        try:
            yield world
        finally:
            await world.clean()


def test_a_first_sign_in_asks_about_the_other_profile_once() -> None:
    async def scenario() -> None:
        async with _world() as world:
            # Spelled differently there, and signed in to by somebody.
            other = await world.player("old", owned=True, battle_tag=world.battle_tag.upper())
            await world.played(other)
            await world.played(other, start=MARCH - timedelta(days=30))
            await world.played(other, hidden=True, start=MARCH + timedelta(days=30))

            account = await world.sign_in()

            question = {
                "player_id": other.id,
                "player_name": other.name,
                "battle_tag": world.battle_tag,
                # The hidden one is neither counted nor dated.
                "tournaments": 2,
                "last_played": "2025-03-01",
            }
            assert await world.told(ASKED) == [(account.id, question)]

            await world.sign_in()
            assert len(await world.told(ASKED)) == 1

    asyncio.run(scenario())


def test_an_explicit_link_asks_about_a_profile_nobody_signs_in_to() -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)

            await world.link(me)

            assert [(account, row["player_id"]) for account, row in await world.told(ASKED)] == [
                (me.auth_user_id, other.id)
            ]

    asyncio.run(scenario())


@pytest.mark.parametrize("why", ["met", "met_hidden", "only_hidden", "not_started", "never_played", "verified"])
def test_nobody_is_asked_about_a_profile_that_is_not_theirs_or_not_theirs_to_know(why: str) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag, verified=why == "verified")
            if why == "only_hidden":
                await world.played(other, hidden=True)
            elif why == "not_started":
                await world.played(other, start=datetime.now(UTC) + timedelta(days=3))
            elif why != "never_played":
                await world.played(other)
            if why in ("met", "met_hidden"):
                await world.played(me, other, hidden=why == "met_hidden")

            await world.link(me)

            assert await world.told(ASKED) == []

    asyncio.run(scenario())


def test_a_failure_to_ask_is_logged_and_does_not_touch_the_sign_in(monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken(session: Any, **_: Any) -> None:
        await session.execute(sa.text("SELECT 1 / 0"))

    monkeypatch.setattr(oauth_accounts_module, "notify_users", broken)
    logged: list[str] = []
    sink = logger.add(logged.append, level="ERROR", format="{message}")

    async def scenario() -> None:
        async with _world() as world:
            other = await world.player("old", owned=True, battle_tag=world.battle_tag)
            await world.played(other)

            account = await world.sign_in()

            # Read outside its session: an expired account would raise here, as it would in the sign-in.
            assert account.is_active
            async with world.maker() as session:
                proven = await session.scalar(
                    sa.select(models.SocialAccount.is_verified)
                    .join(models.User, models.User.id == models.SocialAccount.user_id)
                    .where(models.User.auth_user_id == account.id)
                )
            assert proven is True

    try:
        asyncio.run(scenario())
    finally:
        logger.remove(sink)
    assert any("duplicate profile" in line for line in logged)


def test_a_yes_tells_the_superusers_once_and_any_other_player_is_not_found(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)
            stranger = await world.player("stranger", battle_tag=f"{world.tag}#9999")
            await world.played(stranger)
            admins = [await world.account(f"admin{n}", is_superuser=True) for n in range(2)]
            await world.account("retired", is_superuser=True, is_active=False)

            async def resolve(session: Any, _token: str) -> models.AuthUser:
                return await session.get(models.AuthUser, me.auth_user_id)

            monkeypatch.setattr(players_rpc.c.db, "async_session_maker", world.maker)
            monkeypatch.setattr(players_rpc.c.token_validation, "resolve_active_user", resolve)
            request_merge = handler(players_rpc, "rpc.identity.player.request_merge")

            async def ask(player_id: int, **credential: str) -> dict:
                return await request_merge({"player_id": str(player_id), **credential}, None)

            # Before the tag is proven the very same player is as unknown as one that does not exist.
            refusals = [await ask(other.id, access_token="t")]
            await world.link(me)
            refusals += [await ask(player_id, access_token="t") for player_id in (stranger.id, me.id, 2**70)]
            assert [reply["error"]["code"] for reply in refusals] == ["not_found"] * 4
            assert len({reply["error"]["message"] for reply in refusals}) == 1
            assert (await ask(other.id))["error"]["code"] == "forbidden"
            assert await world.told(REQUESTED) == []

            for _ in range(2):
                assert (await ask(other.id, access_token="t"))["ok"] is True

            request = {
                "player_id": me.id,
                "player_name": me.name,
                "other_player_id": other.id,
                "other_player_name": other.name,
                "battle_tag": world.battle_tag,
            }
            assert sorted(await world.told(REQUESTED), key=lambda row: row[0]) == [
                (admin.id, request) for admin in admins
            ]

    asyncio.run(scenario())
