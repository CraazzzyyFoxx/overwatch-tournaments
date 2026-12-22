"""``emoji_sync``: the names the upload gives, which must be the names the cards ask for."""

from __future__ import annotations

import io
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image  # noqa: E402

from shared.disciplines import DISCIPLINES  # noqa: E402
from shared.division_grid import ladder_grid  # noqa: E402
from src.discipline_look import NEUTRAL_TINT, DisciplineLook  # noqa: E402
from src.tools.emoji_sync import _collect, _plan  # noqa: E402
from src.ui import EMOJI, SHORTCODE  # noqa: E402


def _names(text: str) -> list[str]:
    return [match[1] for match in SHORTCODE.finditer(text)]


class CollectTests(TestCase):
    def test_every_ladder_emblem_has_a_picture_under_a_name_of_its_own(self) -> None:
        """A card badges a rank on its game's own ladder: a name the upload has no picture for shows a blank, and a
        name two emblems share (two ladders share tier names) shows one game's rank with the other's picture."""
        found = _collect([])
        owners: dict[str, tuple[str, str]] = {}
        for code in DISCIPLINES:
            ladder = ladder_grid(code)
            for tier in ladder.tiers if ladder is not None else ():
                with self.subTest(game=code, tier=tier.slug):
                    [name] = _names(DisciplineLook.of(code).badge(tier.rank_min))
                    self.assertEqual(owners.setdefault(name, (code, tier.icon_url)), (code, tier.icon_url))
                    self.assertTrue(found[name].path.is_file())

    def test_every_named_emoji_has_a_picture(self) -> None:
        self.assertEqual(set(EMOJI) - set(_collect([])), set())
        # ``game_<code>`` grows with the code; Discord takes 28 characters after ``owt_``.
        self.assertEqual([name for name in EMOJI if len(name) > 28], [])

    def test_a_role_icon_is_uploaded_in_the_roles_own_colour(self) -> None:
        """The modules' icons are white, which Discord's light theme swallows; an icon with no colour goes grey."""
        found = _collect([])
        for code, spec in DISCIPLINES.items():
            look = DisciplineLook.of(code)
            for role in spec.rated_dimension.roles:
                icon = look.role_icon(role.code)
                if not icon:
                    continue
                with self.subTest(game=code, role=role.code):
                    [name] = _names(icon)
                    with Image.open(io.BytesIO(found[name].read())) as image:
                        self.assertEqual((image.format, image.size), ("PNG", (128, 128)))
                        colours = {pixel[:3] for _count, pixel in image.getcolors(128 * 128) if pixel[3] > 0}
                    tint = (role.attrs.get("color") or NEUTRAL_TINT).removeprefix("#")
                    self.assertEqual(colours, {tuple(bytes.fromhex(tint))})

    def test_a_rerun_uploads_nothing_and_a_stray_file_is_not_an_emoji(self) -> None:
        everything = set(_collect([]))

        self.assertEqual({name for name, _picture in _plan([], set())[0]}, everything)
        self.assertEqual(_plan([], everything)[0], [])
        with TemporaryDirectory() as folder:
            (Path(folder) / "holiday_photo.png").write_bytes(b"a picture no card names")
            self.assertEqual({name for name, _picture in _plan([Path(folder)], set())[0]}, everything)
