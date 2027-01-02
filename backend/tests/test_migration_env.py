"""``migrations/env.py`` on real databases: the lock limit of a migration, and a database older than the baseline."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from alembic.util import CommandError
from sqlalchemy.engine import make_url

from shared.testing.db import ensure_test_postgres, postgres_psycopg_url

_MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"

_REVISION = """
from alembic import op

revision, down_revision = {revision!r}, {parent!r}
branch_labels = depends_on = None


def seen(step):
    op.execute(f"INSERT INTO seen VALUES ('{{step}}', current_setting('lock_timeout'))")


def upgrade():
{body}
"""


@pytest.fixture
def scratch(monkeypatch: pytest.MonkeyPatch) -> Iterator[sa.Engine]:
    """An empty database, and the one that ``env.py`` connects to."""
    ensure_test_postgres()
    admin = sa.create_engine(postgres_psycopg_url(), isolation_level="AUTOCOMMIT")
    name = f"migration_env_{uuid4().hex[:12]}"
    url = make_url(postgres_psycopg_url()).set(database=name)
    with admin.connect() as conn:
        conn.execute(sa.text(f"CREATE DATABASE {name}"))
    monkeypatch.setenv("DATABASE_URL", url.render_as_string(hide_password=False))
    try:
        yield sa.create_engine(url, poolclass=sa.NullPool)
    finally:
        with admin.connect() as conn:
            conn.execute(sa.text(f"DROP DATABASE {name} WITH (FORCE)"))
        admin.dispose()


def _config(location: Path) -> Config:
    config = Config()
    config.set_main_option("script_location", str(location))
    return config


def test_lock_waits_are_bounded_by_default(tmp_path: Path, scratch: sa.Engine) -> None:
    shutil.copy(_MIGRATIONS / "env.py", tmp_path)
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

    command.upgrade(_config(tmp_path), "head")

    with scratch.connect() as conn:
        seen = dict(conn.execute(sa.text("SELECT step, value FROM seen")).all())
    assert seen == {"default": "5s", "own": "30s", "autocommit": "0", "after the block": "5s"}


def test_a_database_older_than_the_baseline_is_refused_untouched(scratch: sa.Engine) -> None:
    """Its tables exist and its revision is gone: building the baseline over it, or stamping it, would lose changes."""
    with scratch.begin() as conn:
        conn.execute(sa.text("CREATE TABLE alembic_version (version_num varchar(32) PRIMARY KEY)"))
        conn.execute(sa.text("INSERT INTO alembic_version VALUES ('oddsstep01')"))

    with pytest.raises(CommandError, match="Can't locate revision identified by 'oddsstep01'"):
        command.upgrade(_config(_MIGRATIONS), "head")

    with scratch.connect() as conn:
        assert conn.scalar(sa.text("SELECT version_num FROM alembic_version")) == "oddsstep01"
        assert sa.inspect(conn).get_table_names() == ["alembic_version"]
        schemas = set(sa.inspect(conn).get_schema_names())
    assert schemas == {"information_schema", "public"}
