from datetime import UTC, date, datetime
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.core import enums
from shared.messaging.config import NOTIFICATION_CREATED_ROUTING_KEY
from shared.services.notifications import wants_discord_dm
from shared.testing import create_test_async_engine, ensure_test_postgres
from src.rpc import recap
from src.services import recap_release as release
from tests.conftest import RpcHarness
from tests.encounter_seed import add_observed_game, seed_encounter, seed_scoring_rule


def test_calendar_includes_last_day_and_catches_up_after_outage():
    assert release.years_due(date(2026, 11, 30), {}) == []
    assert release.years_due(date(2026, 12, 1), {}) == [2026]
    assert release.years_due(date(2026, 12, 25), {2026: date(2026, 12, 25)}) == []
    assert release.years_due(date(2026, 12, 31), {2026: date(2026, 12, 30)}) == [2026]
    assert release.years_due(date(2027, 1, 1), {2026: date(2026, 12, 31)}) == [2026]
    assert release.years_due(date(2027, 12, 21), {2026: date(2027, 1, 1)}) == [2027]
    assert release.years_due(date(2028, 1, 5), {2026: date(2026, 12, 31)}) == [2026, 2027]


def test_notice_window_is_december_20_through_january_31_inclusive():
    assert release.campaign_year(date(2090, 12, 19)) is None
    assert [release.campaign_year(date(2090, 12, d)) for d in (20, 31)] == [2090, 2090]
    assert [release.campaign_year(date(2091, 1, d)) for d in (1, 31)] == [2090, 2090]
    assert release.campaign_year(date(2091, 2, 1)) is None


