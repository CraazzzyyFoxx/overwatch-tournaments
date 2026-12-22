"""Uploads the bot's application emoji: ``python -m src.tools.emoji_sync [--dry-run]``.

Renderers name an emoji and the bot resolves it (``src.ui``,
``src.interactions.emoji``); until one is uploaded every surface falls back to
Unicode or to words. This fills the application's emoji slots from
``assets/emoji/`` -- the bot's own set, which ``frontend/scripts/gen-discord-emoji.mjs``
renders -- plus what every game's module brings (:meth:`DisciplineLook.pictures`),
read from the repo's ``frontend/public``: its role icons, filled with the role's
colour (``ow_tank``), and its ladder's emblems (``div_ow_gold_3``,
``div_deadlock_mystic``).

Run it once per application (dev and prod are different applications with
different emoji ids, which is exactly why no id is ever hard-coded); normally
the one-shot ``discord-emoji`` compose service does.

Existing names are left alone: Discord has no "replace", so re-uploading one
means deleting it first, and a deleted emoji blanks out every message already
posted with it. Delete it by hand in the developer portal if a picture must
change.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import discord
from PIL import Image

from shared.disciplines import DISCIPLINES
from src.core.config import Settings
from src.discipline_look import DisciplineLook
from src.role_art import emoji_png
from src.ui import EMOJI, EMOJI_PREFIX

#: ``backend/discord-service/src/tools/emoji_sync.py`` -> the repo root. Resolved
#: from this file, not from the shell's CWD: the tool is run from wherever. In
#: the image the service sits at ``/app/discord-service``, so the root is ``/``
#: and the compose service mounts the checkout's ``frontend/public`` there.
_SERVICE = Path(__file__).resolve().parents[2]
_REPO = _SERVICE.parents[1]

_PUBLIC = _REPO / "frontend" / "public"
_ASSETS = _SERVICE / "assets" / "emoji"

_SUFFIXES = (".png", ".gif", ".webp")

#: Discord's own cap on an emoji upload.
_MAX_BYTES = 256 * 1024

#: Discord's cap on application emoji. Blowing through it fails every upload
#: past the limit, so the plan says so before a single one is attempted.
_MAX_EMOJI = 2000


@dataclass(frozen=True, slots=True)
class Picture:
    """One upload's source: a file as it is, or its silhouette filled with ``tint``."""

    path: Path
    tint: str | None = None

    def read(self) -> bytes:
        if self.tint is None:
            return self.path.read_bytes()
        with Image.open(self.path) as source:
            return emoji_png(source, self.tint)


def _game_pictures() -> dict[str, Picture]:
    return {
        name: Picture(_PUBLIC / path.lstrip("/"), tint)
        for code in DISCIPLINES
        for name, path, tint in DisciplineLook.of(code).pictures()
    }


def _collect(extra_dirs: Sequence[Path]) -> dict[str, Picture]:
    """Emoji name -> the picture to upload for it.

    Later sources win: a file in ``assets/emoji`` (or a ``--dir``) named like a
    role icon or a rank badge overrides the module's, which is the point of the
    directory.
    """
    found = _game_pictures()
    for directory in (_ASSETS, *extra_dirs):
        for path in sorted(directory.glob("*")):
            if path.is_file() and path.suffix.lower() in _SUFFIXES:
                found[path.stem.lower()] = Picture(path)
    return found


def _plan(extra_dirs: Sequence[Path], existing: set[str]) -> tuple[list[tuple[str, Picture]], list[str]]:
    """What to upload, and one line per name that is not uploaded and why."""
    nameable = EMOJI.keys() | _game_pictures().keys()
    uploads: list[tuple[str, Picture]] = []
    notes: list[str] = []
    for name, picture in sorted(_collect(extra_dirs).items(), key=lambda item: item[0]):
        path = picture.path
        if name not in nameable:
            notes.append(f"skip {name}: not an emoji any card can name ({path})")
        elif name in existing:
            notes.append(f"skip {name}: already uploaded")
        elif not path.is_file():
            notes.append(f"skip {name}: no picture at {path}")
        elif path.stat().st_size > _MAX_BYTES:
            notes.append(f"skip {name}: {path.stat().st_size // 1024} KiB is over Discord's 256 KiB ({path})")
        else:
            uploads.append((name, picture))
    return uploads, notes


async def _run(*, dry_run: bool, extra_dirs: Sequence[Path]) -> int:
    """Upload what is missing; the number of uploads Discord refused (0 = all good)."""
    settings = Settings()
    # Through the egress proxy, like the bot itself: the production host does not
    # reach Discord directly.
    client = discord.Client(intents=discord.Intents.none(), proxy=settings.proxy_url)
    # REST only: login fills in the application id, which is all the emoji
    # endpoints need. No gateway session, so running this next to the live bot
    # does not disturb it.
    await client.login(settings.discord_token)
    try:
        # The registry keys emoji by bare name; the application knows them with
        # the ``owt_`` prefix. Other emoji in the application are not ours.
        existing = {
            item.name[len(EMOJI_PREFIX) :]
            for item in await client.fetch_application_emojis()
            if item.name.startswith(EMOJI_PREFIX)
        }
        uploads, notes = _plan(extra_dirs, existing)
        for note in notes:
            print(note)
        if len(existing) + len(uploads) > _MAX_EMOJI:
            print(
                f"warning: {len(existing)} + {len(uploads)} is over Discord's {_MAX_EMOJI}-emoji cap for one "
                f"application; the uploads past it will be refused"
            )
        uploaded = refused = 0
        for name, picture in uploads:
            if dry_run:
                print(f"would upload {EMOJI_PREFIX}{name} from {picture.path}")
                continue
            try:
                await client.create_application_emoji(name=EMOJI_PREFIX + name, image=picture.read())
            except discord.HTTPException as exc:
                print(f"failed {EMOJI_PREFIX}{name}: HTTP {exc.status} {exc.text}")
                refused += 1
                continue
            uploaded += 1
            print(f"uploaded {EMOJI_PREFIX}{name} from {picture.path}")
        verb = "would upload" if dry_run else "uploaded"
        print(
            f"{len(existing)} already in the application, {verb} {len(uploads) if dry_run else uploaded}, "
            f"refused {refused}"
        )
        return refused
    finally:
        await client.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="print the plan, upload nothing")
    parser.add_argument(
        "--dir",
        dest="dirs",
        action="append",
        type=Path,
        default=[],
        metavar="PATH",
        help="another directory of <name>.png|gif|webp files (repeatable)",
    )
    args = parser.parse_args()
    # Non-zero when Discord refused an upload, so a one-shot container run of
    # this tool shows up as failed instead of exiting clean over a half set.
    return 1 if asyncio.run(_run(dry_run=args.dry_run, extra_dirs=args.dirs)) else 0


if __name__ == "__main__":
    sys.exit(main())
