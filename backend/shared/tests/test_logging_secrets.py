"""A request's URL can carry an API key, so no service may log it."""

import subprocess
import sys
from pathlib import Path

import pytest

# In a process of its own: `setup_logging` replaces the handlers of the whole process.
SCRIPT = """
import sys

import httpx

from shared.observability import setup_logging

setup_logging("test", log_level=sys.argv[2], logs_root_path=sys.argv[1])
transport = httpx.MockTransport(lambda request: httpx.Response(200))
with httpx.Client(transport=transport) as client:
    client.get("https://api.example.com/v2/", params={"key": "s3cret"})
"""


@pytest.mark.parametrize("level", ["info", "debug"])
def test_request_url_is_not_logged(tmp_path: Path, level: str) -> None:
    run = subprocess.run(
        [sys.executable, "-c", SCRIPT, str(tmp_path), level],
        cwd=Path(__file__).parents[2],
        capture_output=True,
        text=True,
        check=True,
    )
    logged = run.stdout + run.stderr + (tmp_path / "test.log").read_text()

    assert "Logging initialized" in logged
    assert "s3cret" not in logged
