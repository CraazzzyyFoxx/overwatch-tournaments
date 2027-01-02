"""The two identity processes of one image report their metrics under their own compose service."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

SERVICE_ROOT = Path(__file__).resolve().parents[1]

# Runs the real startup hook up to the metrics server and prints the name it was given.
_STARTUP = """
import asyncio
from unittest.mock import AsyncMock, patch

import serve


class Reached(Exception):
    pass


def metrics_server(*_args, service, **_kwargs):
    print("service=" + service)
    raise Reached


async def main():
    with (
        patch.object(serve.broker, "connect", AsyncMock()),
        patch.object(serve, "declare_dead_letter_queue", AsyncMock()),
        patch.object(serve, "setup_sentry"),
        patch.object(serve, "setup_tracing"),
        patch.object(serve, "start_worker_metrics_server", metrics_server),
    ):
        try:
            await serve.setup_worker()
        except Reached:
            pass


asyncio.run(main())
"""


@pytest.mark.parametrize(
    ("role", "service"),
    [("all", "identity-svc"), ("core", "identity-svc"), ("credentials", "identity-auth-svc")],
)
def test_metrics_name_the_compose_service_of_the_role(role: str, service: str) -> None:
    # A new interpreter: the role is read when ``serve`` is imported.
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join([str(SERVICE_ROOT.parent), str(SERVICE_ROOT)]),
        "IDENTITY_RPC_ROLE": role,
    }
    done = subprocess.run(
        [sys.executable, "-c", _STARTUP], cwd=SERVICE_ROOT, env=env, capture_output=True, text=True, timeout=120
    )

    assert done.returncode == 0, done.stderr
    assert f"service={service}" in done.stdout.splitlines()
