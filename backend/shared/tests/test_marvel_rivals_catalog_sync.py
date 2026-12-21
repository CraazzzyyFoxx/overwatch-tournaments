"""Marvel Rivals' catalog source, against marvelrivalsapi.com's documented shapes (decision 16)."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import httpx

from shared.disciplines.marvel_rivals import catalog_sync, client

HEROES = [
    {"id": "1011", "name": "Hulk", "role": "Vanguard", "imageUrl": "/heroes/hulk.webp"},
    {"id": "1014", "name": "The Punisher", "role": "Duelist", "imageUrl": "/heroes/punisher.webp"},
    {"id": "1023", "name": "Rocket Raccoon", "role": "Strategist", "imageUrl": "https://cdn.example/rocket.webp"},
    {"id": "1099", "name": "Placeholder", "role": "DPS", "imageUrl": "/heroes/x.webp"},
]
MAPS = {
    "maps": [
        {"id": 1032, "name": "Yggdrasill Path", "game_mode": "Convoy", "images": ["/maps/ygg.png"]},
        {"id": 1101, "name": "Royal Palace", "game_mode": "Domination", "images": ["/maps/palace.png"]},
        {"id": 1240, "name": "Symbiotic Surface", "game_mode": "Convergence", "images": ["/maps/symb.png"]},
        {"id": 1300, "name": "Arena", "game_mode": "Doom Match", "images": ["/maps/arena.png"]},
        {"id": 1301, "name": "No Art", "game_mode": "Convoy", "images": []},
    ]
}


def test_heroes_of_the_three_roles_carry_their_class_and_rivals_id() -> None:
    rows = catalog_sync.hero_rows(HEROES)
    assert [(r.slug, r.name, r.attrs) for r in rows] == [
        ("hulk", "Hulk", {"class": "vanguard", "rivals_id": 1011}),
        ("the-punisher", "The Punisher", {"class": "duelist", "rivals_id": 1014}),
        ("rocket-raccoon", "Rocket Raccoon", {"class": "strategist", "rivals_id": 1023}),
    ]
    assert rows[0].image_url == "https://marvelrivalsapi.com/rivals/heroes/hulk.webp"
    assert rows[2].image_url == "https://cdn.example/rocket.webp"


def test_only_maps_of_the_three_competitive_modes_are_kept_under_their_mode() -> None:
    rows = catalog_sync.map_rows(MAPS["maps"])
    assert [(r.slug, r.parent_slug, r.attrs) for r in rows] == [
        ("yggdrasill-path", "convoy", {"rivals_id": 1032, "in_competitive": True}),
        ("royal-palace", "domination", {"rivals_id": 1101, "in_competitive": True}),
        ("symbiotic-surface", "convergence", {"rivals_id": 1240, "in_competitive": True}),
    ]


def test_a_mode_comes_only_with_a_map_and_borrows_the_first_maps_art() -> None:
    maps = catalog_sync.map_rows(MAPS["maps"][:2])
    assert [(r.slug, r.name, r.image_url) for r in catalog_sync.mode_rows(maps)] == [
        ("domination", "Domination", "https://marvelrivalsapi.com/rivals/maps/palace.png"),
        ("convoy", "Convoy", "https://marvelrivalsapi.com/rivals/maps/ygg.png"),
    ]


def test_every_read_happens_before_the_first_write_in_mode_map_hero_order(monkeypatch) -> None:
    events: list[str] = []

    class _Http:
        async def get(self, path: str, **_: object) -> httpx.Response:
            events.append(f"GET {path}")
            body = HEROES if path == "/api/v1/heroes" else MAPS
            return httpx.Response(200, json=body, request=httpx.Request("GET", f"https://h{path}"))

    async def _apply(_session, _http, _images, _progress, *, discipline, kind, rows):
        events.append(f"apply {kind}")
        return 0

    monkeypatch.setattr(catalog_sync, "apply_source", _apply)
    asyncio.run(catalog_sync.sync_catalog(None, None, AsyncMock(), http=_Http()))  # type: ignore[arg-type]
    assert events == ["GET /api/v1/heroes", "GET /api/v1/maps", "apply mode", "apply map", "apply character"]


def test_the_client_sends_the_key_as_x_api_key(monkeypatch) -> None:
    monkeypatch.setenv("MARVEL_RIVALS_API_KEY", "k")
    client.settings.cache_clear()
    try:
        made = client.marvel_rivals_client()
        assert (made.base_url, made.default_headers) == ("https://marvelrivalsapi.com", {"x-api-key": "k"})
    finally:
        client.settings.cache_clear()


def test_catalog_key_is_not_sent_to_image_hosts(monkeypatch) -> None:
    monkeypatch.setattr(client, "api_key", lambda: "catalog-key")
    requests = {}

    async def _get(self, path, **kwargs):
        requests[path] = self.default_headers
        body = {"/api/v1/heroes": HEROES, "/api/v1/maps": MAPS["maps"]}.get(path)
        return httpx.Response(200, json=body, request=httpx.Request("GET", path))

    async def _apply(_session, http, _images, _progress, *, discipline, kind, rows):
        for row in rows:
            await http.get(row.image_url)
        return 0

    monkeypatch.setattr(client.ResilientHttpClient, "get", _get)
    monkeypatch.setattr(catalog_sync, "apply_source", _apply)
    asyncio.run(catalog_sync.sync_catalog(None, None, AsyncMock()))  # type: ignore[arg-type]
    assert requests["/api/v1/heroes"] == requests["/api/v1/maps"] == {"x-api-key": "catalog-key"}
    assert "x-api-key" not in requests["https://cdn.example/rocket.webp"]
