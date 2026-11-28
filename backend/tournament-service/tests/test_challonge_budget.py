"""The Challonge request budget: answered calls count over the window, Challonge's 429 blocks until it said."""

from __future__ import annotations

from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import fakeredis

from shared.core.errors import ApiHTTPException
from src.services.challonge import budget as budget_module


class ChallongeBudgetTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.redis = fakeredis.FakeAsyncRedis(decode_responses=True)
        self.patch = patch.object(budget_module, "_redis", AsyncMock(return_value=self.redis))
        self.patch.start()
        self.settings = patch.object(
            budget_module.config,
            "settings",
            SimpleNamespace(challonge_request_limit=5, challonge_request_window_days=30),
        )
        self.settings.start()
        self.budget = budget_module.ChallongeRequestBudget()

    async def asyncTearDown(self) -> None:
        self.settings.stop()
        self.patch.stop()
        await self.redis.aclose()

    async def status(self, sources: int = 2):  # noqa: ANN201
        return await self.budget.status(SimpleNamespace(scalar=AsyncMock(return_value=sources)), 7)

    async def test_answered_calls_spend_the_quota_and_an_import_costs_two_per_source(self) -> None:
        for _ in range(3):
            await self.budget.before()
            await self.budget.after(200, None)
        status = await self.status()
        self.assertEqual(
            (5, 3, 2, None, 4), (status.limit, status.used, status.remaining, status.spent_until, status.import_cost)
        )

    async def test_challonges_429_refuses_every_call_until_it_refills(self) -> None:
        await self.budget.after(429, 3600)
        with self.assertRaises(ApiHTTPException) as caught:
            await self.budget.before()
        self.assertEqual(429, caught.exception.status_code)
        status = await self.status(sources=0)
        self.assertEqual((0, 0, 2), (status.used, status.remaining, status.import_cost))
        self.assertIsNotNone(status.spent_until)
