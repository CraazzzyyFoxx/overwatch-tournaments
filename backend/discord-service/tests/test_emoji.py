"""How shortcodes become what a reader sees, uploaded or not."""

from __future__ import annotations

from types import SimpleNamespace
from unittest import TestCase

from src.interactions.emoji import EmojiRegistry


class _Uploaded(SimpleNamespace):
    def __str__(self) -> str:
        return f"<:owt_{self.name}:{self.id}>"


class RenderTests(TestCase):
    def setUp(self) -> None:
        self.registry = EmojiRegistry()
        self.registry._uploaded = {name: _Uploaded(name=name, id=7) for name in ("flex", "ow_tank")}

    def test_an_uploaded_emoji_wins_over_its_fallback_and_over_the_words_it_carries(self) -> None:
        self.assertEqual(self.registry.render(":owt_flex: 2"), "<:owt_flex:7> 2")
        self.assertEqual(self.registry.render(":owt_ow_tank|Танк: 1"), "<:owt_ow_tank:7> 1")

    def test_a_missing_emoji_falls_back_to_unicode_or_to_the_words_it_carries(self) -> None:
        self.assertEqual(self.registry.render(":owt_host: Foxx"), "👑 Foxx")
        self.assertEqual(self.registry.render(":owt_ow_support|Саппорт: 1"), "Саппорт 1")

    def test_a_badge_with_nothing_to_show_takes_its_space_along(self) -> None:
        self.assertEqual(self.registry.render("Танк — :owt_div_ow_gold_3: Gold 3"), "Танк — Gold 3")
