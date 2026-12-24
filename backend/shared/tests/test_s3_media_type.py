"""A broadcast file's type comes from its bytes, never from its name or the client's header."""

from __future__ import annotations

import pytest

from shared.clients.s3 import detect_extension, detect_media_type

_EBML = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04\x42\xf3\x81\x08\x42\x82"


@pytest.mark.parametrize(
    ("data", "media_type", "extension"),
    [
        (b"\x89PNG\r\n\x1a\n....", "image/png", "png"),
        (b"\xff\xd8\xff\xe0....", "image/jpeg", "jpg"),
        (b"GIF89a....", "image/gif", "gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp", "webp"),
        (_EBML + b"\x84webm....", "video/webm", "webm"),
        (b"wOF2....", "font/woff2", "woff2"),
        (b"\x00\x01\x00\x00....", "font/ttf", "ttf"),
        (b"true....", "font/ttf", "ttf"),
        (b"OTTO....", "font/otf", "otf"),
    ],
)
def test_known_files_are_recognised(data: bytes, media_type: str, extension: str) -> None:
    assert detect_media_type(data) == media_type
    assert detect_extension(media_type) == extension


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        b"<?xml version='1.0'?><svg/>",
        b"<!doctype html><script>alert(1)</script>",
        b"RIFF\x00\x00\x00\x00WAVEfmt ",
        _EBML + b"\x88matroska....",
    ],
)
def test_anything_else_is_not(data: bytes) -> None:
    assert detect_media_type(data) is None
