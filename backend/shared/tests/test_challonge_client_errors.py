"""A spent Challonge request quota is a 429 that says until when; the budget sees every answered call."""

from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase

import httpx
import pytest

from shared.clients.challonge import ChallongeClient, _check_response
from shared.core.errors import ApiHTTPException


def test_a_spent_quota_names_when_it_refills() -> None:
    resp = httpx.Response(429, headers={"Retry-After": "2592000"})
    with pytest.raises(ApiHTTPException) as caught:
        _check_response(resp, "Tournament", 5)
    until = datetime.now(UTC) + timedelta(days=30)
    detail = caught.value.detail[0]
    assert (caught.value.status_code, detail["code"]) == (429, "challonge_quota_exhausted")
    assert f"request limit reached until {until:%Y-%m-%d}" in detail["msg"]
    assert int((caught.value.headers or {})["Retry-After"]) > 2591000


def test_a_429_without_retry_after_stays_a_transient_503() -> None:
    with pytest.raises(ApiHTTPException) as caught:
        _check_response(httpx.Response(429), "Tournament", 5)
    assert (caught.value.status_code, caught.value.detail[0]["code"]) == (503, "challonge_unavailable")


class _Budget:
    def __init__(self, *, spent: bool = False) -> None:
        self.spent = spent
        self.answers: list[tuple[int, int | None]] = []

    async def before(self) -> None:
        if self.spent:
            raise ApiHTTPException(status_code=429, detail=[])

    async def after(self, status_code: int, retry_after: int | None) -> None:
        self.answers.append((status_code, retry_after))


def _client(budget: _Budget, answer: httpx.Response) -> ChallongeClient:
    client = ChallongeClient(username="u", api_key="k", budget=budget)
    client._http = httpx.AsyncClient(
        base_url="https://api.challonge.com/v1/", transport=httpx.MockTransport(lambda _request: answer)
    )
    return client


class BudgetHookTests(IsolatedAsyncioTestCase):
    async def test_the_budget_records_every_answer_and_blocks_a_spent_quota(self) -> None:
        budget = _Budget()
        await _client(budget, httpx.Response(200, json=[])).fetch_matches(5)
        with pytest.raises(ApiHTTPException):
            await _client(budget, httpx.Response(429, headers={"Retry-After": "60"})).fetch_matches(5)
        assert budget.answers == [(200, None), (429, 60)]

        budget.spent = True
        with pytest.raises(ApiHTTPException) as caught:
            await _client(budget, httpx.Response(200, json=[])).fetch_matches(5)
        assert caught.value.status_code == 429
        assert len(budget.answers) == 2, "a spent quota makes no request"
