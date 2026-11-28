"""A spent Challonge request quota says until when, not just "429"."""

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from shared.clients.challonge import _check_response
from shared.core.errors import ApiHTTPException


def test_a_spent_quota_names_when_it_refills() -> None:
    resp = httpx.Response(429, headers={"Retry-After": "2592000"})
    with pytest.raises(ApiHTTPException) as caught:
        _check_response(resp, "Tournament", 5)
    until = datetime.now(UTC) + timedelta(days=30)
    detail = caught.value.detail[0]
    assert (caught.value.status_code, detail["code"]) == (503, "challonge_unavailable")
    assert f"request limit reached until {until:%Y-%m-%d}" in detail["msg"]


def test_a_429_without_retry_after_keeps_the_status() -> None:
    with pytest.raises(ApiHTTPException) as caught:
        _check_response(httpx.Response(429), "Tournament", 5)
    assert caught.value.detail[0]["msg"] == "Tournament with id 5 — Challonge returned 429."
