"""The site search on a real Postgres (rolled back): who is found, in which order, and what stays hidden."""

from __future__ import annotations

import random
import string
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.services.social_identity import social_identity_service
from shared.testing import create_test_async_engine
from src import schemas
from src.services.search import search_service
from src.services.user.service import users

START = datetime(2026, 1, 1, tzinfo=UTC)
_CYRILLIC_LAYOUT = str.maketrans(string.ascii_lowercase, "фисвуапршолдьтщзйкыегмцчня")


def _marker() -> str:
    """Letters nothing else in the database has, and none that look alike in the two alphabets."""
    return "".join(random.choices("dfgijlqrsuvwz", k=9))


class SiteSearchTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.engine = create_test_async_engine()
        self.session = AsyncSession(self.engine, expire_on_commit=False)
        self.marker = _marker()
        self.members: dict[tuple[int, int], models.WorkspaceMember] = {}
        self.workspace = await self._workspace(f"{_marker()} house")

    async def asyncTearDown(self) -> None:
        await self.session.rollback()
        await self.session.close()
        await self.engine.dispose()

    # --- seeds ----------------------------------------------------------------

    async def _add(self, row):
        self.session.add(row)
        await self.session.flush()
        return row

    async def _workspace(self, name: str, **columns) -> models.Workspace:
        columns.setdefault("verification_status", "trusted")
        return await self._add(models.Workspace(slug=f"ws-{_marker()}", name=name, **columns))

    async def _tournament(self, name: str, *, day: int = 0, workspace: models.Workspace | None = None, **columns):
        columns.setdefault("is_finished", True)
        start = START + timedelta(days=day)
        return await self._add(
            models.Tournament(
                workspace_id=(workspace or self.workspace).id,
                name=name,
                slug=f"t-{_marker()}",
                status=enums.TournamentStatus.COMPLETED,
                start_date=start,
                end_date=start,
                **columns,
            )
        )

    async def _player(self, name: str, *played: models.Tournament) -> models.User:
        user = await self._add(models.User(name=name))
        for tournament in played:
            await self._join(user, tournament, team_name=name)
        return user

    async def _join(self, user: models.User, tournament: models.Tournament, *, team_name: str) -> models.Team:
        membership = (tournament.workspace_id, user.id)
        if membership not in self.members:
            self.members[membership] = await self._add(
                models.WorkspaceMember(workspace_id=tournament.workspace_id, player_id=user.id)
            )
        member = self.members[membership]
        team = await self._add(
            models.Team(name=team_name, balancer_name=team_name, tournament_id=tournament.id, captain_id=user.id)
        )
        await self._add(
            models.Player(name=user.name, tournament_id=tournament.id, workspace_member_id=member.id, team_id=team.id)
        )
        return team

    async def _account(self, user: models.User, provider: str, handle: str, *, public: bool = True) -> None:
        await social_identity_service.upsert(
            self.session, user_id=user.id, provider=provider, username=handle, ensure_global_visibility=public
        )

    async def _search(self, query: str, *, viewer=None, workspace_id: int | None = None) -> schemas.SearchRead:
        return await search_service.search(self.session, query, viewer=viewer, workspace_id=workspace_id)

    async def _names(self, query: str, **scope) -> list[str]:
        return [row.name for row in (await self._search(query, **scope)).players.results]

    # --- players --------------------------------------------------------------

    async def test_own_nicknames_go_first_then_other_accounts_and_tournaments_settle_ties(self) -> None:
        m = self.marker
        one, two = await self._tournament("one"), await self._tournament("two")
        await self._player(f"x{m}#1000", one, two)  # inside, however often he plays
        await self._player(f"{m}seldom#1000", one)
        await self._player(f"{m}often#1000", one, two)
        alias = await self._player("Nobody#1000", one, two)
        await self._account(alias, "twitch", f"{m}tv")
        exact = await self._player("Somebody#1000")
        await self._account(exact, "discord", m)

        found = await self._search(m)

        assert [row.name for row in found.players.results] == [
            "Somebody#1000",
            f"{m}often#1000",
            f"{m}seldom#1000",
            "Nobody#1000",
            f"x{m}#1000",
        ]
        assert found.players.total == 5
        assert not found.similar
        assert [row.tournaments_count for row in found.players.results] == [0, 2, 1, 2, 2]
        by_alias = found.players.results[3]
        assert by_alias.account == schemas.SearchAccount(provider="twitch", handle=f"{m}tv")
        assert by_alias.parts == ["", m, "tv"]
        assert found.players.results[1].account is None

    async def test_a_nickname_is_found_in_the_other_layout_without_separators_and_with_its_tag(self) -> None:
        m = self.marker
        player = await self._player(f"{m[:4]}_{m[4:]}#2442")

        for query in (m, m.upper(), m.translate(_CYRILLIC_LAYOUT), f"{m[:4]} {m[4:]}", f"{m}#2442", f"{m}-2442"):
            found = await self._search(query)
            assert [row.name for row in found.players.results] == [player.name], query
            assert not found.similar, query
        assert (await self._search(m)).players.results[0].parts == ["", f"{m[:4]}_{m[4:]}", "#2442"]
        # Another tag is another player: this one is only a look-alike.
        assert (await self._search(f"{m}#9999")).similar

    async def test_a_hidden_tournament_changes_neither_the_count_nor_the_order(self) -> None:
        m = self.marker
        shown = await self._tournament("shown")
        hidden = [await self._tournament(f"hidden {index}", is_hidden=True) for index in range(2)]
        await self._player(f"{m}a#1000", shown)
        await self._player(f"{m}b#1000", *hidden)

        found = await self._search(m)

        assert [(row.name, row.tournaments_count) for row in found.players.results] == [
            (f"{m}a#1000", 1),
            (f"{m}b#1000", 0),
        ]

    async def test_a_hidden_account_neither_finds_its_player_nor_explains_the_match(self) -> None:
        m, secret = self.marker, _marker()
        player = await self._player(f"{m}#1000")
        await self._account(player, "twitch", secret, public=False)
        assert await self._names(secret) == []

        # A public account answers the same query: only it may be named.
        await self._account(player, "discord", f"{secret}_open")
        found = await self._search(secret)
        assert [row.account.handle for row in found.players.results] == [f"{secret}_open"]
        assert found.players.rank == 20, "the hidden exact match must not lift the row either"

    async def test_a_typo_offers_look_alikes_only_when_nothing_else_was_found(self) -> None:
        m = self.marker
        player = await self._player(f"{m}#1000")
        typo = f"{m[:4]}h{m[5:]}"

        found = await self._search(typo)
        assert found.similar
        assert [row.name for row in found.players.results] == [player.name]
        assert found.players.results[0].parts == [player.name]

        await self._tournament(f"Cup {typo}")
        found = await self._search(typo)
        assert not found.similar
        assert found.players.results == []
        assert found.tournaments.total == 1

    async def test_the_player_pickers_find_whom_the_search_finds(self) -> None:
        m = self.marker
        await self._player(f"x{m}#1000")
        first = await self._player(f"{m}#1000")
        rows = await users.search_by_name(self.session, m.translate(_CYRILLIC_LAYOUT))
        assert [row.id for row in rows][0] == first.id
        assert len(rows) == 2

    async def test_one_letter_or_a_wildcard_finds_nobody(self) -> None:
        await self._player(f"{self.marker}#1000")
        for query in ("", " ", self.marker[0], "%", "__", "%%%", "\0\0"):
            assert (await self._search(query)) == schemas.SearchRead(), query

    # --- tournaments, teams, communities ---------------------------------------

    async def test_a_tournament_is_found_by_its_words_in_any_order_the_newest_first(self) -> None:
        m = self.marker
        old = await self._tournament(f"{m} Cup #4", day=1)
        new = await self._tournament(f"{m} Cup #14", day=2)
        await self._tournament(f"{m} Cup #24", day=3)

        found = (await self._search(f"cup {m}")).tournaments
        assert [row.name for row in found.results][1:] == [new.name, old.name]
        assert found.total == 3
        # A number is found from its first digit: neither #14 nor #24 is the fourth cup.
        found = (await self._search(f"{m} 4")).tournaments
        assert [row.id for row in found.results] == [old.id]
        assert found.results[0].parts == ["", m, " Cup #", "4", ""]
        assert found.results[0].workspace.name == self.workspace.name

    async def test_a_hidden_tournament_is_found_by_whoever_may_open_it(self) -> None:
        m = self.marker
        await self._tournament(f"{m} preview", is_hidden=True)
        admin = models.AuthUser(id=1, email="a@example.com", username="a", is_active=True, is_superuser=True)

        assert (await self._search(m)).tournaments.total == 0
        assert (await self._search(m, viewer=admin)).tournaments.total == 1

    async def test_only_a_team_with_a_name_of_its_own_is_found(self) -> None:
        m = self.marker
        tournament = await self._tournament("Draft")
        captain = await self._player(f"{m}#1000", tournament)  # his team is called by his nickname
        other = await self._player("Other#1000")
        named = await self._join(other, tournament, team_name=f"Team {m}")
        await self._account(other, "discord", f"Team {m}", public=False)  # known to nobody, so it explains nothing
        await self._account(captain, "twitch", f"{m}live")
        await self._join(captain, await self._tournament("Next"), team_name=f"{m}_live")

        found = (await self._search(m)).teams
        assert [(row.id, row.tournament.name) for row in found.results] == [(named.id, "Draft")]

    async def test_a_community_is_found_unless_it_hides(self) -> None:
        m = self.marker
        listed = await self._workspace(f"{m} club")
        await self._workspace(f"{m} secret", is_hidden=True)
        await self._workspace(f"{m} new", verification_status="unverified")
        await self._tournament("shown", workspace=listed)
        await self._tournament("hidden", workspace=listed, is_hidden=True)

        found = (await self._search(m)).workspaces
        assert [(row.name, row.tournaments_count) for row in found.results] == [(f"{m} club", 1)]
        # A hidden community's tournaments are found by nobody outside it.
        assert (await self._search(m)).tournaments.total == 1

    async def test_a_hidden_community_answers_its_members_only(self) -> None:
        m = self.marker
        hidden = await self._workspace("secret", is_hidden=True)
        await self._player(f"{m}#1000", await self._tournament(f"{m} cup", workspace=hidden))
        member = models.AuthUser(id=1, email="a@example.com", username="a", is_active=True)
        member.set_rbac_cache(role_names=[], permissions=[], workspaces=[{"workspace_id": hidden.id}])

        assert await self._search(m, workspace_id=hidden.id) == schemas.SearchRead()
        found = await self._search(m, viewer=member, workspace_id=hidden.id)
        assert (found.players.total, found.tournaments.total) == (1, 1)
        # Site-wide the player is found, but the tournament counts for nobody, a member included.
        everywhere = await self._search(m, viewer=member)
        assert [group.results[0].tournaments_count for group in (found.players, everywhere.players)] == [1, 0]

    async def test_inside_a_community_nothing_of_another_is_found(self) -> None:
        m = self.marker
        elsewhere = await self._workspace(f"{m} club")
        here = await self._tournament(f"{m} here")
        there = [await self._tournament(f"{m} there {index}", workspace=elsewhere) for index in range(2)]
        await self._player(f"{m}local#1000", here, there[0])
        await self._player(f"{m}guest#1000", *there)

        found = await self._search(m, workspace_id=self.workspace.id)

        assert [(row.name, row.tournaments_count) for row in found.players.results] == [(f"{m}local#1000", 1)]
        assert [row.name for row in found.tournaments.results] == [f"{m} here"]
        assert found.workspaces.total == 0
