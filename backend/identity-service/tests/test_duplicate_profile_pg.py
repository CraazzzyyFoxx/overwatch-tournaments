"""Somebody proves a BattleTag that another profile carries typed in: who is asked, and what a "yes" does.

Real Postgres: who is asked is one query over handles, rosters and visibility, and "once" is a unique index.
"""

import asyncio
import sys
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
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
ASKED, CONFIRM, REQUESTED = "profile.duplicate", "profile.merge_confirm", "profile.merge_requested"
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

    def _identity(
        self, battle_tag: str | None = None, subject: str = "1", avatar_url: str | None = None
    ) -> schemas.OAuthUserInfo:
        battle_tag = battle_tag or self.battle_tag
        return make_oauth_info(
            provider="battlenet",
            provider_user_id=f"bnet-{self.tag}-{subject}",
            username=battle_tag,
            display_name=self.tag,
            email=None,
            avatar_url=avatar_url,
            raw_data={"battletag": battle_tag},
        )

    async def sign_in(self, avatar_url: str | None = None) -> models.AuthUser:
        async with self.maker() as session:
            account = await oauth_accounts.find_or_create_user(session, self._identity(avatar_url=avatar_url), TOKEN)
            self.accounts.add(account.id)
            own = await session.scalar(sa.select(models.User.id).where(models.User.auth_user_id == account.id))
            self.players.add(own)
            return account

    async def link(
        self,
        player: models.User,
        battle_tag: str | None = None,
        *,
        subject: str = "1",
        avatar_url: str | None = None,
    ) -> None:
        """``subject`` is the Battle.net account; it keeps its connection when its BattleTag changes."""
        async with self.maker() as session:
            account = await session.get(models.AuthUser, player.auth_user_id)
            await oauth_accounts.link_to_user(session, account, self._identity(battle_tag, subject, avatar_url), TOKEN)

    async def hand_over(self, player: models.User, to: models.AuthUser) -> None:
        async with self.maker() as session:
            await session.execute(sa.update(models.User).where(models.User.id == player.id).values(auth_user_id=to.id))
            await session.commit()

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

    async def question(self, account_id: int) -> int:
        """The newest ``profile.merge_confirm`` this account got."""
        row = models.Notification
        async with self.maker() as session:
            return await session.scalar(
                sa.select(sa.func.max(row.id)).where(row.kind == CONFIRM, row.recipient_auth_user_id == account_id)
            )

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


