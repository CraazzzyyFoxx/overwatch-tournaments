"""The 128 px copy stored beside an uploaded avatar of an account or a player."""

from __future__ import annotations

import io
import struct
import zlib
from contextlib import asynccontextmanager
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock

from PIL import Image

from shared.clients.s3 import S3Client, StorageUnavailableError
from shared.clients.s3.upload import delete_old_avatar, upload_avatar


def _file(image: Image.Image, file_format: str, **options: object) -> bytes:
    out = io.BytesIO()
    image.save(out, file_format, **options)
    return out.getvalue()


def _png_header(width: int, height: int) -> bytes:
    ihdr = b"IHDR" + struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + ihdr + struct.pack(">I", zlib.crc32(ihdr))


class SmallCopy(IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.stored: dict[str, bytes] = {}
        self.types: dict[str, str] = {}
        self.fail_on = ""

        async def put_object(key: str, data: bytes, content_type: str, *, public: bool) -> bool:
            assert public
            if self.fail_on and key.endswith(self.fail_on):
                raise StorageUnavailableError()
            self.stored[key], self.types[key] = data, content_type
            return True

        self.s3 = MagicMock(put_object=put_object, get_public_url=lambda key: f"https://cdn.test/{key}")

    async def _upload(self, data: bytes, content_type: str, entity_type: str = "users"):
        return await upload_avatar(
            self.s3,
            entity_type=entity_type,  # type: ignore[arg-type]
            entity_id=138,
            file_data=data,
            content_type=content_type,
        )

    async def _copy(self, data: bytes, content_type: str, entity_type: str = "users") -> Image.Image:
        """Upload ``data`` and open the copy stored beside it."""
        result = await self._upload(data, content_type, entity_type)
        self.assertTrue(result.success, result.error)
        self.assertEqual(data, self.stored[result.key])
        self.assertEqual(f"https://cdn.test/{result.key}", result.public_url)
        small_key = result.key.rsplit(".", 1)[0] + ".small.webp"
        self.assertEqual({result.key, small_key}, set(self.stored))
        self.assertEqual("image/webp", self.types[small_key])
        small = Image.open(io.BytesIO(self.stored[small_key]))
        self.assertEqual("WEBP", small.format)
        return small

    async def test_png_keeps_ratio_and_alpha(self):
        picture = Image.new("RGBA", (600, 300), (255, 0, 0, 255))
        picture.paste((0, 0, 0, 0), (0, 0, 300, 300))

        small = await self._copy(_file(picture, "PNG"), "image/png", "players")

        self.assertEqual((128, 64), small.size)
        self.assertEqual(0, small.convert("RGBA").getpixel((10, 32))[3])
        self.assertEqual(255, small.convert("RGBA").getpixel((118, 32))[3])

    async def test_a_small_picture_is_not_enlarged(self):
        self.assertEqual((40, 20), (await self._copy(_file(Image.new("RGB", (40, 20)), "PNG"), "image/png")).size)

    async def test_jpeg_with_an_orientation_comes_out_upright(self):
        # Stored on its side: red on the left becomes red on top after the 90 degree clockwise turn of orientation 6.
        picture = Image.new("RGB", (600, 300), (0, 0, 255))
        picture.paste((255, 0, 0), (0, 0, 300, 300))
        exif = Image.Exif()
        exif[0x0112] = 6

        small = (await self._copy(_file(picture, "JPEG", exif=exif), "image/jpeg")).convert("RGB")

        self.assertEqual((64, 128), small.size)
        red, _, blue = small.getpixel((32, 10))
        self.assertGreater(red, blue)

    async def test_an_animation_becomes_its_first_frame(self):
        frames = [Image.new("RGB", (300, 300), colour) for colour in ("red", "lime", "blue")]
        data = _file(frames[0], "GIF", save_all=True, append_images=frames[1:], duration=50)

        small = await self._copy(data, "image/gif")

        self.assertEqual(1, getattr(small, "n_frames", 1))
        red, green, blue = small.convert("RGB").getpixel((64, 64))
        self.assertGreater(red, 200)
        self.assertLess(green + blue, 60)

    async def test_a_picture_nobody_can_decode_is_refused_before_anything_is_stored(self):
        whole = _file(Image.effect_noise((300, 300), 50), "PNG")
        for name, data in {
            "gigapixel header": _png_header(40_000, 25_000),
            # A whole picture, so that only the cap can refuse it.
            "over the cap": _file(Image.new("1", (4097, 4096)), "PNG"),
            "garbage after the signature": b"\x89PNG\r\n\x1a\n" + b"\x00" * 64,
            "cut short": whole[: len(whole) // 2],
        }.items():
            with self.subTest(name):
                result = await self._upload(data, "image/png")

                self.assertFalse(result.success)
                self.assertTrue(result.error)
                self.assertEqual({}, self.stored)

    async def test_a_team_logo_gets_no_copy(self):
        result = await self._upload(_file(Image.new("RGB", (300, 300)), "PNG"), "image/png", "teams")

        self.assertEqual({result.key}, set(self.stored))

    async def test_the_avatar_survives_a_copy_that_failed_to_upload(self):
        self.fail_on = ".small.webp"

        result = await self._upload(_file(Image.new("RGB", (300, 300)), "PNG"), "image/png")

        self.assertTrue(result.success)
        self.assertEqual({result.key}, set(self.stored))


class Cleanup(IsolatedAsyncioTestCase):
    async def test_the_kept_avatar_keeps_its_copy(self):
        prefix = "avatars/users/138/"
        s3 = S3Client(access_key="k", secret_key="s", endpoint_url="http://minio", bucket_name="aqt")
        keys = [f"{prefix}{name}" for name in ("old.gif", "old.small.webp", "new.png", "new.small.webp")]
        fake = MagicMock(
            list_objects_v2=AsyncMock(return_value={"Contents": [{"Key": key} for key in keys]}),
            delete_objects=AsyncMock(return_value={}),
        )

        @asynccontextmanager
        async def _fake_client():
            yield fake

        s3._client = _fake_client  # type: ignore[method-assign]

        await delete_old_avatar(s3, entity_type="users", entity_id=138, keep=f"{prefix}new.png")

        deleted = [item["Key"] for item in fake.delete_objects.await_args.kwargs["Delete"]["Objects"]]
        self.assertEqual([f"{prefix}old.gif", f"{prefix}old.small.webp"], deleted)
