"""Auth confirmation and identity outages must not partially merge player data."""

import asyncio
from datetime import UTC, date, datetime
from unittest import IsolatedAsyncioTestCase
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.core.errors import BaseAPIException
from shared.schemas.user_merge_auth import AuthMergeOAuthDestination, AuthMergePolicy
from shared.services.notifications import PersonalNotification, notify_users
from shared.testing.db import create_test_async_engine
from src import schemas
from src.services.admin.user_merge import UserMergeService


class UserMergeAuthTransactionTests(IsolatedAsyncioTestCase):
    loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self):
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(
            bind=self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
        )
        self.merges = UserMergeService()
        tag = uuid4().hex
        donor = models.AuthUser(
            email=f"merge-donor-{tag}@test.invalid", username=f"donor-{tag}", hashed_password="donor"
        )
        survivor = models.AuthUser(
            email=f"merge-survivor-{tag}@test.invalid", username=f"survivor-{tag}", hashed_password="survivor"
        )
        self.session.add_all([donor, survivor])
        await self.session.flush()
        source = models.User(name=f"source-{tag}", auth_user_id=donor.id)
        target = models.User(name=f"target-{tag}", auth_user_id=survivor.id)
        workspace = models.Workspace(name="Merge rollback", slug=f"merge-rollback-{tag}", owner_id=donor.id)
        self.session.add_all([source, target, workspace])
        await self.session.flush()
        oauth = models.OAuthConnection(
            auth_user_id=donor.id, provider="discord", provider_user_id=tag, username=tag, access_token="oauth-secret"
        )
        view = models.EncounterSavedView(
            workspace_id=workspace.id, auth_user_id=donor.id, name="Saved", filters_json={"round": 2}
        )
        self.session.add_all([oauth, view])
        await self.session.flush()
        self.ids = {
            "donor": donor.id,
            "survivor": survivor.id,
            "source": source.id,
            "target": target.id,
            "workspace": workspace.id,
            "oauth": oauth.id,
            "view": view.id,
        }
        await self.session.commit()
        self.policy = AuthMergePolicy(
            surviving_auth_user_id=self.ids["survivor"],
            other_account_action="delete",
            oauth_destinations=[
                AuthMergeOAuthDestination(connection_id=self.ids["oauth"], auth_user_id=self.ids["survivor"])
            ],
        )

    async def asyncTearDown(self):
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    async def request(self, **confirmations):
        preview = await self.merges.preview_merge(
            self.session,
            schemas.UserMergePreviewRequest(
                source_user_id=self.ids["source"], target_user_id=self.ids["target"], auth_policy=self.policy
            ),
        )
        self.assertFalse(preview.conflicts.has_auth_conflict)
        self.assertEqual([], preview.auth_merge.issues)
        return schemas.UserMergeExecuteRequest(
            source_user_id=self.ids["source"],
            target_user_id=self.ids["target"],
            preview_fingerprint=preview.preview_fingerprint,
            auth_policy=preview.auth_merge.policy,
            field_policy={},
            identity_selection={},
            **confirmations,
        )

    async def assert_original_ownership(self):
        players = dict(
            (
                await self.session.execute(
                    sa.select(models.User.id, models.User.auth_user_id).where(
                        models.User.id.in_([self.ids["source"], self.ids["target"]])
                    )
                )
            ).all()
        )
        self.assertEqual({self.ids["source"]: self.ids["donor"], self.ids["target"]: self.ids["survivor"]}, players)
        self.assertEqual(
            self.ids["donor"],
            await self.session.scalar(sa.select(models.AuthUser.id).where(models.AuthUser.id == self.ids["donor"])),
        )
        self.assertEqual(
            self.ids["donor"],
            await self.session.scalar(
                sa.select(models.OAuthConnection.auth_user_id).where(models.OAuthConnection.id == self.ids["oauth"])
            ),
        )
        self.assertEqual(
            self.ids["donor"],
            await self.session.scalar(
                sa.select(models.Workspace.owner_id).where(models.Workspace.id == self.ids["workspace"])
            ),
        )
        self.assertEqual(
            self.ids["donor"],
            await self.session.scalar(
                sa.select(models.EncounterSavedView.auth_user_id).where(
                    models.EncounterSavedView.id == self.ids["view"]
                )
            ),
        )
        self.assertIsNone(
            await self.session.scalar(
                sa.select(models.UserMergeAudit.id).where(models.UserMergeAudit.target_user_id == self.ids["target"])
            )
        )

    async def test_missing_auth_confirmation_preserves_both_players_and_accounts(self):
        request = await self.request(confirm_auth_deletion=True, confirm_permission_changes=True)

        async def unavailable_identity(_result):
            raise RuntimeError("Identity unavailable")

        with self.assertRaises(BaseAPIException) as caught:
            await self.merges.execute_merge(
                self.session, request, operator_auth_user_id=None, auth_finalizer=unavailable_identity
            )
        self.assertEqual(409, caught.exception.status_code)
        await self.assert_original_ownership()

    async def test_an_account_changed_since_the_preview_makes_it_stale(self):
        """Either player's: what the superuser reviewed, and compared with an approval, is whose sign-ins these are."""
        players = {"source": self.ids["donor"], "target": self.ids["survivor"]}
        for who in players:
            with self.subTest(who):
                request = await self.request(
                    confirm_auth_changes=True, confirm_auth_deletion=True, confirm_permission_changes=True
                )
                column = sa.update(models.User).where(models.User.id == self.ids[who])
                await self.session.execute(column.values(auth_user_id=None))
                await self.session.commit()

                with self.assertRaises(BaseAPIException) as caught:
                    await self.merges.execute_merge(self.session, request, operator_auth_user_id=None)
                self.assertEqual(409, caught.exception.status_code)
                self.assertEqual("merge_preview_stale", caught.exception.detail.code)

                await self.session.execute(column.values(auth_user_id=players[who]))
                await self.session.commit()
                await self.assert_original_ownership()

    async def test_identity_outage_rolls_back_player_auth_resources_and_audit(self):
        request = await self.request(
            confirm_auth_changes=True, confirm_auth_deletion=True, confirm_permission_changes=True
        )

        async def unavailable_identity(_result):
            raise RuntimeError("Identity unavailable")

        with self.assertRaisesRegex(RuntimeError, "Identity unavailable"):
            await self.merges.execute_merge(
                self.session, request, operator_auth_user_id=None, auth_finalizer=unavailable_identity
            )
        await self.assert_original_ownership()


