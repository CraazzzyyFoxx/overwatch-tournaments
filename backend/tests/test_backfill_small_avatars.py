"""The one-time copies of the avatars uploaded before the release that makes them."""

from __future__ import annotations

import asyncio
import io

from PIL import Image

from scripts.backfill_small_avatars import backfill


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (300, 300), "red").save(out, "PNG")
    return out.getvalue()


class _S3:
    def __init__(self, *, broken: bool = False) -> None:
        self.broken = broken
        self.files = {
            "avatars/users/1/a.png": _png(),
            "avatars/users/2/b.png": _png(),
            "avatars/users/2/b.small.webp": b"already here",
            "avatars/players/3/c.gif": b"not a picture",
            "avatars/players/4/d.png": _png(),
            "avatars/teams/5/e.png": _png(),
        }

    async def list_objects(self, prefix: str) -> list[str]:
        return [key for key in self.files if key.startswith(prefix)]

    async def get_object(self, key: str) -> bytes | None:
        return self.files.get(key)

    async def put_object(self, key: str, data: bytes, content_type: str, *, public: bool) -> bool:
        if not self.broken:
            self.files[key] = data
        return not self.broken


def _run(s3: _S3, *, dry_run: bool = False) -> int:
    return asyncio.run(backfill(s3, dry_run=dry_run))  # type: ignore[arg-type]


def test_only_the_missing_copies_are_made_and_a_second_run_makes_none(capsys) -> None:
    s3 = _S3()
    before = set(s3.files)

    assert _run(s3) == 0  # the unreadable file is named, not a failure

    assert set(s3.files) - before == {"avatars/users/1/a.small.webp", "avatars/players/4/d.small.webp"}
    assert s3.files["avatars/users/2/b.small.webp"] == b"already here"
    assert "cannot read avatars/players/3/c.gif" in capsys.readouterr().out

    assert _run(s3) == 0
    assert "made: 0 copies" in capsys.readouterr().out


def test_a_dry_run_stores_nothing(capsys) -> None:
    s3 = _S3()
    before = dict(s3.files)

    assert _run(s3, dry_run=True) == 0

    assert s3.files == before
    assert "to make: 2 copies" in capsys.readouterr().out


def test_a_copy_that_failed_to_store_is_counted() -> None:
    assert _run(_S3(broken=True)) == 2
