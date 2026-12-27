"""A query leaves a span: the instrumentor only logs an error when it does not support the installed SQLAlchemy.

It instruments once per process and keeps the global provider, so this runs in a subprocess.
"""

from __future__ import annotations

import json
import subprocess
import sys
from unittest import TestCase

_PROBE = """
import json

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from sqlalchemy import create_engine, text

from shared.observability.tracing import instrument_sqlalchemy

exporter = InMemorySpanExporter()
provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(exporter))
trace.set_tracer_provider(provider)

engines = (create_engine("sqlite://"), create_engine("sqlite://"))
instrument_sqlalchemy(engines)
for number, engine in enumerate(engines):
    with engine.connect() as connection:
        connection.execute(text(f"SELECT {number}"))
print(json.dumps([span.attributes.get("db.statement") for span in exporter.get_finished_spans()]))
"""


class SqlalchemyTracingTests(TestCase):
    def test_a_query_on_every_engine_leaves_a_span(self) -> None:
        run = subprocess.run([sys.executable, "-c", _PROBE], capture_output=True, text=True, timeout=60)
        self.assertEqual(0, run.returncode, run.stderr)
        statements = json.loads(run.stdout.splitlines()[-1])
        for number in range(2):
            self.assertIn(f"SELECT {number}", statements, run.stderr)
