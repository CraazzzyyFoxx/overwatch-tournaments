import asyncio
import sys
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from shared import models  # noqa: E402
from shared.models.identity.user import User  # noqa: E402
from shared.testing import real_db_sessionmaker  # noqa: E402
from src import schemas  # noqa: E402
from src.services.oauth_accounts import OAuthAccountService, oauth_accounts  # noqa: E402
from src.services.players import players  # noqa: E402
from tests._fakes import make_oauth_info  # noqa: E402


class _FakeScalarsResult:
    def __init__(self, values) -> None:
        self._values = list(values)

    def all(self):
        return list(self._values)

    def first(self):
        return self._values[0] if self._values else None


class _FakeDedupResult:
    """What a repository sees: ``result.unique().scalars().first()/.all()``."""

    def __init__(self, values) -> None:
        self._values = list(values)

    def unique(self):
        seen = set()
        unique_values = []
        for value in self._values:
            key = getattr(value, "id", id(value))
            if key in seen:
                continue
            seen.add(key)
            unique_values.append(value)
        return _FakeDedupResult(unique_values)

    def scalars(self):
        return _FakeScalarsResult(self._values)


class _FakeSession:
    """Answers each repository query in turn from a canned list of row sets.

    Every lookup the service makes now goes through a repository, and every
    repository read goes through ``execute``, so one flat queue covers them all
    -- and an unexpected extra query fails loudly instead of silently reusing a
    row set meant for something else.
    """

    def __init__(self, results: list[list]) -> None:
        self._results = [list(rows) for rows in results]
        self.added = []
        self.refresh_calls = []
        self.commit_calls = 0
        self.flush_calls = 0

    async def execute(self, stmt):
        if not self._results:
            raise AssertionError("Unexpected execute() call")
        return _FakeDedupResult(self._results.pop(0))

    def add(self, obj) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        self.flush_calls += 1

    async def commit(self) -> None:
        self.commit_calls += 1

    async def refresh(self, obj) -> None:
        self.refresh_calls.append(obj)


def test_find_existing_auth_user_ignores_email_only_match() -> None:
    """Fail-closed (review C1/C2): a matching email must NOT reuse an existing
    account. Reuse is anchored solely on a cryptographically-confirmed
    provider_user_id, so an email-only collision resolves to (None, None) and the
    caller provisions a brand-new user instead of silently taking over the
    account. (Previously an email match logged the caller straight into the
    victim's AuthUser — the core account-takeover primitive.)"""
    session = _FakeSession(
        [
            # _find_player_by_provider_record: provider_user_id subject match → none.
            # NOTE: there is deliberately NO email query anymore.
            [],
            # _find_unowned_player_by_handle: no player carries this handle → none.
            [],
        ]
    )
    oauth_info = schemas.OAuthUserInfo(
        provider=schemas.OAuthProvider.DISCORD,
        provider_user_id="discord-123",
        email="victim@example.com",  # collides with an existing account's email
        username="attacker",
        display_name="Attacker",
        avatar_url="https://cdn.example/avatar.png",
        raw_data={"verified": True},
    )

    auth_user, matched_player = asyncio.run(oauth_accounts._find_existing_auth_user(session, oauth_info))

    assert auth_user is None
    assert matched_player is None


def test_find_existing_auth_user_links_unowned_player_by_handle() -> None:
    """Relaxed reconciliation: no verified provider_user_id yet, but an UNOWNED
    player already carries this provider handle (a shadow tournament identity).
    It is returned as matched_player so the caller links it instead of spawning a
    duplicate the admin has to merge by hand."""
    shadow = SimpleNamespace(id=500, auth_user_id=None)
    session = _FakeSession(
        [
            [],  # _find_player_by_provider_record: subject match → none
            [shadow],  # _find_unowned_player_by_handle → the shadow player
        ]
    )
    oauth_info = schemas.OAuthUserInfo(
        provider=schemas.OAuthProvider.BATTLENET,
        provider_user_id="bnet-new",
        email=None,
        username="Shadow#1234",
        display_name="Shadow#1234",
        raw_data={"battletag": "Shadow#1234"},
    )

    auth_user, matched_player = asyncio.run(oauth_accounts._find_existing_auth_user(session, oauth_info))

    assert auth_user is None
    assert matched_player is shadow


def test_find_unowned_player_by_handle_skips_already_owned_player() -> None:
    """Conservative guard: a player carrying the handle but already owned by
    some auth account is a merge conflict — never auto-claimed by a login with a
    different (unverified) provider subject."""
    owned = SimpleNamespace(id=501, auth_user_id=42)
    session = _FakeSession([[owned]])
    oauth_info = schemas.OAuthUserInfo(
        provider=schemas.OAuthProvider.DISCORD,
        provider_user_id="discord-x",
        email=None,
        username="TakenHandle",
        display_name="TakenHandle",
        raw_data={},
    )

    result = asyncio.run(oauth_accounts._find_unowned_player_by_handle(session, oauth_info))

    assert result is None