class MergeAgainstTheRemindersTickTests(IsolatedAsyncioTestCase):
    """Two real connections, so the rows are committed and cleaned up."""

    loop_factory = asyncio.SelectorEventLoop

    async def test_a_merge_waits_for_an_announcement_without_blocking_it(self):
        """The tick holds the player's event and then writes ``notification``. A merge that took ``notification`` first
        would hold what the tick needs while waiting for what the tick has."""
        engine = create_test_async_engine()
        self.addAsyncCleanup(engine.dispose)
        maker = async_sessionmaker(engine, expire_on_commit=False)
        tag = uuid4().hex
        async with maker() as s:
            accounts = [
                models.AuthUser(email=f"{who}-{tag}@test.invalid", username=f"{who}-{tag}", hashed_password="x")
                for who in ("donor", "survivor")
            ]
            s.add_all(accounts)
            await s.flush()
            donor, survivor = (account.id for account in accounts)
            players = [
                models.User(name=f"{who}-{tag}", auth_user_id=account)
                for who, account in (("source", donor), ("target", survivor))
            ]
            workspace = models.Workspace(name="Merge and tick", slug=f"merge-tick-{tag}")
            s.add_all([*players, workspace])
            await s.flush()
            source, target = (player.id for player in players)
            tournament = models.Tournament(workspace_id=workspace.id, name=tag, slug=tag)
            s.add(tournament)
            await s.flush()
            event = models.FavoriteEvent(
                kind="favorite.registered",
                tournament_id=tournament.id,
                player_id=source,
                day=date(1970, 1, 1),
                occurred_at=datetime.now(UTC),
            )
            s.add(event)
            await s.commit()

        async def merge():
            async with maker() as s:
                service = UserMergeService()
                policy = AuthMergePolicy(surviving_auth_user_id=survivor, other_account_action="delete")
                pair = {"source_user_id": source, "target_user_id": target}
                preview = await service.preview_merge(
                    s, schemas.UserMergePreviewRequest(**pair, auth_policy=policy), operator_auth_user_id=None
                )
                await s.rollback()
                await service.execute_merge(
                    s,
                    schemas.UserMergeExecuteRequest(
                        **pair,
                        preview_fingerprint=preview.preview_fingerprint,
                        auth_policy=preview.auth_merge.policy,
                        field_policy={},
                        identity_selection={},
                        confirm_auth_changes=True,
                        confirm_auth_deletion=True,
                        confirm_permission_changes=True,
                    ),
                    operator_auth_user_id=None,
                    auth_finalizer=accept,
                )

        async def accept(_result):
            return None

        try:
            async with maker() as tick:
                await tick.execute(
                    sa.select(models.FavoriteEvent.id).where(models.FavoriteEvent.id == event.id).with_for_update()
                )
                merging = asyncio.create_task(merge())
                done, _ = await asyncio.wait({merging}, timeout=2)
                self.assertFalse(done, "the merge did not wait for the event")
                await tick.execute(sa.text("SET LOCAL lock_timeout = '500ms'"))
                await notify_users(
                    tick,
                    kind="tournament.tomorrow",
                    notifications=[
                        # A fan's row: one of either account would rightly make the merge preview stale.
                        PersonalNotification(-donor, {"tournament_id": tournament.id, "tournament_name": tag}, tag)
                    ],
                )
                await tick.commit()
            await asyncio.wait_for(merging, timeout=20)
            async with maker() as s:
                self.assertEqual(
                    target,
                    await s.scalar(
                        sa.select(models.FavoriteEvent.player_id).where(models.FavoriteEvent.id == event.id)
                    ),
                )
        finally:
            if "merging" in locals() and not merging.done():
                merging.cancel()
                await asyncio.gather(merging, return_exceptions=True)
            async with maker() as s:
                outbox = models.EventOutbox
                sent = await s.scalars(sa.select(models.Notification.id).where(models.Notification.dedupe_key == tag))
                await s.execute(
                    sa.delete(outbox).where(
                        sa.or_(
                            outbox.payload_json["notification_id"].as_string().in_([str(row_id) for row_id in sent]),
                            sa.cast(outbox.payload_json["auth_user_ids"], JSONB).contains([survivor]),
                        )
                    )
                )
                await s.execute(sa.delete(models.Notification).where(models.Notification.dedupe_key == tag))
                await s.execute(sa.delete(models.UserMergeAudit).where(models.UserMergeAudit.target_user_id == target))
                await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == workspace.id))
                await s.execute(sa.delete(models.User).where(models.User.id.in_([source, target])))
                await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id.in_([donor, survivor])))
                await s.commit()
