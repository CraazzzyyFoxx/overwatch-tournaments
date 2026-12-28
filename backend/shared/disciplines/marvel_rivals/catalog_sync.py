"""Marvel Rivals' catalog: heroes from the Marvel Rivals Wiki, maps from ``MAPS``, every picture from RivalsTracker.

RivalsTracker answers with ids only, but files its hero art under the game's own hero id, and the wiki's infobox holds
that id. The wiki's pictures sit behind a bot check. So a new hero arrives with the next sync, while a new map is a line
in ``MAPS``. Every wiki read happens before the first catalog write.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import urlencode

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from shared.catalog_aliases import slugify
from shared.catalog_sync import CatalogImageMirror, CatalogSyncProgress, SourceEntity, apply_source, fetch_json
from shared.clients.http_client import ResilientHttpClient
from shared.disciplines.marvel_rivals.client import RIVALS_TRACKER, user_agent

__all__ = ("CLASSES", "DISCIPLINE", "MAPS", "MODES", "WIKI", "hero_rows", "map_rows", "mode_rows", "sync_catalog")

DISCIPLINE = "marvel_rivals"
WIKI = "https://marvelrivals.fandom.com"
#: Class -> the wiki's category. A hero of several roles (Deadpool) takes the first, as on marvelrivals.com.
CLASSES = {"vanguard": "Vanguards", "duelist": "Duelists", "strategist": "Strategists"}
MODES = (("domination", "Domination"), ("convoy", "Convoy"), ("convergence", "Convergence"))
#: Mode, name, RivalsTracker's picture. Without the location ("Yggsgard: Royal Palace"): cut short on a map card,
#: two maps of one location would read the same.
MAPS = (
    ("domination", "Birnin T'Challa", "img_map_practicerance"),
    ("domination", "Celestial Husk", "img_map_celestial_heart"),
    ("domination", "God Quarry", "img_map_godquarry_eternalconfession"),
    ("domination", "Hell's Heaven", "img_map_hydracharterisbase"),
    ("domination", "Krakoa", "img_map_krakoa_carousel"),
    ("domination", "Royal Palace", "img_map_yggdrasil_throne"),
    ("convoy", "Arakko", "img_map_hellfiregala_arakko"),
    ("convoy", "Midtown", "img_map_midtown"),
    ("convoy", "Museum of Contemplation", "img_map_museum_collectorpark"),
    ("convoy", "Spider-Islands", "img_map_tokyowebworld_spiderisland"),
    ("convoy", "Thebes", "img_map_egypt_thebes"),
    ("convoy", "Yggdrasill Path", "img_map_yggdrasil"),
    ("convergence", "Central Park", "img_map_centralpark"),
    ("convergence", "Hall of Djalia", "img_map_hallofdialia"),
    ("convergence", "Heart of Heaven", "img_map_kunlun_heartoftiandu"),
    ("convergence", "Lower Manhattan", "img_map_newyork_manhattan"),
    ("convergence", "Shin-Shibuya", "img_map_tokyowebworld_metropolis"),
    ("convergence", "Symbiotic Surface", "img_map_klyntar_ruins"),
)
_HERO_ID = re.compile(r"^\s*\|\s*id\s*=\s*(\d+)", re.MULTILINE)


async def _articles(http: ResilientHttpClient, category: str) -> list[dict[str, Any]]:
    """The wikitext of every article in ``category``: one answer holds up to 50, the largest role has 28."""
    query = {
        "action": "query",
        "generator": "categorymembers",
        "gcmtitle": f"Category:{category}",
        "gcmnamespace": 0,
        "gcmlimit": "max",
        "prop": "revisions",
        "rvprop": "content",
        "rvslots": "main",
        "format": "json",
        "formatversion": 2,
    }
    answer = await fetch_json(http, f"/api.php?{urlencode(query)}")
    if "continue" in answer:
        raise RuntimeError(f"Marvel Rivals Wiki: {category} no longer fit one answer")
    return answer["query"]["pages"]


def hero_rows(pages: Mapping[str, Sequence[Mapping[str, Any]]]) -> list[SourceEntity]:
    """``pages``: the wiki articles of each class."""
    rows: dict[str, SourceEntity] = {}
    for role in CLASSES:
        for page in pages[role]:
            hero_id = _HERO_ID.search(page["revisions"][0]["slots"]["main"]["content"])
            if hero_id is None:
                logger.warning("Marvel Rivals Wiki gives {} no hero id; not in the catalog", page["title"])
                continue
            row = SourceEntity(
                slug=slugify(page["title"]),
                name=page["title"],
                image_url=f"{RIVALS_TRACKER}/images/heroes/SelectHero/img_selecthero_{hero_id[1]}001.png",
                attrs={"class": role, "rivals_id": int(hero_id[1])},
            )
            rows.setdefault(row.slug, row)
    empty = CLASSES.keys() - {row.attrs["class"] for row in rows.values()}
    if empty:
        raise RuntimeError(f"Marvel Rivals Wiki: no hero with an id among {', '.join(sorted(empty))}")
    return list(rows.values())


def map_rows() -> list[SourceEntity]:
    return [
        SourceEntity(
            slug=slugify(name),
            name=name,
            image_url=f"{RIVALS_TRACKER}/images/Map/{picture}.png",
            attrs={"in_competitive": True},
            parent_slug=mode,
        )
        for mode, name, picture in MAPS
    ]


def mode_rows(maps: Sequence[SourceEntity]) -> list[SourceEntity]:
    """Each mode borrows its first map's art."""
    art = {game_map.parent_slug: game_map.image_url for game_map in reversed(maps)}
    return [SourceEntity(slug=slug, name=name, image_url=art[slug]) for slug, name in MODES]


async def sync_catalog(
    session: AsyncSession,
    images: CatalogImageMirror,
    progress: CatalogSyncProgress,
    http: ResilientHttpClient | None = None,
) -> None:
    if http is not None:
        await _sync(session, images, progress, http)
        return
    async with ResilientHttpClient(WIKI, timeout=30.0, max_retries=2, headers={"User-Agent": user_agent()}) as client:
        await _sync(session, images, progress, client)


async def _sync(
    session: AsyncSession, images: CatalogImageMirror, progress: CatalogSyncProgress, http: ResilientHttpClient
) -> None:
    await progress.report_source("Marvel Rivals Wiki")
    heroes = hero_rows({role: await _articles(http, category) for role, category in CLASSES.items()})
    maps = map_rows()
    for kind, rows in (("mode", mode_rows(maps)), ("map", maps), ("character", heroes)):
        await apply_source(session, http, images, progress, discipline=DISCIPLINE, kind=kind, rows=rows)
