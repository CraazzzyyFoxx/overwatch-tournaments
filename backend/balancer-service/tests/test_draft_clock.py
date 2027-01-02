from __future__ import annotations

import asyncio
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


import pytest  # noqa: E402
from loguru import logger  # noqa: E402

from shared.services.distributed_lock import (  # noqa: E402
    DistributedLockToken,
    renew_distributed_lock,
)
from src.domain.draft.errors import err  # noqa: E402
from src.services.draft import clock as draft_clock  # noqa: E402


def test_compute_sleep_none_expiry_is_renew_interval() -> None:
    assert draft_clock.compute_sleep_seconds(None, datetime.now(UTC)) == float(draft_clock.RENEW_INTERVAL_SECONDS)


def test_compute_sleep_future_expiry_positive() -> None:
    now = datetime.now(UTC)
    s = draft_clock.compute_sleep_seconds(now + timedelta(seconds=30), now)
    assert 29.0 < s <= 30.0


def test_compute_sleep_past_expiry_is_zero() -> None:
    now = datetime.now(UTC)
    assert draft_clock.compute_sleep_seconds(now - timedelta(seconds=5), now) == 0.0


class _FakeRedis:
    def __init__(self, store: dict[str, str]) -> None:
        self.store = store

    async def eval(self, script, numkeys, key, value, *args):  # noqa: ANN001, ANN002
        # Mirror the compare-and-pexpire Lua: act only if token matches.
        return 1 if self.store.get(key) == value else 0


def test_renew_succeeds_when_token_matches() -> None:
    redis = _FakeRedis({"draft:1:clock_owner": "tok"})
    token = DistributedLockToken(key="draft:1:clock_owner", value="tok")
    assert asyncio.run(renew_distributed_lock(redis, token, ttl_seconds=10)) is True


def test_renew_fails_when_token_lost() -> None:
    redis = _FakeRedis({"draft:1:clock_owner": "someone-else"})
    token = DistributedLockToken(key="draft:1:clock_owner", value="tok")
    assert asyncio.run(renew_distributed_lock(redis, token, ttl_seconds=10)) is False


def test_control_channel_and_lock_key() -> None:
    assert draft_clock.control_channel(7) == "draft:7:control"
    assert draft_clock.lock_key(7) == "draft:7:clock_owner"


class _OverdueBoard:
    """A live draft whose pick is overdue and whose every autopick raises ``error``; its rows expire on rollback."""

    def __init__(self, error: Exception) -> None:
        self.error = error
        self.attempts = 0
        self.status = "live"
        self.nudges: asyncio.Queue[dict] = asyncio.Queue()
        self.rolled_back = False

    # sessions_repo / picks_repo
    async def get(self, _session, row_id: int):  # noqa: ANN001, ANN202
        self.rolled_back = False
        if row_id == 1:
            return SimpleNamespace(id=1, status=self.status, current_pick_id=10, overtime_seconds=0)
        return _Pick(self)

    # selection
    async def autopick(self, *_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        self.attempts += 1
        raise self.error

    # session
    async def __aenter__(self):  # noqa: ANN204
        return self

    async def __aexit__(self, *_exc):  # noqa: ANN002, ANN204
        return False

    async def rollback(self) -> None:
        self.rolled_back = True

    # redis and its pubsub
    def pubsub(self):  # noqa: ANN201
        return self

    async def subscribe(self, _channel: str) -> None: ...

    async def unsubscribe(self, _channel: str) -> None: ...

    async def aclose(self) -> None: ...

    async def get_message(self, *, ignore_subscribe_messages: bool, timeout: float):  # noqa: ANN201, ASYNC109
        try:
            return await asyncio.wait_for(self.nudges.get(), timeout)
        except TimeoutError:
            return None


class _Pick:
    def __init__(self, board: _OverdueBoard) -> None:
        self._board = board
        self.status = "on_clock"
        self.clock_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        self.overtime_started_at = None
        self.version = 4

    @property
    def id(self) -> int:
        assert not self._board.rolled_back, "a rolled-back row is expired: reading it is an async lazy load"
        return 10


@pytest.fixture
def own_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    async def done(*_args, **_kwargs) -> bool:  # noqa: ANN002, ANN003
        return True

    for name in ("acquire_distributed_lock", "renew_distributed_lock", "release_distributed_lock"):
        monkeypatch.setattr(draft_clock, name, done)


@pytest.fixture
def errors():  # noqa: ANN201
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(message.record["message"]), level="ERROR")
    yield lines
    logger.remove(sink)


@pytest.mark.usefixtures("own_lock")
def test_a_failing_autopick_is_logged_and_retried_once_a_second_and_a_nudge_cuts_the_pause(errors: list[str]) -> None:
    board = _OverdueBoard(RuntimeError("no such column"))
    service = draft_clock.DraftClockService(sessions_repo=board, picks_repo=board, selection=board)  # type: ignore[arg-type]

    async def main() -> None:
        loop = asyncio.create_task(service.clock_loop(lambda: board, board, 1))  # type: ignore[arg-type, return-value]
        await asyncio.sleep(0.3)
        assert board.attempts == 1  # not a busy loop

        board.nudges.put_nowait({})  # extended, picked, paused: the board is re-read at once
        await asyncio.sleep(0.1)
        assert board.attempts == 2

        board.status = "cancelled"
        board.nudges.put_nowait({})
        await asyncio.wait_for(loop, 0.3)

    asyncio.run(main())
    assert errors == ["Draft autopick failed: session=1 pick=10"] * 2


@pytest.mark.parametrize(
    "code", ["draft_not_live", "pick_not_on_clock", "pick_already_resolved", "draft_pick_stale_version"]
)
def test_an_autopick_that_lost_the_race_is_silent(code: str, errors: list[str]) -> None:
    board = _OverdueBoard(err(code, "somebody was first"))
    service = draft_clock.DraftClockService(sessions_repo=board, picks_repo=board, selection=board)  # type: ignore[arg-type]

    assert asyncio.run(service.fire_autopick_if_expired(lambda: board, 1)) is False  # type: ignore[arg-type, return-value]
    assert board.attempts == 1
    assert errors == []