def test_a_lookup_that_hangs_is_cut_off_and_does_not_hold_the_sign_in(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(oauth_accounts_module, "ASK_DEADLINE_SECONDS", 0.2)
    logged: list[str] = []
    sink = logger.add(logged.append, level="ERROR", format="{message}")

    async def scenario() -> None:
        async with _world() as world:

            async def hanging(session: Any, **_: Any) -> None:
                await session.execute(sa.text(f"SELECT pg_sleep(20) /* {world.tag} */"))

            monkeypatch.setattr(oauth_accounts.socials, "unproven_twins", hanging)

            async with asyncio.timeout(10):
                account = await world.sign_in()

            assert account.is_active
            async with world.maker() as session:
                left = await session.scalar(
                    sa.text(
                        "SELECT count(*) FROM pg_stat_activity WHERE query LIKE :query AND pid <> pg_backend_pid()"
                    ),
                    {"query": f"%pg_sleep(20) /* {world.tag}%"},
                )
            assert left == 0, "the cut-off session kept its connection"

    try:
        asyncio.run(scenario())
    finally:
        logger.remove(sink)
    assert any("duplicate profile" in line for line in logged)


def _yes(world: _World, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Awaitable[dict]]:
    """``say(account id, player id)``: the endpoint as that account calls it; ``None`` is an anonymous caller."""

    async def resolve(session: Any, token: str) -> models.AuthUser:
        return await session.get(models.AuthUser, int(token))

    monkeypatch.setattr(players_rpc.c.db, "async_session_maker", world.maker)
    monkeypatch.setattr(players_rpc.c.token_validation, "resolve_active_user", resolve)
    request_merge = handler(players_rpc, "rpc.identity.player.request_merge")

    async def say(account_id: int | None, player_id: int, question_id: int | str = "") -> dict:
        credential = {} if account_id is None else {"access_token": str(account_id)}
        return await request_merge({"player_id": str(player_id), "question_id": str(question_id), **credential}, None)

    return say


REFUSED = {
    "code": "not_found",
    "message": "This question no longer applies.",
    "details": {"fields": [{"field": None, "msg": "This question no longer applies.", "code": "merge_question_void"}]},
}


def _refused(reply: dict) -> bool:
    return not reply["ok"] and {key: reply["error"][key] for key in REFUSED} == REFUSED


def test_a_yes_about_a_profile_without_a_sign_in_tells_the_superusers_once(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)
            stranger = await world.player("stranger", battle_tag=f"{world.tag}#9999")
            await world.played(stranger)
            admins = [await world.account(f"admin{n}", is_superuser=True) for n in range(2)]
            await world.account("retired", is_superuser=True, is_active=False)
            say = _yes(world, monkeypatch)

            # Before the tag is proven the very same player is as unknown as one that does not exist.
            assert _refused(await say(me.auth_user_id, other.id))
            await world.link(me)
            for player_id in (stranger.id, me.id, 2**70):
                assert _refused(await say(me.auth_user_id, player_id))
            assert (await say(None, other.id))["error"]["code"] == "forbidden"
            assert await world.told(REQUESTED) == []

            for _ in range(2):
                reply = await say(me.auth_user_id, other.id)
                assert reply["data"] == {"needs_confirmation": False}

            request = {
                "player_id": me.id,
                "player_name": me.name,
                "other_player_id": other.id,
                "other_player_name": other.name,
                "battle_tag": world.battle_tag,
                "confirmed_by_both": False,
                "auth_user_id": me.auth_user_id,
            }
            assert sorted(await world.told(REQUESTED), key=lambda row: row[0]) == [
                (admin.id, request) for admin in admins
            ]
            assert await world.told(CONFIRM) == []

    asyncio.run(scenario())


def test_a_profile_with_its_own_sign_in_has_to_agree_before_the_superusers_hear(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", owned=True, battle_tag=world.battle_tag)
            await world.played(other)
            third = await world.player("third", owned=True)
            admin = await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)

            # Nobody asked it yet: there is nothing to confirm.
            assert _refused(await say(other.auth_user_id, me.id))

            replies = await asyncio.gather(*(say(me.auth_user_id, other.id) for _ in range(2)))
            assert [reply["data"] for reply in replies] == [{"needs_confirmation": True}] * 2
            question = {"player_id": me.id, "player_name": me.name, "battle_tag": world.battle_tag}
            assert await world.told(CONFIRM) == [(other.auth_user_id, question)]
            assert await world.told(REQUESTED) == []

            # A third account is no side of this pair, whichever of the two it names.
            asked = await world.question(other.auth_user_id)
            for player in (me, other):
                assert _refused(await say(third.auth_user_id, player.id))
                assert _refused(await say(third.auth_user_id, player.id, asked))
            # Nor is the one who asked, and a yes that names no question, or another one, is none to this.
            assert _refused(await say(me.auth_user_id, other.id, asked))
            for question_id in ("", asked + 10**6, 2**70):
                assert _refused(await say(other.auth_user_id, me.id, question_id))
            assert await world.told(REQUESTED) == []

            replies = await asyncio.gather(*(say(other.auth_user_id, me.id, asked) for _ in range(2)))
            assert [reply["data"] for reply in replies] == [{"needs_confirmation": False}] * 2
            request = {
                "player_id": me.id,
                "player_name": me.name,
                "other_player_id": other.id,
                "other_player_name": other.name,
                "battle_tag": world.battle_tag,
                "confirmed_by_both": True,
                "auth_user_id": me.auth_user_id,
                "other_auth_user_id": other.auth_user_id,
            }
            assert await world.told(REQUESTED) == [(admin.id, request)]

    asyncio.run(scenario())


@pytest.mark.parametrize("why", ["met", "disconnected", "verified"])
def test_a_confirmation_is_refused_once_the_two_no_longer_match(why: str, monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", owned=True, battle_tag=world.battle_tag)
            await world.played(other)
            await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)
            assert (await say(me.auth_user_id, other.id))["data"] == {"needs_confirmation": True}

            if why == "met":
                await world.played(me, other)
            else:
                async with world.maker() as session:
                    connection, handle = models.OAuthConnection, models.SocialAccount
                    await session.execute(
                        sa.delete(connection).where(connection.auth_user_id == me.auth_user_id)
                        if why == "disconnected"
                        else sa.update(handle).where(handle.user_id == other.id).values(is_verified=True)
                    )
                    await session.commit()

            assert _refused(await say(other.auth_user_id, me.id, await world.question(other.auth_user_id)))
            assert await world.told(REQUESTED) == []

    asyncio.run(scenario())


def test_two_who_ask_each_other_still_confirm_to_the_account_that_asked(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            first_tag, second_tag = world.battle_tag, f"{world.tag}#7777"
            first = await world.player("first", owned=True, battle_tag=second_tag)
            second = await world.player("second", owned=True, battle_tag=first_tag)
            await world.played(first)
            await world.played(second)
            await world.account("admin", is_superuser=True)
            await world.link(first, first_tag)
            await world.link(second, second_tag, subject="2")
            say = _yes(world, monkeypatch)
            replies = await asyncio.gather(say(first.auth_user_id, second.id), say(second.auth_user_id, first.id))

            # Each said yes about a profile, neither to the account behind it.
            assert [reply["data"] for reply in replies] == [{"needs_confirmation": True}] * 2
            assert await world.told(REQUESTED) == []
            for account_id, player_id in ((first.auth_user_id, second.id), (second.auth_user_id, first.id)):
                reply = await say(account_id, player_id, await world.question(account_id))
                assert reply["data"] == {"needs_confirmation": False}
            assert [request["confirmed_by_both"] for _, request in await world.told(REQUESTED)] == [True]

    asyncio.run(scenario())


def test_a_yes_works_after_the_battle_tag_was_renamed_and_linked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            renamed = f"{world.tag}#7777"
            other = await world.player("old", battle_tag=renamed)
            await world.played(other)
            await world.account("admin", is_superuser=True)

            await world.link(me)
            assert await world.told(ASKED) == []
            await world.link(me, renamed)

            assert [row["battle_tag"] for _, row in await world.told(ASKED)] == [renamed]
            reply = await _yes(world, monkeypatch)(me.auth_user_id, other.id)
            assert reply["data"] == {"needs_confirmation": False}
            assert [row["battle_tag"] for _, row in await world.told(REQUESTED)] == [renamed]

    asyncio.run(scenario())


def test_a_new_provider_avatar_follows_a_link_repeated_and_the_sign_in_after_it() -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)

            async def avatar(url: str | None = None) -> str | None:
                """The player's avatar, after putting ``url`` there when given one."""
                async with world.maker() as session:
                    player = await session.get(models.User, me.id)
                    player.avatar_url = url or player.avatar_url
                    await session.commit()
                    return player.avatar_url

            await world.link(me, avatar_url="https://bnet/1")
            await avatar("https://bnet/1")

            await world.link(me, avatar_url="https://bnet/2")
            assert await avatar() == "https://bnet/2"
            await world.sign_in("https://bnet/3")
            assert await avatar() == "https://bnet/3"

            await avatar("https://own/upload")
            await world.link(me, avatar_url="https://bnet/4")
            assert await avatar() == "https://own/upload"

    asyncio.run(scenario())


def _accounts(told: list[tuple[int, dict]]) -> list[tuple[int, int | None]]:
    return [(row["auth_user_id"], row.get("other_auth_user_id")) for _, row in told]


def test_a_profile_claimed_since_the_request_needs_its_owners_own_yes(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)
            await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)
            assert (await say(me.auth_user_id, other.id))["data"] == {"needs_confirmation": False}

            owner = await world.account("owner")
            await world.hand_over(other, owner)
            for _ in range(2):
                assert (await say(me.auth_user_id, other.id))["data"] == {"needs_confirmation": True}
            assert _accounts(await world.told(REQUESTED)) == [(me.auth_user_id, None)]
            for _ in range(2):
                assert (await say(owner.id, me.id, await world.question(owner.id)))["data"] == {
                    "needs_confirmation": False
                }

            assert _accounts(await world.told(REQUESTED)) == [(me.auth_user_id, None), (me.auth_user_id, owner.id)]

    asyncio.run(scenario())


