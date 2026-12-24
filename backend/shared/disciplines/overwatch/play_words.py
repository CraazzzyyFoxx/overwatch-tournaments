"""What Overwatch's play days are called in text (``DisciplineSpec.play_words``): the queues, and the figures as they
stand after a number."""

from __future__ import annotations

PLAY_WORDS = {
    "competitive": {"ru": "Рейтинг", "en": "Competitive"},
    "quickplay": {"ru": "Быстрая игра", "en": "Quick play"},
    "eliminations": {"ru": "убийств", "en": "eliminations"},
    "deaths": {"ru": "смертей", "en": "deaths"},
    "hero_damage_done": {"ru": "урона", "en": "damage"},
    "healing_done": {"ru": "лечения", "en": "healing"},
    "eliminations_most_in_game": {"ru": "убийств за игру", "en": "eliminations in a game"},
    "hero_damage_done_most_in_game": {"ru": "урона за игру", "en": "damage in a game"},
    "healing_done_most_in_game": {"ru": "лечения за игру", "en": "healing in a game"},
    "final_blows_most_in_game": {"ru": "добиваний за игру", "en": "final blows in a game"},
    "solo_kills_most_in_game": {"ru": "соло-убийств за игру", "en": "solo kills in a game"},
    "kill_streak_best": {"ru": "серия убийств", "en": "kill streak"},
    "multikill_best": {"ru": "мультикилл", "en": "multikill"},
    "assists_most_in_game": {"ru": "помощи за игру", "en": "assists in a game"},
}
