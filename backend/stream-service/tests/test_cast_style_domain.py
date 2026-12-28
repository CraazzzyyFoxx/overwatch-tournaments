"""Which uploaded files a style document uses: the walk that guards saving a style and deleting a file."""

from __future__ import annotations

from src.domain.cast_style import used_assets
from src.schemas.cast_style import CastStyleDocument

_BOX = {"x": 0, "y": 0, "w": 100, "h": 100}


def _document(**scenes: list[dict]) -> dict:
    document = CastStyleDocument.model_validate(
        {"scenes": {key: {"layers": scenes.get(key, [])} for key in ("match", "rosters", "bans", "bracket", "pause")}}
    )
    return document.model_dump(mode="json")


def test_an_empty_document_uses_nothing() -> None:
    assert used_assets(_document()).ids == frozenset()


def test_media_and_fonts_are_collected_from_every_scene_and_layer_type() -> None:
    font = {"style": {"font": "asset:20"}}
    used = used_assets(
        _document(
            match=[
                {"id": "a", "type": "media", "asset_id": 1, **_BOX},
                {"id": "b", "type": "text", "text": "asset:99", **font, **_BOX},
                {"id": "c", "type": "shape", **_BOX},
                {"id": "d", "type": "text", "text": "", "style": {"font": "inter"}, **_BOX},
            ],
            rosters=[{"id": "a", "type": "roster", "side": "a", "style": {"font": "asset:21"}, **_BOX}],
            bans=[{"id": "a", "type": "board", "style": {"font": "asset:22"}, **_BOX}],
            bracket=[
                {
                    "id": "a",
                    "type": "bracket",
                    "style": {"font": "asset:23"},
                    **_BOX,
                    "card_asset_id": 3,
                    "live_asset_id": 4,
                }
            ],
            pause=[
                {"id": "a", "type": "media", "asset_id": 1, **_BOX},
                {"id": "b", "type": "media", "asset_id": 2, "hidden": True, **_BOX},
                {"id": "c", "type": "series", "style": {"font": "asset:24"}, **_BOX},
            ],
        )
    )
    assert used.media == {1, 2}
    assert used.pictures == {3, 4}
    assert used.fonts == {20, 21, 22, 23, 24}
    assert used.ids == {1, 2, 3, 4, 20, 21, 22, 23, 24}


def test_the_new_scenes_count_and_the_ones_left_to_the_theme_do_not() -> None:
    layers = [
        {"id": "a", "type": "casters", "style": {"font": "asset:20"}, **_BOX},
        {"id": "b", "type": "teams", "style": {"font": "asset:21"}, **_BOX},
        {"id": "c", "type": "text", "text": "", "style": {"font": "wide"}, **_BOX},
    ]
    document = CastStyleDocument.model_validate({"theme": "arena", "scenes": {"soon": {"layers": layers}}})
    assert used_assets(document.model_dump(mode="json")).ids == {20, 21}


def test_the_file_of_the_transition_is_used_and_an_older_style_has_none() -> None:
    document = _document()
    document["transition"]["asset_id"] = 5
    assert used_assets(document).media == {5}
    del document["transition"]
    assert used_assets(document).ids == frozenset()


def test_a_style_saved_before_the_bracket_had_pictures_still_reads() -> None:
    document = _document(bracket=[{"id": "a", "type": "bracket", **_BOX}])
    for key in ("card_asset_id", "live_asset_id"):
        del document["scenes"]["bracket"]["layers"][0][key]
    assert used_assets(document).ids == frozenset()
