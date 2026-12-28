"""A query leaves a span: the instrumentor only logs an error when it does not support the installed SQLAlchemy.

It instruments once per process and keeps the global provider, so this runs in a subprocess.
"""

from __future__ import annotations

import json
import subprocess
import sys
from unittest import TestCase

_PROBE = """
import asyncio
import json

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from sqlalchemy import create_engine, text
from sqlalchemy.util import greenlet_spawn

from shared.observability.tracing import instrument_sqlalchemy
from shared.observability.worker import observe_scheduled_job

exporter = InMemorySpanExporter()
provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(exporter))
trace.set_tracer_provider(provider)

engines = (create_engine("sqlite://"), create_engine("sqlite://"))
instrument_sqlalchemy(engines)


def query(engine, value):
    with engine.connect() as connection:
        connection.execute(text(f"SELECT {value}"))


async def jobs():
    # As an async session runs its queries: in a greenlet.
    async with observe_scheduled_job("quiet", traced=False):
        await greenlet_spawn(query, engines[0], 10)
    try:
        async with observe_scheduled_job("quiet", traced=False):
            raise ValueError("boom")
    except ValueError:
        pass
    async with observe_scheduled_job("loud"):
        await greenlet_spawn(query, engines[0], 11)


for number, engine in enumerate(engines):
    query(engine, number)
asyncio.run(jobs())
print(json.dumps([[span.name, span.attributes.get("db.statement")] for span in exporter.get_finished_spans()]))
"""


class SqlalchemyTracingTests(TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        run = subprocess.run([sys.executable, "-c", _PROBE], capture_output=True, text=True, timeout=60)
        if run.returncode != 0:
            raise AssertionError(run.stderr)
        spans = json.loads(run.stdout.splitlines()[-1])
        cls.log = run.stderr + run.stdout
        cls.names = [name for name, _ in spans]
        cls.statements = [statement for _, statement in spans]

    def test_a_query_on_every_engine_leaves_a_span(self) -> None:
        for number in range(2):
            self.assertIn(f"SELECT {number}", self.statements, self.log)

    def test_an_untraced_job_leaves_no_span_and_the_next_job_does(self) -> None:
        self.assertNotIn("SELECT 10", self.statements)
        self.assertNotIn("scheduled quiet", self.names)
        self.assertIn("SELECT 11", self.statements)
        self.assertIn("scheduled loud", self.names)

    def test_an_untraced_job_still_logs_its_failure(self) -> None:
        self.assertIn("Scheduled job failed", self.log)
        self.assertIn("boom", self.log)
