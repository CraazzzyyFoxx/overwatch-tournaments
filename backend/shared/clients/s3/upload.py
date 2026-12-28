"""Higher-level upload helpers with validation on top of S3Client."""

import asyncio
import hashlib
import io
import threading
from typing import Literal

from loguru import logger
from PIL import Image, ImageOps

from shared.core.errors import Refusal

from .client import S3Client, StorageUnavailableError, small_avatar_key
from .types import UploadResult

ALLOWED_IMAGE_TYPES = {"image/webp", "image/png", "image/jpeg", "image/gif"}
MAX_AVATAR_SIZE = 5 * 1024 * 1024  # 5 MB (keep in sync with frontend MAX_AVATAR_BYTES)
MAX_ASSET_SIZE = 5 * 1024 * 1024  # 5 MB

#: The box a small copy fits: a 64 px avatar on a 2x screen.
SMALL_AVATAR_SIDE = 128
#: Pixels a header may declare. A WebP of 4096x4096 takes ~250 MB to decode and identity-svc has 512 MB; a JPEG is
#: decoded at a fraction of its size, so a phone's 48 MP photo is cheap.
MAX_AVATAR_PIXELS = 4096 * 4096
MAX_JPEG_AVATAR_PIXELS = 50_000_000
_decoding = threading.Lock()  # one picture at a time per process, for the same memory

# Leading magic bytes per MIME type. The client-supplied ``content_type`` is
# untrusted, so the real file signature is verified against it before upload.
# WEBP is handled separately (RIFF container: "RIFF" at 0..4, "WEBP" at 8..12).
_MAGIC_SIGNATURES: dict[str, tuple[bytes, ...]] = {
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/gif": (b"GIF87a", b"GIF89a"),
    "font/woff2": (b"wOF2",),
    "font/ttf": (b"\x00\x01\x00\x00", b"true"),
    "font/otf": (b"OTTO",),
}

_EXTENSIONS = {
    "image/webp": "webp",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "video/webm": "webm",
    "font/woff2": "woff2",
    "font/ttf": "ttf",
    "font/otf": "otf",
}


def _matches_signature(data: bytes, content_type: str) -> bool:
    """Check the file's leading bytes against the declared ``content_type``."""
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if content_type == "video/webm":
        # Matroska opens with the same EBML magic; the DocType a few fields later tells them apart.
        return data.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in data[:64]
    signatures = _MAGIC_SIGNATURES.get(content_type, ())
    return any(data.startswith(sig) for sig in signatures)


def detect_media_type(data: bytes) -> str | None:
    """The MIME type of a picture, loop or font by its signature; ``None`` when it is none of the known ones."""
    return next((media_type for media_type in _EXTENSIONS if _matches_signature(data, media_type)), None)


def _content_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:12]


def detect_extension(content_type: str) -> str:
    return _EXTENSIONS.get(content_type, "bin")


def _validate_image(data: bytes, content_type: str, max_size: int) -> str | None:
    """Returns the refusal's text if validation fails, None if ok."""
    if content_type not in ALLOWED_IMAGE_TYPES:
        return Refusal(
            "image_type_unsupported",
            f"Unsupported content type: {content_type}. Allowed: {', '.join(ALLOWED_IMAGE_TYPES)}",
        )
    if len(data) > max_size:
        return Refusal(
            "image_too_large",
            f"File too large: {len(data)} bytes (max {max_size})",
            max_mb=max_size // (1024 * 1024),
        )
    if not _matches_signature(data, content_type):
        return Refusal("image_content_mismatch", f"File content does not match declared content type: {content_type}")
    return None


def make_small_avatar(data: bytes) -> bytes:
    """A WebP copy of the picture's first frame that fits ``SMALL_AVATAR_SIDE``, upright, alpha kept.

    Raises ``ValueError`` for a picture that cannot be decoded or declares too many pixels.
    """
    with _decoding:
        try:
            with Image.open(io.BytesIO(data), formats=("GIF", "JPEG", "PNG", "WEBP")) as image:
                pixels = image.width * image.height
                if pixels > (MAX_JPEG_AVATAR_PIXELS if image.format == "JPEG" else MAX_AVATAR_PIXELS):
                    raise ValueError(f"{image.width}x{image.height} pixels")
                image.draft("RGB", (SMALL_AVATAR_SIDE * 2, SMALL_AVATAR_SIDE * 2))
                small: Image.Image = image
                # A palette cannot be scaled smoothly.
                if small.mode not in ("RGB", "RGBA") or "transparency" in small.info:
                    small = small.convert("RGBA" if small.has_transparency_data else "RGB")
                small.thumbnail((SMALL_AVATAR_SIDE, SMALL_AVATAR_SIDE))
                copy = io.BytesIO()
                ImageOps.exif_transpose(small).save(copy, "WEBP")
        except Exception as exc:  # on a broken file Pillow's decoders raise anything from OSError to SyntaxError
            raise ValueError("The image cannot be read or has too many pixels") from exc
    return copy.getvalue()


async def store_small_avatar(s3: S3Client, key: str, small: bytes) -> bool:
    """Store the small copy of the avatar at ``key``; a failure is logged, the original serves in its place."""
    try:
        return await s3.put_object(small_avatar_key(key), small, "image/webp", public=True)
    except StorageUnavailableError:
        logger.exception(f"Failed to store the small copy of {key}")
        return False