def test_find_or_create_oauth_user_reuses_existing_user_by_provider_user_id() -> None:
    """The legit repeat path: a player already pinned to this exact
    provider_user_id (a verified social account) resolves to its linked auth
    user, and a fresh OAuthConnection is attached — no new user, no takeover."""
    existing_user = SimpleNamespace(id=21, email="existing@local", username="existing-user")
    # Player already linked to existing_user via players.user.auth_user_id and
    # pinned to this OAuth subject via a verified social account.
    player = SimpleNamespace(id=210, auth_user_id=existing_user.id)
    session = _FakeSession(
        [
            [],  # OAuthConnection lookup → none
            # _find_player_by_provider_record: provider_user_id subject match → player
            [player],
            # _find_auth_user_for_player: player.auth_user_id set → AuthUser lookup
            [existing_user],
            # _attach_verified_social_account: subject miss then fallback miss → no-op
            [],  # subject match → none
            [],  # players.user.auth_user_id fallback → none
        ]
    )
    oauth_info = schemas.OAuthUserInfo(
        provider=schemas.OAuthProvider.BATTLENET,
        provider_user_id="bnet-123",
        email=None,
        username="Existing#1234",
        display_name="Existing#1234",
        raw_data={"battletag": "Existing#1234"},
    )

    auth_user = asyncio.run(
        oauth_accounts.find_or_create_user(
            session,
            oauth_info,
            {"access_token": "access-token", "expires_in": 3600},
        )
    )

    assert auth_user is existing_user
    assert session.flush_calls == 1  # the new connection's insert only: no user created
    assert len(session.added) == 1
    oauth_connection = session.added[0]
    assert oauth_connection.auth_user_id == existing_user.id
    assert oauth_connection.provider == "battlenet"
    assert oauth_connection.provider_user_id == "bnet-123"
    assert session.commit_calls == 1
    assert session.refresh_calls == [existing_user]


# ---------------------------------------------------------------------------
# _link_player_if_unowned: the guard behind the OAuth signup link.
# ---------------------------------------------------------------------------


def test_link_player_if_unowned_sets_link_when_unowned() -> None:
    player = SimpleNamespace(id=1, auth_user_id=None)
    auth_user = SimpleNamespace(id=99)
    session = _FakeSession([])

    linked = asyncio.run(oauth_accounts._link_player_if_unowned(session, player, auth_user))

    assert linked is True
    assert player.auth_user_id == 99
    assert session.flush_calls == 1


def test_link_player_if_unowned_is_idempotent_for_same_owner() -> None:
    player = SimpleNamespace(id=1, auth_user_id=99)
    auth_user = SimpleNamespace(id=99)
    session = _FakeSession([])

    linked = asyncio.run(oauth_accounts._link_player_if_unowned(session, player, auth_user))

    assert linked is False
    assert player.auth_user_id == 99
    assert session.flush_calls == 0


def test_link_player_if_unowned_never_overwrites_a_different_owner() -> None:
    """The conflict case (correction #9's guard): a player already linked to a
    different auth user is left untouched — never silently reassigned."""
    player = SimpleNamespace(id=1, auth_user_id=7)
    auth_user = SimpleNamespace(id=99)
    session = _FakeSession([])

    linked = asyncio.run(oauth_accounts._link_player_if_unowned(session, player, auth_user))

    assert linked is False
    assert player.auth_user_id == 7
    assert session.flush_calls == 0


def test_find_or_create_oauth_user_provisions_own_player_when_matched_player_is_foreign_owned() -> None:
    """A brand-new OAuth signup whose provider-record match (e.g. battletag)
    belongs to a *different*, already-linked auth user must still end up with
    its own provisioned ``players.user`` row.

    Before the fix: ``_link_player_if_unowned`` correctly refused to steal the
    foreign player's link (returning False), but the surrounding branch only
    called ``ensure_player`` in the `else` of `matched_player is
    not None`, so this new auth user silently ended up with NO player at all
    — violating the "every signup path provisions a players.user" invariant.
    """
    other_owner_id = 888
    foreign_player = SimpleNamespace(id=420, auth_user_id=other_owner_id)

    session = _FakeSession(
        [
            [],  # OAuthConnection lookup → none
            # _find_existing_auth_user is patched below (returns no auth_user,
            # but the foreign-owned player as matched_player)
            [],  # taken-username set for the base handle → free
            [],  # default "user" Role lookup → none present
            # (no user_roles insert query — it's skipped since default_role is None)
            # ensure_player: existing-by-auth_user_id lookup → none
            [],
            [],  # ensure_player: players.user.name collision probe → free
            # _attach_verified_social_account: no player found by provider record
            [],  # subject match
            # falls back to players.user.auth_user_id lookup for the NEW auth_user
            [],
        ]
    )
    oauth_info = schemas.OAuthUserInfo(
        provider=schemas.OAuthProvider.BATTLENET,
        provider_user_id="bnet-foreign",
        email=None,
        username="Foreign#1234",
        display_name="Foreign#1234",
        raw_data={"battletag": "Foreign#1234"},
    )

    async def _fake_find_existing(_self, _session, _oauth_info):
        return None, foreign_player

    with patch.object(OAuthAccountService, "_find_existing_auth_user", _fake_find_existing):
        auth_user = asyncio.run(
            oauth_accounts.find_or_create_user(
                session,
                oauth_info,
                {"access_token": "access-token", "expires_in": 3600},
            )
        )

    # The foreign player's link must be left untouched.
    assert foreign_player.auth_user_id == other_owner_id

    # A players.user row was provisioned for the new auth user (added to the
    # session, distinct from the foreign player, and owned by the new user).
    provisioned_players = [obj for obj in session.added if isinstance(obj, User) and obj is not foreign_player]
    assert len(provisioned_players) == 1
    assert provisioned_players[0].auth_user_id == auth_user.id
    assert provisioned_players[0] is not foreign_player


