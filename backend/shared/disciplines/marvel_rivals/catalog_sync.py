"""Marvel Rivals' catalog source: heroes and maps from marvelrivalsapi.com.

Each competitive mode borrows its first map's art. Read both lists before committing any catalog changes.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared.catalog_aliases import slugify
from shared.catalog_sync import CatalogImageMirror, CatalogSyncProgress, SourceEntity, apply_source, fetch_json
from shared.clients.http_client import ResilientHttpClient
from shared.disciplines.marvel_rivals.client import MARVEL_RIVALS_API, marvel_rivals_client

__all__ = ("DISCIPLINE", "MODES", "hero_rows", "image_url", "map_rows", "mode_rows", "sync_catalog")

DISCIPLINE = "marvel_rivals"
CLASSES = ("vanguard", "duelist", "strategist")
MODES = (("domination", "Domination"), ("convoy", "Convoy"), ("convergence", "Convergence"))
_MODE_SLUGS = {slug for slug, _ in MODES}


def image_url(path: str) -> str:
    return path if path.startswith(("http://", "https://")) else f"{MARVEL_RIVALS_API}/rivals{path}"


def hero_rows(heroes: list[dict[str, Any]]) -> list[SourceEntity]:
    rows = []
    for hero in heroes:
        role = hero["role"].lower()
        if role not in CLASSES:
            continue
        rows.append(
            SourceEntity(
                slug=slugify(hero["name"]),
                name=hero["name"],
                image_url=image_url(hero["imageUrl"]),
                attrs={"class": role, "rivals_id": int(hero["id"])},
            )
        )
    return rows


def map_rows(maps: list[dict[str, Any]]) -> list[SourceEntity]:
    rows = []
    seen: set[str] = set()
    for game_map in maps:
        mode = slugify(game_map["game_mode"])
        if mode not in _MODE_SLUGS or not game_map.get("images"):
            continue
        name = game_map.get("full_name") or game_map["name"]
        slug = slugify(name)
        if slug in seen:
            continue
        seen.add(slug)
        rows.append(
            SourceEntity(
                slug=slug,
                name=name,
                image_url=image_url(game_map["images"][0]),
                attrs={"rivals_id": int(game_map["id"]), "in_competitive": True},
                parent_slug=mode,
            )
        )
    return rows


def mode_rows(maps: Sequence[SourceEntity]) -> list[SourceEntity]:
    art = {}
    for game_map in maps:
        art.setdefault(game_map.parent_slug, game_map.image_url)
    return [SourceEntity(slug=slug, name=name, image_url=art[slug]) for slug, name in MODES if slug in art]


async def sync_catalog(
    session: AsyncSession,
    images: CatalogImageMirror,
    progress: CatalogSyncProgress,
    http: ResilientHttpClient | None = None,
) -> None:
    if http is not None:
        await _sync(session, images, progress, http, http)
        return
    # Absolute image URLs can point to another host. Never send the API key to the image mirror's sources.
    async with (
        marvel_rivals_client(timeout=30.0, max_retries=2) as client,
        ResilientHttpClient(MARVEL_RIVALS_API, timeout=30.0, max_retries=2) as image_http,
    ):
        await _sync(session, images, progress, client, image_http)


async def _sync(
    session: AsyncSession,
    images: CatalogImageMirror,
    progress: CatalogSyncProgress,
    http: ResilientHttpClient,
    image_http: ResilientHttpClient,
) -> None:
    await progress.report_source("marvelrivalsapi.com")
    characters = hero_rows(await fetch_json(http, "/api/v1/heroes"))
    payload = await fetch_json(http, "/api/v1/maps")
    maps = map_rows(payload["maps"] if isinstance(payload, dict) else payload)
    for kind, rows in (("mode", mode_rows(maps)), ("map", maps), ("character", characters)):
        await apply_source(session, image_http, images, progress, discipline=DISCIPLINE, kind=kind, rows=rows)