#: Entities whose images live under ``avatars/``. Not a taxonomy — every member
#: is a table whose rows carry an uploaded image URL.
AvatarEntityType = Literal[
    "users", "workspaces", "players", "teams", "registration_teams", "tournaments", "tournament_sponsors"
]

#: The entities whose avatars get a small copy; ``frontend/src/lib/avatar-url.ts`` asks for it by the same rule.
SMALL_COPY_ENTITIES: tuple[AvatarEntityType, ...] = ("users", "players")


def avatar_prefix(entity_type: AvatarEntityType, entity_id: int, variant: str | None = None) -> str:
    """S3 key prefix holding one entity's avatar files.

    ``variant`` carves out a sub-prefix for entities that carry MORE THAN ONE
    image (a tournament's cover and its logo). Without it both would share
    ``avatars/tournaments/{id}/``, and since the post-commit cleanup clears the
    whole prefix but the new key, uploading one would delete the other. ``None``
    keeps the historical single-image layout byte-for-byte, so existing keys are
    untouched.
    """
    base = f"avatars/{entity_type}/{entity_id}/"
    return f"{base}{variant}/" if variant else base


async def upload_avatar(
    s3: S3Client,
    *,
    entity_type: AvatarEntityType,
    entity_id: int,
    file_data: bytes,
    content_type: str,
    max_size: int = MAX_AVATAR_SIZE,
    variant: str | None = None,
) -> UploadResult:
    """Upload an avatar image, returning the UploadResult with the public URL.

    Leaves the entity's previous files in place: once the row pointing at the new
    URL has committed, the caller removes them with
    ``delete_old_avatar(..., keep=result.key)``. Deleting first would leave the row
    pointing at a deleted object whenever the upload or the commit failed.
    Key format: avatars/{entity_type}/{entity_id}/[{variant}/]{content_hash}.{ext}
    ``SMALL_COPY_ENTITIES`` also get a small copy beside it (``small_avatar_key``).
    """
    error = _validate_image(file_data, content_type, max_size)
    if error:
        return UploadResult(success=False, key="", error=error)

    small: bytes | None = None
    if entity_type in SMALL_COPY_ENTITIES:
        try:
            small = await asyncio.to_thread(make_small_avatar, file_data)
        except ValueError as exc:
            logger.info(f"Refused an avatar for {entity_type}/{entity_id}: {exc} ({exc.__cause__!r})")
            return UploadResult(success=False, key="", error=Refusal("image_unreadable", str(exc)))

    ext = detect_extension(content_type)
    file_hash = _content_hash(file_data)
    key = f"{avatar_prefix(entity_type, entity_id, variant)}{file_hash}.{ext}"

    ok = await s3.put_object(key, file_data, content_type, public=True)
    if not ok:
        return UploadResult(success=False, key=key, error=Refusal("image_upload_failed", "Failed to upload to S3"))
    if small is not None:
        await store_small_avatar(s3, key, small)

    public_url = s3.get_public_url(key)
    logger.info(f"Uploaded avatar: {key}")
    return UploadResult(success=True, key=key, public_url=public_url)


async def upload_asset(
    s3: S3Client,
    *,
    asset_type: Literal["achievements", "divisions", "catalog"],
    slug: str,
    file_data: bytes,
    content_type: str,
    max_size: int = MAX_ASSET_SIZE,
    workspace_slug: str | None = None,
) -> UploadResult:
    """Upload a static asset image by slug.

    Key format: assets/{asset_type}/{workspace_slug}/{slug}.{ext}
    Falls back to assets/{asset_type}/{slug}.{ext} if no workspace_slug.
    """
    error = _validate_image(file_data, content_type, max_size)
    if error:
        return UploadResult(success=False, key="", error=error)

    ext = detect_extension(content_type)
    if workspace_slug:
        key = f"assets/{asset_type}/{workspace_slug}/{slug}.{ext}"
    else:
        key = f"assets/{asset_type}/{slug}.{ext}"

    ok = await s3.put_object(key, file_data, content_type, public=True)
    if not ok:
        return UploadResult(success=False, key=key, error=Refusal("image_upload_failed", "Failed to upload to S3"))

    public_url = s3.get_public_url(key)
    logger.info(f"Uploaded asset: {key}")
    return UploadResult(success=True, key=key, public_url=public_url)


async def delete_old_avatar(
    s3: S3Client,
    *,
    entity_type: AvatarEntityType,
    entity_id: int,
    variant: str | None = None,
    keep: str | None,
) -> None:
    """Delete an entity's avatar files (optionally one ``variant`` only) except ``keep`` and its small copy.

    Call it once the row pointing at ``keep`` (``None``: the cleared row) has
    committed. Best effort: a failure only leaves stale objects behind, so it is
    logged instead of failing a write that already succeeded.
    """
    prefix = avatar_prefix(entity_type, entity_id, variant)
    try:
        deleted = await s3.delete_prefix(prefix, keep=keep)
    except Exception:
        logger.exception(f"Failed to delete old avatar(s) under {prefix}")
        return
    if deleted > 0:
        logger.info(f"Deleted {deleted} old avatar(s) under {prefix}")
