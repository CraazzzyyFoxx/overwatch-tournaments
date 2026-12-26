"""A poll's effect on the rank the balancer reads, against the test DB."""

from __future__ import annotations

import asyncio
import itertools
import os
import sys
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.disciplines.marvel_rivals import collector
from shared.disciplines.marvel_rivals.ranks import native_ranks, roles
from shared.testing import create_test_async_engine
from shared.testing.db import ensure_test_postgres
from shared.tests.test_marvel_rivals_quota import _Http, _Redis
from shared.tests.test_marvel_rivals_season import PROFILES, STATS

_TAG = itertools.count()


class MarvelRivalsNativeRanksDbTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        self.uid = f"9{os.getpid():07d}{next(_TAG):03d}"
        now = datetime.now(UTC)
        async with self.Session() as s:
            user = models.User(name=f"mrnr-{self.uid}")
            s.add(user)
            await s.flush()
            account = models.SocialAccount(
                user_id=user.id, provider="marvel_rivals", username=self.uid, username_normalized=self.uid
            )
            s.add(account)
            await s.flush()
            s.add_all(
                [
                    models.RankAccountState(
                        discipline="marvel_rivals",
                        social_account_id=account.id,
                        handle=self.uid,
                        last_success_at=now - timedelta(hours=6),
                    ),
                    models.UserRankSnapshot(
                        discipline="marvel_rivals",
                        user_id=user.id,
                        social_account_id=account.id,
                        handle=self.uid,
                        division="Gold",
                        tier=1,
                        lp=3850,
                        rank_value=3850,
                        season=23,
                        is_ranked=True,
                        captured_at=now - timedelta(days=1),
                        source="scheduled",
                    ),
                ]
            )
            await s.commit()
            self.user_id, self.account_id = user.id, account.id

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(models.User).where(models.User.id == self.user_id))
            await s.commit()
        await self.engine.dispose()

    async def _native_ranks_after(self, status: int, body: object) -> dict[int, dict[str, int]]:
        http = _Http({STATS: (200, {"season": 23}, None), f"GET /player/{self.uid}": (status, body, None)})
        await collector.process_fetch(
            {"social_account_id": self.account_id}, redis=_Redis(), http=http, session_factory=self.Session
        )
        async with self.Session() as s:
            return await native_ranks(s, [self.user_id])

    async def test_hiding_the_profile_takes_the_stored_rank_away(self) -> None:
        self.assertEqual(await self._native_ranks_after(200, PROFILES["hidden"]), {})

    async def test_an_outage_leaves_the_stored_rank(self) -> None:
        self.assertEqual(await self._native_ranks_after(503, {}), {self.user_id: dict.fromkeys(roles(), 3850)})

    async def test_an_open_profile_replaces_it(self) -> None:
        self.assertEqual(
            await self._native_ranks_after(200, PROFILES["open"]), {self.user_id: dict.fromkeys(roles(), 4746)}
        )
