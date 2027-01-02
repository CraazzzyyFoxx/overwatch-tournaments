"""``migrations/env.py`` bounds every lock wait of a migration, unless the revision chose its own limit."""

from __future__ import annotations

import shutil
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.engine import make_url

from shared.testing.db import ensure_test_postgres, postgres_psycopg_url

_REVISION = """
from alembic import op

revision, down_revision = {revision!r}, {parent!r}
branch_labels = depends_on = None


def seen(step):
    op.execute(f"INSERT INTO seen VALUES ('{{step}}', current_setting('lock_timeout'))")


def upgrade():
{body}
"""


def test_lock_waits_are_bounded_by_default(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ensure_test_postgres()
    shutil.copy(Path(__file__).resolve().parents[1] / "migrations" / "env.py", tmp_path)
    (tmp_path / "versions").mkdir()
    bodies = (
        """
    op.execute("CREATE TABLE seen (step text, value text)")
    seen("default")
    op.execute("SET LOCAL lock_timeout = '30s'")
    seen("own")
""",
        """
    with op.get_context().autocommit_block():
        seen("autocommit")
""",
        """
    seen("after the block")
""",
    )
    for number, body in enumerate(bodies, 1):
        parent = f"r{number - 1}" if number > 1 else None
        (tmp_path / "versions" / f"r{number}.py").write_text(
            _REVISION.format(revision=f"r{number}", parent=parent, body=body)
        )
    config = Config()
    config.set_main_option("script_location", str(tmp_path))

    admin = sa.create_engine(postgres_psycopg_url(), isolation_level="AUTOCOMMIT")
    name = f"migration_env_{uuid4().hex[:12]}"
    url = make_url(postgres_psycopg_url()).set(database=name)
    with admin.connect() as conn:
        conn.execute(sa.text(f"CREATE DATABASE {name}"))
    try:
        monkeypatch.setenv("DATABASE_URL", url.render_as_string(hide_password=False))
        command.upgrade(config, "head")
        scratch = sa.create_engine(url, poolclass=sa.NullPool)
        with scratch.connect() as conn:
            seen = dict(conn.execute(sa.text("SELECT step, value FROM seen")).all())
    finally:
        with admin.connect() as conn:
            conn.execute(sa.text(f"DROP DATABASE {name} WITH (FORCE)"))
        admin.dispose()

    assert seen == {"default": "5s", "own": "30s", "autocommit": "0", "after the block": "5s"}