class TestRecapRelease(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        ensure_test_postgres()
        engine = create_test_async_engine()
        self.addAsyncCleanup(engine.dispose)
        connection = await engine.connect()
        self.addAsyncCleanup(connection.close)
        tx = await connection.begin()
        self.addAsyncCleanup(tx.rollback)
        self.sf = async_sessionmaker(connection, join_transaction_mode="create_savepoint", expire_on_commit=False)
        self.enterContext(patch.object(recap, "_SF", self.sf))
        self.today = date(2090, 12, 19)
        self.enterContext(patch.object(release, "today_msk", side_effect=lambda: self.today))
        self.rpc = RpcHarness().register(recap)
        name = uuid4().hex
        async with self.sf.begin() as s:
            self.owner = models.AuthUser(username=name, email=f"{name}@example.org")
            self.other = models.AuthUser(username=name + "x", email=f"{name}x@example.org")
            s.add_all([self.owner, self.other])
            await s.flush()
            self.player = models.User(name=name, auth_user_id=self.owner.id)
            s.add(self.player)
            await s.flush()
        self.accounts = [self.owner.id, self.other.id]
        self.story = {
            "id": str(self.player.id),
            "name": "Oak",
            "title": {"name": "Чемпион", "detail": "1 турнир"},
            "role": "tank",
            "stats": {
                **dict.fromkeys(("maps", "wins", "mix_wins", "gold", "mvp"), 1),
                **{"tournaments": 2, "series": 3, "mixes": 4, "rounds": 5, "podiums": 1},
            },
            "arenas": [
                {"name": "Nepal", "count": 9, "image": "https://img.example/nepal.jpg"},
                {"name": "Suravasa", "count": 2, "image": "https://img.example/suravasa.jpg"},
            ],
            "heroes": [{"name": "Mei", "seconds": 10, "image": "https://img.example/mei.png"}],
            "partner": {"name": "Fir", "id": "47", "count": 3, "wins": 2},
            "awards": [{"name": "Приз", "detail": "Тест", "recipients": 1, "rarity": "Редкая"}],
            "facts": [{"detail": "Private story"}, {"detail": "Private map", "map": "Suravasa"}],
        }
        self.players = [self.story]
        await self.save()

    def scope(self):
        return {"id": "all", "name": "Все", "community": {"players": len(self.players)}, "players": self.players}

    async def save(self):
        async with self.sf.begin() as session:
            await release.save_snapshot(session, {"year": 2090, "scopes": [self.scope()]}, self.today)

    async def tick(self):
        build = AsyncMock(side_effect=lambda session, year, today: {"year": year, "scopes": [self.scope()]})
        with (
            patch.object(release.db, "async_session_maker", self.sf),
            patch.object(release, "FIRST_YEAR", 2090),
            patch.object(release, "calculate", build),
            patch.object(release.recap_announcement, "is_configured", return_value=False),
        ):
            await release.tick()

    async def add_player(self, name, *, linked=True, active=True):
        tag = uuid4().hex
        async with self.sf.begin() as s:
            account = models.AuthUser(username=tag, email=f"{tag}@example.org", is_active=active)
            s.add(account)
            await s.flush()
            user = models.User(name=tag, auth_user_id=account.id if linked else None)
            s.add(user)
            await s.flush()
        self.accounts.append(account.id)
        self.players.append({**self.story, "id": str(user.id), "name": name})
        return account, user

    async def link(self, account, user):
        async with self.sf.begin() as s:
            await s.execute(sa.update(models.User).where(models.User.id == user.id).values(auth_user_id=account.id))

    async def notices(self):
        async with self.sf() as s:
            query = sa.select(models.Notification).where(
                models.Notification.kind == "recap.ready", models.Notification.recipient_auth_user_id.in_(self.accounts)
            )
            return (await s.scalars(query.order_by(models.Notification.id))).all()

    async def recipients(self):
        return sorted(n.recipient_auth_user_id for n in await self.notices())

    async def call(self, operation, user=None, *, admin=False, token=None, **query):
        data: dict = {"year": "2090", "query": {k: [str(v)] for k, v in query.items()}}
        if token:
            data["token"] = token
        if user:
            data["identity"] = {"user_id": user.id, "is_superuser": admin}
        return await self.rpc.call(f"rpc.stats.recap.{operation}", data)

    async def launch(self):
        self.today = date(2090, 12, 20)
        await self.save()

    async def test_daily_job_publishes_once_and_builds_the_last_version_on_january_first(self):
        scope = {"id": "all", "name": "Все", "community": {"players": 1}, "players": [self.story]}
        calculate = AsyncMock(return_value={"year": 2090, "scopes": [scope]})
        announce = AsyncMock()
        self.enterContext(patch.object(release.db, "async_session_maker", self.sf))
        self.enterContext(patch.object(release, "FIRST_YEAR", 2090))
        self.enterContext(patch.object(release, "calculate", calculate))
        self.enterContext(patch.object(release.recap_announcement, "is_configured", return_value=True))
        self.enterContext(patch.object(release.recap_announcement, "announce", announce))

        await release.tick()
        announce.assert_not_awaited()
        self.today = date(2090, 12, 20)
        await release.tick()
        await release.tick()
        announce.assert_awaited_once_with(2090)
        assert await self.recipients() == [self.owner.id]
        assert (await self.call("community"))["data"]["phase"] == "open"

        self.today = date(2090, 12, 31)
        await release.tick()
        self.today = date(2091, 1, 1)
        await release.tick()
        self.today = date(2091, 1, 2)
        await release.tick()
        assert [c.args[2] for c in calculate.await_args_list] == [
            date(2090, 12, 20),
            date(2090, 12, 31),
            date(2091, 1, 1),
        ]
        assert (await self.call("story", self.owner))["data"]["phase"] == "frozen"
        announce.assert_awaited_once_with(2090)

    async def test_hiding_a_workspace_hides_its_aggregate_and_existing_card_too(self):
        self.today = date(2090, 12, 20)
        async with self.sf.begin() as s:
            workspace = models.Workspace(name="Recap", slug=uuid4().hex)
            s.add(workspace)
            await s.flush()
            scopes = [
                {"id": sid, "name": "Recap", "community": {"players": 1}, "players": [self.story]}
                for sid in ("all", str(workspace.id))
            ]
            await release.save_snapshot(s, {"year": 2090, "scopes": scopes}, self.today)
        token = (await self.call("publish", self.owner, kind="duo"))["data"]["token"]
        assert (await self.call("community", scope=workspace.id))["ok"]
        async with self.sf.begin() as s:
            await s.execute(
                sa.update(models.Workspace).where(models.Workspace.id == workspace.id).values(is_hidden=True)
            )
        assert not (await self.call("card", token=token))["ok"]
        assert not (await self.call("story", self.owner))["ok"]
        assert not (await self.call("community", scope=workspace.id))["ok"]
        assert not (await self.call("community"))["ok"]

    async def test_snapshot_uses_public_match_totals_and_only_hero_playtime(self):
        tag = uuid4().hex[:12]
        async with self.sf.begin() as s:
            workspace = models.Workspace(slug=tag, name=tag)
            hero = models.CatalogEntity(
                discipline="overwatch", kind="character", name=tag, slug=tag, attrs={"class": "tank"}, image_path="hero"
            )
            mode = models.CatalogEntity(discipline="overwatch", kind="mode", name=tag, slug=tag)
            s.add_all([workspace, hero, mode])
            await s.flush()
            arena = models.CatalogEntity(
                discipline="overwatch", kind="map", name=f"Map {tag}", slug=tag, parent_id=mode.id
            )
            member = models.WorkspaceMember(workspace_id=workspace.id, player_id=self.player.id)
            tournament = models.Tournament(
                workspace_id=workspace.id,
                discipline="overwatch",
                name=tag,
                slug=tag,
                status=enums.TournamentStatus.COMPLETED,
                start_date=datetime(2001, 2, 1, tzinfo=UTC),
            )
            s.add_all([arena, member, tournament])
            await s.flush()
            rule = await seed_scoring_rule(s, workspace.id)
            encounter = await seed_encounter(s, tournament, rule, [(None, 1), (None, 0)], name=tag)
            stat = enums.LogStatsName
            await s.run_sync(
                add_observed_game,
                encounter_id=encounter.id,
                map_entity_id=arena.id,
                position=1,
                duration_s=600,
                scores=(1, 0),
                observations=[
                    (member.id, 1, None, stat.HeroTimePlayed, 600),
                    (member.id, 1, None, stat.Eliminations, 11),
                    (member.id, 1, hero.id, stat.HeroTimePlayed, 300),
                    (member.id, 1, hero.id, stat.Eliminations, 9),
                ],
            )
            data = await release.calculate(s, 2001, date(2002, 1, 1))
            scope = next(item for item in data["scopes"] if item["id"] == str(workspace.id))
            (player,) = scope["players"]
            assert player["id"] == str(self.player.id)
            assert player["stats"]["eliminations"] == 11
            assert player["stats"]["seconds"] == 600
            assert player["heroes"] == [{"name": tag, "seconds": 300, "image": "hero"}]

            tournament.is_hidden = True
            await s.flush()
            hidden = await release.calculate(s, 2001, date(2002, 1, 1))
            assert all(item["id"] != str(workspace.id) for item in hidden["scopes"])
            assert all(p["id"] != str(self.player.id) for p in hidden["scopes"][0]["players"])

            # Reopening the event must not resurrect statistics a re-upload replaced.
            tournament.is_hidden = False
            await s.flush()
            match = sa.select(models.StatsMatch.id).where(models.StatsMatch.encounter_id == encounter.id)
            mid = (await s.execute(match)).scalar_one()
            await s.execute(sa.delete(models.StatsMatchLine).where(models.StatsMatchLine.match_id == mid))
            replaced = await release.calculate(s, 2001, date(2002, 1, 1))
            assert all(p["id"] != str(self.player.id) for scope in replaced["scopes"] for p in scope["players"])

    async def test_empty_year_is_not_advertised_and_final_snapshots_cannot_be_overwritten(self):
        async with self.sf.begin() as s:
            empty = await release.calculate(s, 2091, date(2092, 1, 1))
            await release.save_snapshot(s, empty, date(2092, 1, 1))
        self.today = date(2092, 1, 1)
        await self.save()
        self.story["name"] = "Changed after freeze"
        await self.save()
        assert (await self.call("story", self.owner))["data"]["player"]["name"] == "Oak"
        assert all(y["year"] != 2091 for y in (await self.call("catalog"))["data"]["years"])

    async def test_preview_not_available_or_shareable_even_by_guessing_an_id(self):
        assert not any(y["year"] == 2090 for y in (await self.call("catalog", self.owner))["data"]["years"])
        assert not (await self.call("community"))["ok"]
        assert not (await self.call("story", self.owner))["ok"]
        assert not (await self.call("publish", self.owner, admin=True, kind="personal"))["ok"]
        preview = await self.call("story", self.other, admin=True, player_id=self.player.id)
        assert preview["data"]["phase"] == "preview" and preview["data"]["shares"] == {}
        await self.launch()
        assert (await self.call("community"))["data"]["community"] == {"players": 1}
        assert not (await self.call("story", self.other, player_id=self.player.id))["ok"]
        assert not (await self.call("story", self.other))["ok"]
        assert (await self.call("story", self.owner))["data"]["player"]["name"] == "Oak"

    async def test_notice_is_written_once_per_eligible_account_from_launch_and_never_dmed(self):
        inactive, _ = await self.add_player("Off", active=False)
        await self.add_player("Ghost", linked=False)
        await self.save()
        await self.tick()
        async with self.sf.begin() as s:
            assert await release.notify_ready(s, 2090, date(2090, 12, 20)) == 0  # still the Dec 19 preview build
        assert await self.notices() == []

        self.today = date(2090, 12, 20)
        await self.tick()
        await self.tick()
        (notice,) = await self.notices()
        assert (notice.recipient_auth_user_id, notice.audience, notice.source_workspace_id) == (
            self.owner.id,
            "user",
            None,
        )
        assert notice.dedupe_key == "recap:2090"
        assert notice.payload_json == {"year": 2090, "tournaments": 2, "series": 3, "mixes": 4, "rounds": 5}
        async with self.sf() as s:
            ledger = await s.scalars(sa.select(models.RecapInvitation.owner_id).filter_by(year=2090))
            assert set(ledger) & set(self.accounts) == {self.owner.id}
            delivery = sa.cast(models.EventOutbox.payload_json, JSONB)["notification_id"].astext == str(notice.id)
            events = await s.scalar(
                sa.select(sa.func.count()).where(
                    models.EventOutbox.routing_key == NOTIFICATION_CREATED_ROUTING_KEY, delivery
                )
            )
            discord = await s.scalar(
                sa.select(sa.func.count()).where(models.DiscordMessage.kind.in_(("recap.ready", "recap.announcement")))
            )
        # The one delivery event is the standard outbox row; the kind has no DM group, so app-service sends nothing.
        assert events == 1 and not wants_discord_dm({}, "recap.ready", workspace_id=None)
        assert not discord and inactive.id not in await self.recipients()

    async def test_late_links_are_caught_up_through_january_31_and_not_after(self):
        late_account, late = await self.add_player("Late", linked=False)
        last_account, last = await self.add_player("Last", linked=False)
        after_account, after = await self.add_player("After", linked=False)
        await self.save()

        self.today = date(2090, 12, 20)
        await self.tick()
        assert await self.recipients() == [self.owner.id]
        await self.link(late_account, late)
        self.today = date(2090, 12, 28)
        await self.tick()
        self.today = date(2091, 1, 1)  # the sealed snapshot already holds every player
        await self.tick()
        await self.link(last_account, last)
        self.today = date(2091, 1, 31)
        await self.tick()
        await self.link(after_account, after)
        self.today = date(2091, 2, 1)
        await self.tick()
        await self.tick()
        assert await self.recipients() == sorted([self.owner.id, late_account.id, last_account.id])

    async def test_nobody_is_notified_while_the_aggregate_is_hidden(self):
        self.today = date(2090, 12, 20)
        async with self.sf.begin() as s:
            workspace = models.Workspace(name="Recap", slug=uuid4().hex, is_hidden=True)
            s.add(workspace)
            await s.flush()
            scopes = [
                {"id": sid, "name": "Recap", "community": {"players": 1}, "players": [self.story]}
                for sid in ("all", str(workspace.id))
            ]
            await release.save_snapshot(s, {"year": 2090, "scopes": scopes}, self.today)
        async with self.sf.begin() as s:
            assert await release.notify_ready(s, 2090, self.today) == 0
        assert await self.notices() == []
        async with self.sf.begin() as s:
            await s.execute(
                sa.update(models.Workspace).where(models.Workspace.id == workspace.id).values(is_hidden=False)
            )
        async with self.sf.begin() as s:
            assert await release.notify_ready(s, 2090, self.today) == 1
        assert await self.recipients() == [self.owner.id]

    async def test_catalog_carries_only_the_viewers_own_top_hero(self):
        await self.launch()

        def hero(data):
            return next(y for y in data["years"] if y["year"] == 2090)["heroImage"]

        own = (await self.call("catalog", self.owner))["data"]
        assert "invite" not in own and hero(own) == "https://img.example/mei.png"
        for viewer in (self.other, None):
            assert hero((await self.call("catalog", viewer, admin=viewer is not None))["data"]) is None
        self.story["heroes"] = []
        await self.save()
        assert hero((await self.call("catalog", self.owner))["data"]) is None

    async def test_published_cards_are_minimal_independent_revocable_snapshots(self):
        await self.launch()
        assert not (await self.call("publish", self.other, kind="personal"))["ok"]
        assert not (await self.call("publish", self.owner, kind="history"))["ok"]
        for kind in ("personal", "awards", "duo"):
            token = (await self.call("publish", self.owner, kind=kind))["data"]["token"]
            assert (await self.call("publish", self.owner, kind=kind))["data"]["token"] == token
            card = (await self.call("card", token=token))["data"]
            assert card["kind"] == kind and "facts" not in card and "id" not in card
            assert ("awards" in card) == (kind == "awards") and ("partner" in card) == (kind == "duo")
            assert "id" not in card.get("partner", {})
            # Every card carries the story's own date, role, hero and the map of its first fact.
            assert card["role"] == "tank" and card["hero"]["name"] == "Mei"
            assert card["mapImage"] == "https://img.example/suravasa.jpg"
            assert card["asOf"] == (await self.call("story", self.owner))["data"]["asOf"]
            assert ("nominations" in card) == (kind == "personal") and "arenas" not in card
            if kind == "personal":
                assert card["stats"]["podiums"] == 1 and card["titleDetail"] == "1 турнир"
                assert card["stats"]["mixes"] == 4
                assert card["nominations"] == [{"name": "Приз", "rarity": "Редкая"}]
        story = (await self.call("story", self.owner))["data"]
        shares = story["shares"]
        assert len(set(shares.values())) == 3 and story["playerCount"] == len(self.players)
        assert not (await self.call("story", self.other, admin=True, player_id=self.player.id))["data"]["shares"]
        self.today = date(2091, 1, 1)
        self.story["name"] = "Changed"
        await self.save()
        assert (await self.call("card", token=shares["duo"]))["data"]["name"] == "Oak"
        assert (await self.call("story", self.owner))["data"]["phase"] == "frozen"
        assert not (await self.call("revoke", self.other, kind="duo"))["data"]["revoked"]
        assert (await self.call("revoke", self.owner, kind="duo"))["data"]["revoked"]
        assert not (await self.call("card", token=shares["duo"]))["ok"]
        assert (await self.call("card", token=shares["personal"]))["ok"]
        async with self.sf.begin() as session:
            await session.execute(
                sa.update(models.User).where(models.User.id == self.player.id).values(auth_user_id=None)
            )
        assert not (await self.call("card", token=shares["personal"]))["ok"]
        assert not (await self.call("story", self.owner))["ok"]
