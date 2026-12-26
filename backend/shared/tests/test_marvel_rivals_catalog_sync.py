"""Marvel Rivals' catalog: wiki pages become heroes, the maps are the module's own list, the art is RivalsTracker's."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import httpx
import pytest

from shared.disciplines.marvel_rivals import catalog_sync, client


def _page(title: str, infobox: str) -> dict:
    return {"title": title, "revisions": [{"slots": {"main": {"content": f"{{{{Infobox Character\n{infobox}"}}}]}


DEADPOOL = _page("Deadpool", "| health = 500\n| id = 1057\n| signature = Deadpool\n}}")
PAGES = {
    "vanguard": [DEADPOOL, _page("Hulk", "| realname = Bruce Banner\n|id=1011\n}}")],
    # The wiki closes some infoboxes on the id's own line.
    "duelist": [
        _page("Black Widow", "| signature = Black Widow\n| id            = 1033}}\n'''Black Widow'''"),
        DEADPOOL,
    ],
    "strategist": [
        _page("Cloak & Dagger", "| id = 1025\n}}"),
        DEADPOOL,
        # Not a hero: a summon filed under its owner's role has no id.
        _page("Ultron Drone", "| aliases = Drone\n| idle = 12\n}}"),
    ],
}


def test_heroes_carry_their_class_and_game_id_and_rivalstrackers_art() -> None:
    rows = catalog_sync.hero_rows(PAGES)
    assert [(r.slug, r.name, r.attrs) for r in rows] == [
        # A hero of all three roles is one catalog entry, a vanguard as on marvelrivals.com.
        ("deadpool", "Deadpool", {"class": "vanguard", "rivals_id": 1057}),
        ("hulk", "Hulk", {"class": "vanguard", "rivals_id": 1011}),
        ("black-widow", "Black Widow", {"class": "duelist", "rivals_id": 1033}),
        ("cloak-dagger", "Cloak & Dagger", {"class": "strategist", "rivals_id": 1025}),
    ]
    assert rows[1].image_url == "https://rivalstracker.com/images/heroes/SelectHero/img_selecthero_1011001.png"


def test_every_map_has_its_own_slug_under_a_mode_that_borrows_a_maps_art() -> None:
    maps = catalog_sync.map_rows()
    modes = catalog_sync.mode_rows(maps)
    assert len({row.slug for row in maps}) == len(maps)
    assert {row.parent_slug for row in maps} == {row.slug for row in modes} == {"domination", "convoy", "convergence"}
    assert {row.image_url for row in modes} < {row.image_url for row in maps}


def _sync(monkeypatch, answers: dict[str, dict]) -> list[str]:
    """What a sync read and wrote, in order; ``answers`` is the wiki's answer for each class."""
    events: list[str] = []

    class _Http:
        async def get(self, path: str, **_: object) -> httpx.Response:
            url = httpx.URL(f"https://h{path}")
            category = url.params["gcmtitle"]
            events.append(category)
            role = {f"Category:{name}": role for role, name in catalog_sync.CLASSES.items()}[category]
            return httpx.Response(200, json=answers[role], request=httpx.Request("GET", url))

    async def _apply(_session, _http, _images, _progress, *, discipline, kind, rows):
        events.append(f"apply {kind} {len(rows)}")
        return 0

    monkeypatch.setattr(catalog_sync, "apply_source", _apply)
    try:
        asyncio.run(catalog_sync.sync_catalog(None, None, AsyncMock(), http=_Http()))  # type: ignore[arg-type]
    except RuntimeError as exc:
        events.append(f"failed: {exc}")
    return events


ANSWERS = {role: {"query": {"pages": pages}} for role, pages in PAGES.items()}


@pytest.mark.parametrize(
    ("changed", "reason"),
    [
        # More articles than one answer holds: the rest of the heroes would be left out.
        ({"duelist": {**ANSWERS["duelist"], "continue": {"gcmcontinue": "page|42"}}}, "Duelists"),
        # The infobox field renamed: every hero would be skipped.
        ({"strategist": {"query": {"pages": [_page("Loki", "| hero id = 1016\n}}")]}}}, "strategist"),
    ],
)
def test_an_incomplete_hero_list_fails_the_sync_before_the_first_write(monkeypatch, changed, reason) -> None:
    events = _sync(monkeypatch, ANSWERS | changed)
    assert events[-1].startswith("failed: ") and reason in events[-1]
    assert not any(event.startswith("apply") for event in events)


def test_every_read_happens_before_the_first_write_in_mode_map_hero_order(monkeypatch) -> None:
    assert _sync(monkeypatch, ANSWERS) == [
        "Category:Vanguards",
        "Category:Duelists",
        "Category:Strategists",
        "apply mode 3",
        "apply map 18",
        "apply character 4",
    ]


def test_requests_name_the_site_that_sends_them(monkeypatch) -> None:
    monkeypatch.setenv("PUBLIC_SITE_URL", "https://owt.example")
    client.settings.cache_clear()
    try:
        made = client.marvel_rivals_client()
        assert (made.base_url, made.default_headers) == (
            "https://api.rivalstracker.com/api",
            {"User-Agent": "OWT (+https://owt.example)"},
        )
    finally:
        client.settings.cache_clear()
