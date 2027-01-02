"""A worker's metrics port: ``GET /health`` reflects the broker connection and the consumers, not that Python is up, and
``/metrics`` carries the event loop's worst lag and the DB pools."""

from __future__ import annotations

import asyncio
import socket
import time
import urllib.error
import urllib.request
from types import SimpleNamespace

from prometheus_client.parser import text_string_to_metric_families
from sqlalchemy import create_engine
from sqlalchemy.pool import QueuePool

from shared.observability import Readiness, start_worker_metrics_server, worker


class _Broker:
    def __init__(self, *, connected: bool = True, running: tuple[bool, ...] = (True, True)) -> None:
        self.connected = connected
        self.subscribers = [SimpleNamespace(queue=f"q{i}", running=state) for i, state in enumerate(running)]

    async def ping(self, timeout: float) -> bool:
        return self.connected


def _probe(readiness: Readiness) -> tuple[bool, str]:
    """Ask from a foreign thread while a loop runs, as the metrics listener does."""

    async def main() -> tuple[bool, str]:
        readiness.bind()
        readiness.serving(True)
        return await asyncio.to_thread(readiness)

    return asyncio.run(main())


def test_not_ready_until_the_process_says_it_is_serving() -> None:
    readiness = Readiness(_Broker())

    assert readiness() == (False, "not serving")

    async def main() -> tuple[bool, str]:
        readiness.bind()
        return await asyncio.to_thread(readiness)

    assert asyncio.run(main()) == (False, "not serving")


def test_ready_when_the_broker_answers_and_every_consumer_runs() -> None:
    assert _probe(Readiness(_Broker())) == (True, "ok")


def test_not_ready_when_the_broker_is_unreachable() -> None:
    assert _probe(Readiness(_Broker(connected=False))) == (False, "broker unreachable")


def test_not_ready_when_a_consumer_stopped() -> None:
    ok, detail = _probe(Readiness(_Broker(running=(True, False))))

    assert not ok and detail == "consumers not running: q1"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


async def _get(url: str) -> str:
    def read() -> str:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.read().decode()

    return await asyncio.to_thread(read)


def _start(monkeypatch, *, ready, service: str = "test-svc", engines=()) -> str:
    monkeypatch.setattr(worker, "_metrics_server_started", False)
    port = _free_port()
    start_worker_metrics_server(port, service=service, engines=dict(engines), ready=ready)
    return f"http://127.0.0.1:{port}"


def test_the_metrics_listener_answers_health_with_the_probe_and_still_serves_metrics(monkeypatch) -> None:
    state = {"ok": False}

    async def main() -> None:
        base = _start(monkeypatch, ready=lambda: (state["ok"], "ok" if state["ok"] else "starting"))
        try:
            await _get(f"{base}/health")
            raise AssertionError("an unready process answered 200")
        except urllib.error.HTTPError as exc:
            assert exc.code == 503 and exc.read() == b"starting"

        state["ok"] = True
        assert await _get(f"{base}/health") == "ok"
        assert "worker_messages_received_total" in await _get(f"{base}/metrics")

    asyncio.run(main())


def _samples(exposition: str, metric: str, service: str) -> dict[str | None, float]:
    """``metric``'s values of ``service`` by their ``engine`` label."""
    return {
        sample.labels.get("engine"): sample.value
        for family in text_string_to_metric_families(exposition)
        for sample in family.samples
        if sample.name == metric and sample.labels.get("service") == service
    }


def test_a_stall_between_two_scrapes_is_reported_once_at_its_full_length(monkeypatch) -> None:
    monkeypatch.setattr(worker, "_LAG_SAMPLE_SECONDS", 0.01)

    async def main() -> None:
        base = _start(monkeypatch, ready=lambda: (True, "ok"), service="stall-svc")
        await asyncio.sleep(0.05)
        time.sleep(0.5)  # noqa: ASYNC251 -- the blocking call under test
        await asyncio.sleep(0.2)  # many punctual samples later ...
        await _get(f"{base}/health")  # ... and a healthcheck, which is no scrape

        assert _samples(await _get(f"{base}/metrics"), "event_loop_lag_seconds", "stall-svc")[None] >= 0.4
        await asyncio.sleep(0.05)
        assert _samples(await _get(f"{base}/metrics"), "event_loop_lag_seconds", "stall-svc")[None] < 0.4

    asyncio.run(main())


def test_every_engine_of_the_process_exports_its_own_pool(monkeypatch) -> None:
    def engine(size: int, overflow: int):
        return create_engine("sqlite://", poolclass=QueuePool, pool_size=size, max_overflow=overflow)

    engines = {"main": engine(2, 1), "olap": engine(1, 0)}

    async def main() -> str:
        base = _start(monkeypatch, ready=lambda: (True, "ok"), service="pool-svc", engines=engines)
        with engines["main"].connect(), engines["main"].connect(), engines["main"].connect():
            return await _get(f"{base}/metrics")

    exposition = asyncio.run(main())
    assert _samples(exposition, "db_pool_checked_out", "pool-svc") == {"main": 3, "olap": 0}
    assert _samples(exposition, "db_pool_overflow", "pool-svc") == {"main": 1, "olap": 0}
    assert _samples(exposition, "db_pool_size", "pool-svc") == {"main": 2, "olap": 1}
    assert _samples(exposition, "db_pool_max_overflow", "pool-svc") == {"main": 1, "olap": 0}