def test_a_confirmation_is_worth_nothing_once_the_asking_player_changed_hands(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", owned=True, battle_tag=world.battle_tag)
            await world.played(other)
            await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)
            assert (await say(me.auth_user_id, other.id))["data"] == {"needs_confirmation": True}

            old_question = await world.question(other.auth_user_id)

            # The next owner proves the same BattleTag, so only the account that asked tells the two apart.
            heir = await world.account("heir")
            await world.hand_over(me, heir)
            async with world.maker() as session:
                connection = models.OAuthConnection
                await session.execute(
                    sa.update(connection).where(connection.auth_user_id == me.auth_user_id).values(auth_user_id=heir.id)
                )
                await session.commit()
            assert _refused(await say(other.auth_user_id, me.id, old_question))
            assert await world.told(REQUESTED) == []

            assert (await say(heir.id, other.id))["data"] == {"needs_confirmation": True}
            assert len(await world.told(CONFIRM)) == 2
            # The heir asked too: the old row is still in the bell, and a yes to it is none to the heir.
            assert _refused(await say(other.auth_user_id, me.id, old_question))
            assert await world.told(REQUESTED) == []
            new_question = await world.question(other.auth_user_id)
            assert (await say(other.auth_user_id, me.id, new_question))["data"] == {"needs_confirmation": False}
            assert _accounts(await world.told(REQUESTED)) == [(heir.id, other.auth_user_id)]

    asyncio.run(scenario())