# ---------------------------------------------------------------------------
# A player with no account behind it, on real Postgres.
# ---------------------------------------------------------------------------


def _handle(player: User, provider: str, username: str, subject: str | None = None) -> models.SocialAccount:
    return models.SocialAccount(
        user_id=player.id,
        provider=provider,
        username=username,
        username_normalized=username.casefold(),
        is_verified=subject is not None,
        provider_user_id=subject,
    )


def _twitch(tag: str, username: str) -> schemas.OAuthUserInfo:
    return make_oauth_info(
        provider="twitch", provider_user_id=f"tw-{tag}", username=username, display_name=username, email=None
    )


@asynccontextmanager
async def _people(tag: str) -> AsyncIterator[AsyncSession]:
    """A session of its own for one test; everyone it made, whose names all carry ``tag``, is deleted afterwards."""
    async with real_db_sessionmaker() as maker, maker() as session:
        try:
            yield session
        finally:
            await session.rollback()
            await session.execute(sa.delete(User).where(User.name.contains(tag)))
            await session.execute(sa.delete(models.AuthUser).where(models.AuthUser.username.contains(tag)))
            await session.commit()


async def _account(session, tag: str) -> models.AuthUser:
    account = models.AuthUser(email=f"{tag}@example.test", username=tag, hashed_password="x")
    session.add(account)
    await session.flush()
    return account


def test_a_sign_in_never_lands_on_the_account_behind_a_handle_typed_into_the_profile() -> None:
    """The profile's other handles are unproven text: one of them naming a stranger's Discord opens nothing of theirs."""
    tag = uuid.uuid4().hex[:10]

    async def _run():
        async with _people(tag) as session:
            stranger = await _account(session, f"stranger-{tag}")
            player = User(name=f"player-{tag}")
            session.add(player)
            await session.flush()
            session.add_all(
                [
                    models.OAuthConnection(
                        auth_user_id=stranger.id, provider="discord", provider_user_id=f"d-{tag}", username=f"d_{tag}"
                    ),
                    _handle(player, "discord", f"d_{tag}"),
                    _handle(player, "twitch", f"t_{tag}", f"tw-{tag}"),
                ]
            )
            await session.flush()

            account = await oauth_accounts.find_or_create_user(
                session, _twitch(tag, f"t_{tag}"), {"access_token": "access"}
            )
            owner_id = await session.scalar(sa.select(User.auth_user_id).where(User.id == player.id))
            return account.id, stranger.id, owner_id

    account_id, stranger_id, owner_id = asyncio.run(_run())
    assert account_id != stranger_id
    assert owner_id == account_id  # the player this sign-in proved is theirs


def test_an_unlinked_player_is_not_found_again_by_the_proof_it_used_to_carry() -> None:
    tag = uuid.uuid4().hex[:10]

    async def _run():
        async with _people(tag) as session:
            owner = await _account(session, f"owner-{tag}")
            player = User(name=f"player-{tag}", auth_user_id=owner.id)
            session.add(player)
            await session.flush()
            session.add(_handle(player, "twitch", f"t_{tag}", f"tw-{tag}"))
            await session.flush()
            await players.unlink(session, owner, player.id)

            # Same Twitch account, renamed since: only the old proof could still name that player.
            account = await oauth_accounts.find_or_create_user(
                session, _twitch(tag, f"renamed_{tag}"), {"access_token": "access"}
            )
            owner_id = await session.scalar(sa.select(User.auth_user_id).where(User.id == player.id))
            own_id = await session.scalar(sa.select(User.id).where(User.auth_user_id == account.id))
            return owner_id, own_id, player.id

    owner_id, own_id, player_id = asyncio.run(_run())
    assert owner_id is None
    assert own_id not in (None, player_id)