@pytest.mark.parametrize("first", ["the link", "the answer"])
def test_an_answer_and_a_link_made_at_once_agree_on_whose_the_profile_is(
    first: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)
            owner = await world.account("owner")
            await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)

            if first == "the link":
                async with world.maker() as session:
                    await session.execute(
                        sa.update(models.User).where(models.User.id == other.id).values(auth_user_id=owner.id)
                    )
                    answer = asyncio.create_task(say(me.auth_user_id, other.id))
                    done, _ = await asyncio.wait({answer}, timeout=0.5)
                    assert not done, "the answer did not wait for the link"
                    await session.commit()
                assert (await answer)["data"] == {"needs_confirmation": True}
                assert await world.told(REQUESTED) == []
                assert [account for account, _ in await world.told(CONFIRM)] == [owner.id]
                return

            recipients = players_rpc.players.recipients
            superusers, links = recipients.superuser_auth_user_ids, []

            async def superusers_during_a_link(session: Any) -> list[int]:
                links.append(asyncio.create_task(world.hand_over(other, owner)))
                done, _ = await asyncio.wait(links, timeout=0.5)
                assert not done, "the link did not wait for the answer"
                return await superusers(session)

            # The last read before the approval is written.
            monkeypatch.setattr(recipients, "superuser_auth_user_ids", superusers_during_a_link)
            assert (await say(me.auth_user_id, other.id))["data"] == {"needs_confirmation": False}
            await asyncio.gather(*links)
            assert _accounts(await world.told(REQUESTED)) == [(me.auth_user_id, None)]

    asyncio.run(scenario())


def test_a_caller_who_loses_the_player_while_answering_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async with _world() as world:
            me = await world.player("me", owned=True)
            other = await world.player("old", battle_tag=world.battle_tag)
            await world.played(other)
            await world.account("admin", is_superuser=True)
            await world.link(me)
            say = _yes(world, monkeypatch)

            async with world.maker() as session:
                await session.execute(sa.update(models.User).where(models.User.id == me.id).values(auth_user_id=None))
                answer = asyncio.create_task(say(me.auth_user_id, other.id))
                done, _ = await asyncio.wait({answer}, timeout=0.5)
                assert not done, "the answer did not wait for the unlink"
                await session.commit()
            assert _refused(await answer)
            assert await world.told(REQUESTED) == []

    asyncio.run(scenario())
