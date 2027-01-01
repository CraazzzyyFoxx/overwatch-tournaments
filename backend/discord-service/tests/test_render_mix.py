"""The two pickup-mix cards and the lineup picture, and how :func:`src.render.render` builds them from balancer's view."""

from __future__ import annotations

import io
import sys
from dataclasses import replace
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import discord  # noqa: E402
import pytest  # noqa: E402
from PIL import Image, ImageChops  # noqa: E402

from shared import models  # noqa: E402
from shared.schemas.rpc import RpcReply  # noqa: E402
from shared.services import discord_messages  # noqa: E402
from src.discipline_look import DisciplineLook  # noqa: E402
from src.render import KEEP, render  # noqa: E402
from src.render.mix import (  # noqa: E402
    SignupLobby,
    SignupPlayer,
    SummaryPlayer,
    lineup_card,
    lineup_picture,
    signup_card,
    summary_card,
)
from src.render.mix_lineup_image import LineupRole, render_jpeg  # noqa: E402
from src.ui import SHORTCODE  # noqa: E402

BOARD_URL = "https://owt.example/balancer/mix/42"
NOW = datetime(2026, 10, 6, 18, 0, tzinfo=UTC)


def _document(*rosters: dict[str, list[tuple[str, int]]]) -> dict:
    """A stored lobby document with one option: a team per roster of ``(name, rating)`` seats."""
    players: dict[str, dict] = {}
    teams = []
    for roster in rosters:
        for bucket, seats in roster.items():
            for name, rating in seats:
                players.setdefault(name, {"name": name, "ratings": {}})["ratings"][bucket] = rating
        teams.append({"roster": {bucket: [name for name, _ in seats] for bucket, seats in roster.items()}})
    return {"players": players, "variants": [{"teams": teams}]}


def _lineup(**overrides):
    kwargs = {
        "mix_name": "Friday Scrim",
        "match_number": 1,
        "next_map": None,
        "points_per_win": None,
        "board_url": BOARD_URL,
        "image_filename": "lineup-abc.jpg",
    }
    kwargs.update(overrides)
    return lineup_card(**kwargs)


def _signup(**overrides):
    kwargs = {
        "mix_name": "Friday Scrim",
        "host_name": "Foxx",
        "board_url": BOARD_URL,
        "custom_game_id": 42,
        "self_signup": "pool",
        "status": "draft",
        "lobby_count": 1,
        "players": [],
        "discipline": "overwatch",
        "lobbies": [],
        "updated_at": NOW,
    }
    kwargs.update(overrides)
    return signup_card(look=DisciplineLook.of(kwargs.pop("discipline")), **kwargs)


def _player(
    role: str | None = None,
    name: str = "P",
    *,
    benched: bool = False,
    rank: int | None = None,
    away: bool = False,
) -> SignupPlayer:
    return SignupPlayer(name=name, role=role, benched=benched, rank=rank, away=away)


def _rendered(card: Any) -> str:
    """The card's text as Discord counts it: every shortcode swapped for the uploaded ``<:owt_name:id>``."""
    return SHORTCODE.sub(lambda match: f"<:owt_{match[1]}:{'9' * 19}>", card.text + (card.details or ""))


# ── the signup card ────────────────────────────────────────────────────────


def test_an_open_signup_card_names_the_mix_its_host_and_where_a_joiner_lands() -> None:
    card = _signup()

    assert card.text.startswith("## :owt_live: Запись на микс «Friday Scrim»")
    assert ":owt_host: Foxx" in card.text
    assert ":owt_game_overwatch: Overwatch · " in card.text
    assert ":owt_pool: сразу в пул" in card.text
    assert "2 лобби" not in card.text
    assert card.accent_color == 0x14B8A6


def test_a_benched_signup_says_the_bench_and_marks_every_lobby() -> None:
    card = _signup(self_signup="benched", lobby_count=2)

    assert ":owt_bench: сначала на скамейку" in card.text
    assert ":owt_lobby_a::owt_lobby_b: 2 лобби" in card.text
    assert ":owt_lobby_a::owt_lobby_b::owt_lobby_c: 3 лобби" in _signup(lobby_count=3).text


def test_a_scheduled_mix_shows_its_start_in_the_readers_own_time() -> None:
    unix = int(NOW.timestamp())

    assert f":owt_clock: Начало: <t:{unix}:F> (<t:{unix}:R>)" in _signup(starts_at=NOW).text.splitlines()
    # Closed by the host is still ahead.
    assert "Начало" in _signup(starts_at=NOW, self_signup="closed").text


def test_a_card_without_a_start_or_of_a_finished_mix_names_none() -> None:
    assert "Начало" not in _signup().text
    assert "Начало" not in _signup(starts_at=NOW, status="completed").text


def test_the_card_counts_the_roster_by_role_with_full_flex_under_its_icon() -> None:
    """A row with no role at all (an explicit empty order) is in no counter."""
    card = _signup(players=[_player(role) for role in ("tank", "damage", "support", "damage", "flex", "flex", None)])

    assert ":owt_players: **7** записано" in (card.details or "")
    assert ":owt_ow_tank|Танк: 1 · :owt_ow_damage|Дамаг: 2 · :owt_ow_support|Саппорт: 1 · :owt_flex: 2" in (
        card.details or ""
    )


def test_an_open_card_explains_the_two_clicks_and_stamps_when_it_was_rendered() -> None:
    details = _signup().details or ""

    assert "1. Нажмите «Записаться»" in details
    assert "Discord" in details and "Battle.net" in details
    assert f"<t:{int(NOW.timestamp())}:R>" in details


def test_an_open_card_carries_the_five_actions_with_their_emoji_and_the_board_link() -> None:
    """R3-2: join, my seat, leave, away, back -- every answer slot a card has."""
    card = _signup()

    assert [button.action for button in card.answers] == ["mix.join", "mix.roles", "mix.leave", "mix.away", "mix.back"]
    assert {button.target for button in card.answers} == {"42"}
    assert [button.style for button in card.answers] == ["success", "secondary", "danger", "secondary", "secondary"]
    assert [button.emoji for button in card.answers] == ["join", "edit", "leave", "clock", "ok"]
    assert all(button.disabled is False for button in card.answers)
    [[link]] = card.rows
    assert (link.url, link.emoji) == (BOARD_URL, "link")


def test_a_closed_card_greys_out_joining_but_still_lets_the_seated_leave() -> None:
    """The mix is still live, so whoever is in can check their seat or get out."""
    card = _signup(self_signup="closed", players=[_player("tank")])

    assert card.text.startswith("## :owt_lock: Запись на микс «Friday Scrim» закрыта")
    join, *others = card.answers
    assert join.disabled is True
    # Whoever is in can still check their seat, leave, step away and come back.
    assert [button.disabled for button in others] == [False, False, False, False]
    assert "Нажмите «Записаться»" not in (card.details or "")
    assert ":owt_players: **1** записано" in (card.details or "")


def test_a_finished_or_cancelled_mix_answers_nothing_at_all() -> None:
    done = _signup(status="completed")
    cancelled = _signup(status="cancelled", self_signup="pool")

    assert done.text.startswith("## :owt_lock: Микс «Friday Scrim» завершён")
    assert cancelled.text.startswith("## :owt_lock: Микс «Friday Scrim» отменён")
    assert done.answers == [] and cancelled.answers == []
    assert done.accent_color == 0x3B82F6
    # Nothing to sign up for, so the mode is not advertised any more.
    assert "сразу в пул" not in cancelled.text
    # The board link survives: the history is still worth reading.
    assert cancelled.rows[0][0].url == BOARD_URL


def test_the_card_escapes_a_mix_name_written_as_markdown() -> None:
    """Mix names are user input and the card is Discord markdown: an unescaped
    name reformats (or breaks) the whole post."""
    card = _signup(mix_name="**Friday** _mix_", host_name=None)

    assert "**Friday**" not in card.text
    assert r"\*\*Friday\*\*" in card.text
    assert ":owt_host: —" in card.text


def test_the_card_survives_a_mix_name_at_the_length_cap() -> None:
    """DiscordCard refuses past 4000 characters, and escaping can double a
    name's length -- a 255-character mix name must still produce a card."""
    assert len(_signup(mix_name="*" * 255).text) < 4000


def test_the_card_lists_one_player_a_line_with_role_badge_and_rank() -> None:
    """Who is in, as the balancer has them: the role they come for (flex only
    for Full Flex), the rank badge and the number -- pool and must-play
    together, the bench under its own heading. Names are user input, so
    escaped; a row with no role shows no role icon."""
    card = _signup(
        players=[
            _player("damage", "Ana", rank=2450),
            _player("flex", "Bob", benched=True, rank=4950),
            _player("support", "_Cid_"),
            _player(None, "Dee"),
        ]
    )

    assert (card.details or "").splitlines()[1:7] == [
        "**Игроки**",
        ":owt_ow_damage|Дамаг: :owt_div_ow_platinum_1: Ana · 2450",
        r":owt_ow_support|Саппорт: \_Cid\_ · без ранга",
        "Dee · без ранга",
        ":owt_bench: **Скамейка**",
        ":owt_flex: :owt_div_ow_champion_1: Bob · 4950",
    ]


def test_an_empty_roster_lists_nobody() -> None:
    details = _signup().details or ""

    assert "Игроки" not in details and "Скамейка" not in details


def test_a_full_roster_is_cut_at_what_discord_renders_and_counted_not_refused() -> None:
    """100 lines of emoji-heavy, escape-doubled names would blow Discord's 4000
    once the bot expands every shortcode to ``<:owt_name:id>``: the lists stop
    at their budget measured that way and say how many they left out."""
    card = _signup(
        players=[_player("tank", "*" * 32, rank=2500) for _ in range(90)]
        + [_player("flex", "x", benched=True, rank=2500) for _ in range(10)]
    )

    assert len(_rendered(card)) < 4000
    lines = (card.details or "").splitlines()
    pool = lines[lines.index("**Игроки**") + 1 : lines.index(":owt_bench: **Скамейка**")]
    assert pool[-1] == f"-# и ещё {90 - (len(pool) - 1)}"
    # Whatever room the pool left, every benched player is shown or counted.
    bench = lines[lines.index(":owt_bench: **Скамейка**") + 1 :]
    shown = sum(1 for line in bench if line.startswith(":owt_flex:"))
    hidden = next((int(line.rsplit(" ", 1)[1]) for line in bench if line.startswith("-# и ещё")), 0)
    assert shown + hidden == 10


def test_six_running_lobbies_and_a_full_roster_still_fit_what_discord_renders() -> None:
    """R-B1: every lobby line, the header and the footer are reserved first; the lists take what is left."""
    card = _signup(
        mix_name="*" * 100,
        lobby_count=6,
        lobbies=[SignupLobby(index, "live", NOW) for index in range(6)],
        players=[_player("tank", "*" * 32, rank=2500) for _ in range(90)]
        + [_player("flex", "x", benched=True, rank=2500) for _ in range(10)],
    )

    assert len(_rendered(card)) <= 4000
    assert [line for line in (card.details or "").splitlines() if line.startswith(":owt_lobby_")] == [
        f":owt_lobby_{letter}: Лобби {letter.upper()} — Идёт матч · начат <t:{int(NOW.timestamp())}:R>"
        for letter in "abcdef"
    ]


def test_a_one_role_game_counts_heads_marks_no_role_and_asks_only_to_join() -> None:
    """R3-1: Deadlock has one role -- no role counters, no role mark, nothing to set up; its rank wears its own
    ladder's emblem (4100 is Emissary 5); Q3: the account it asks to link is the game's own."""
    card = _signup(discipline="deadlock", players=[_player("agent", "Ana", rank=4100)])

    lines = (card.details or "").splitlines()
    assert lines[0] == ":owt_players: **1** записано"
    assert ":owt_div_deadlock_emissary: Ana · 4100" in lines
    assert "Нажмите «Записаться»" in lines
    assert not any("Настройте роли" in line for line in lines)
    assert lines[-1] == f"-# Нужны привязанные Discord и Steam · обновлено <t:{int(NOW.timestamp())}:R>"


def test_an_open_card_for_a_game_without_oauth_asks_only_for_discord() -> None:
    details = _signup(discipline="marvel_rivals").details or ""

    assert details.splitlines()[-1] == f"-# Нужен привязанный Discord · обновлено <t:{int(NOW.timestamp())}:R>"
    assert "Marvel Rivals UID" not in details


def test_a_game_with_no_role_icons_counts_its_roles_by_name_and_full_flex_by_its_icon() -> None:
    card = _signup(discipline="lol", players=[_player(role) for role in ("mid", "mid", "top", "flex")])

    assert (card.details or "").splitlines()[0] == (
        ":owt_players: **4** записано · Топ 1 · Лес 0 · Мид 2 · Бот 0 · Саппорт 0 · :owt_flex: 1"
    )


def test_a_row_wears_its_own_games_emblem_never_an_overwatch_badge() -> None:
    """2450 is LoL's Diamond IV -- on the Overwatch ladder it would read Platinum 1."""
    card = _signup(discipline="lol", players=[_player("mid", "Ana", rank=2450)])

    assert "Мид :owt_div_lol_diamond: Ana · 2450" in (card.details or "").splitlines()


def test_an_away_player_is_marked_and_leaves_the_role_counters() -> None:
    """R3-2: still on the roster (and in the head count), but no longer a tank the lobby can count on."""
    card = _signup(players=[_player("tank", "Ana", rank=2450, away=True), _player("tank", "Bob")])

    lines = (card.details or "").splitlines()
    assert lines[0] == (
        ":owt_players: **2** записано · :owt_ow_tank|Танк: 1 · :owt_ow_damage|Дамаг: 0 · :owt_ow_support|Саппорт: 0"
        " · :owt_flex: 0"
    )
    assert ":owt_ow_tank|Танк: :owt_div_ow_platinum_1: Ana · 2450 · отошёл" in lines


def test_each_lobby_shows_its_stage_and_a_running_match_or_draft_its_clock() -> None:
    """R3-4: the site's stage words; Discord renders the clock per reader. A finished mix shows no stages."""
    since = datetime(2026, 10, 6, 17, 30, tzinfo=UTC)
    clock = f"<t:{int(since.timestamp())}:R>"
    card = _signup(
        lobby_count=3,
        lobbies=[SignupLobby(0, "live", since), SignupLobby(1, "draft_live", since), SignupLobby(2, "pregame", since)],
    )

    assert (card.details or "").splitlines()[1:4] == [
        f":owt_lobby_a: Лобби A — Идёт матч · начат {clock}",
        f":owt_lobby_b: Лобби B — Драфт · начат {clock}",
        ":owt_lobby_c: Лобби C — Пре-гейм",
    ]
    assert "Лобби A" not in (_signup(status="completed", lobbies=[SignupLobby(0, "ready")]).details or "")


# ── the lineup card ────────────────────────────────────────────────────────


def test_the_lineup_headline_names_the_mix_and_the_match_about_to_be_played() -> None:
    assert _lineup(match_number=4).text.startswith("## :owt_vs: Friday Scrim · Игра 4")


def test_a_two_lobby_mix_says_which_lobby_the_lineup_is_for() -> None:
    """Both lobbies post into the same channel, so the card has to say which
    one it describes -- and each counts its own games."""
    assert "Friday Scrim · Лобби B · Игра 3" in _lineup(match_number=3, lobby_label="B").text


def test_the_lineup_carries_the_map_its_gamemode_and_the_points_at_stake() -> None:
    card = _lineup(next_map=("Busan", "Контроль"), points_per_win=25)

    assert ":owt_map: Busan · Контроль" in card.text
    assert ":owt_points: Победа: +25" in card.text


def test_the_lineup_says_so_before_anyone_rolled_a_map() -> None:
    card = _lineup(next_map=("Busan", None), points_per_win=0)

    assert ":owt_map: Busan" in card.text
    assert "Победа" not in card.text
    assert ":owt_map: Карта ещё не выбрана" in _lineup().text


def test_the_lineup_carries_the_lobby_code_ready_to_copy_and_no_line_without_one() -> None:
    assert "Код лобби: `ABC 123`" in _lineup(lobby_code="ABC 123").text.splitlines()
    # A backtick would close the code span early.
    assert "Код лобби: `a'b`" in _lineup(lobby_code="a`b").text
    assert "Код лобби" not in _lineup().text


def _picture(document: dict, **overrides):
    kwargs = {
        "mix_name": "Friday Scrim",
        "match_number": 1,
        "variant": document["variants"][0],
        "players": document["players"],
        "team_names": {},
        "next_map": None,
        "map_image": None,
        "points_per_win": None,
        "board_url": BOARD_URL,
        "discipline": "overwatch",
    }
    kwargs.update(overrides)
    return lineup_picture(look=DisciplineLook.of(kwargs.pop("discipline")), **kwargs)


def test_the_picture_seats_every_player_under_their_team_with_the_division_they_sit_in() -> None:
    document = _document(
        {"Tank": [("Ana", 3000)], "Damage": [("Bob", 2900), ("Cid", 2800)], "Support": [("Dee", 2700)]},
        {"Tank": [("Eve", 2600)]},
    )
    document["players"]["Dee"]["is_captain"] = True
    first, second = _picture(document, team_names={1: "Синие"}).teams

    assert (first.name, second.name) == ("Команда 1", "Синие")
    assert [(seat.role.name, seat.name, seat.rating, seat.captain) for seat in first.seats] == [
        ("Танк", "Ana", 3000, False),
        ("Дамаг", "Bob", 2900, False),
        ("Дамаг", "Cid", 2800, False),
        ("Саппорт", "Dee", 2700, True),
    ]
    # The badge is the grid tier's own picture; the in-code ladder's site-relative path is resolved on the site.
    assert first.seats[0].division_icon == "https://owt.example/divisions/diamond-5.png"
    # The averages are of the numbers drawn, so their gap checks out on the picture.
    assert (first.average, second.average) == (2850, 2600)


def _laned_document() -> dict:
    document = _document(
        {"Agent": [("A", 3000), ("B", 2900), ("C", 2800), ("D", 2700), ("E", 2600), ("F", 2500)]},
        {"Agent": [("G", 3000)]},
    )
    return document


def test_a_lane_matchup_seats_each_team_lane_by_lane_with_unlisted_seats_last() -> None:
    document = _laned_document()
    # F is not in any lane; lanes name seats out of roster order, and one lane has an unknown uuid.
    document["variants"][0]["annotations"] = {"lane_matchup": {"teams": [[["B", "A"], ["E", "ghost"], ["C"]], [["G"]]]}}
    picture = _picture(document, discipline="deadlock")
    first, second = picture.teams
    assert render_jpeg(picture, {}).startswith(b"\xff\xd8")

    assert [(seat.name, seat.lane) for seat in first.seats] == [
        ("B", 1),
        ("A", 1),
        ("E", 2),
        ("C", 3),
        ("D", None),
        ("F", None),
    ]
    assert [(seat.name, seat.lane) for seat in second.seats] == [("G", 1)]


def test_a_picture_without_lane_annotations_keeps_the_roster_order() -> None:
    document = _laned_document()
    plain = _picture(document, discipline="deadlock").teams[0]
    assert [(seat.name, seat.lane) for seat in plain.seats] == [(name, None) for name in "ABCDEF"]

    for bad in ({"lane_matchup": {"teams": [[["B", 1]]]}}, {"lane_matchup": {"teams": "x"}}, "x"):
        document["variants"][0]["annotations"] = bad
        assert _picture(document, discipline="deadlock").teams[0] == plain


def test_the_picture_carries_the_gap_the_points_and_the_maps_art() -> None:
    document = _document({"Tank": [("Ana", 3000)]}, {"Tank": [("Bob", 2900)]})
    picture = _picture(
        document, points_per_win=25, next_map=("Busan", "Контроль"), map_image="https://s3.example/busan.jpg"
    )

    assert picture.pills == ("Разрыв по рангу 100", "Победа +25")
    assert (picture.map_name, picture.gamemode) == ("Busan", "Контроль")
    # Everything fetched before drawing: the map's art, one icon per role and one badge per distinct tier.
    assert picture.image_urls == {
        "https://s3.example/busan.jpg",
        "https://owt.example/disciplines/overwatch/roles/tank.png",
        "https://owt.example/divisions/diamond-5.png",
        "https://owt.example/divisions/emerald-1.png",
    }
    # Art for a map nobody rolled is not drawn.
    assert _picture(document, map_image="https://s3.example/busan.jpg").map_image is None


def test_a_lineup_seat_wears_its_own_games_emblem() -> None:
    """Deadlock's 3000 and 2900 are Mystic 6 and 5: one emblem for both, fetched once from the site."""
    document = _document({"Agent": [("Ana", 3000)]}, {"Agent": [("Bob", 2900)]})

    picture = _picture(document, discipline="deadlock")

    assert picture.image_urls == {"https://owt.example/disciplines/deadlock/ranks/mystic.png"}


def test_the_picture_names_the_same_lineup_the_same_file_and_a_swap_a_new_one() -> None:
    """The file name is how the projector tells an unchanged card from a changed one."""
    document = _document({"Tank": [("Ana", 3000)]}, {"Tank": [("Bob", 2900)]})
    swapped = _document({"Tank": [("Bob", 2900)]}, {"Tank": [("Ana", 3000)]})

    assert (
        _picture(document).filename
        == _picture(_document({"Tank": [("Ana", 3000)]}, {"Tank": [("Bob", 2900)]})).filename
    )
    assert _picture(document).filename != _picture(swapped).filename
    assert _picture(document).filename != _picture(document, next_map=("Busan", None)).filename


def test_the_picture_draws_as_a_card_sized_jpeg_whatever_the_names_and_whatever_failed_to_load() -> None:
    """Guards the asset paths too: a missing font fails here, not in the projector.
    A picture that did not load, or loaded as garbage, is left out, not fatal."""
    document = _document({"Goalie": [("Ana" * 40, 3000)]}, {"Tank": [("Сережа Спардович", 900)]})
    document["players"]["Ana" * 40]["is_captain"] = True
    picture = _picture(
        document,
        points_per_win=25,
        lobby_label="B",
        next_map=("Busan", "Контроль"),
        map_image="https://s3.example/busan.jpg",
    )

    for images in ({}, dict.fromkeys(picture.image_urls, b"not an image")):
        with Image.open(io.BytesIO(render_jpeg(picture, images))) as image:
            assert (image.format, image.size) == ("JPEG", (1200, 630))


def test_long_names_stay_on_their_own_side_of_the_cut() -> None:
    def drawn(team: str, player: str) -> Image.Image:
        document = _document({"Tank": [(player, 3000)]}, {"Tank": [("Bob", 2900)]})
        with Image.open(io.BytesIO(render_jpeg(_picture(document, team_names={0: team}), {}))) as image:
            return image.copy()

    changed = ImageChops.difference(drawn("А", "Б"), drawn("Непобедимые " * 5, "Щукин" * 20)).getbbox()
    # The left roster ends at 488 px; the cut leans no further left than 532.
    assert changed is not None and changed[2] <= 488


@pytest.mark.parametrize("count", [3, 4])
def test_every_roster_of_a_wider_match_keeps_its_names_readable(count: int) -> None:
    """Told apart by the eighth letter, with the roles written out: the tightest a row gets."""

    def drawn(changed: int | None) -> Image.Image:
        rosters = [{"Tank": [(f"{index}ассель{'ш' if index == changed else 'б'}акен", 3000)]} for index in range(count)]
        with Image.open(io.BytesIO(render_jpeg(_picture(_document(*rosters)), {}))) as image:
            return image.convert("L")

    plain = drawn(None)
    boxes = [
        ImageChops.difference(plain, drawn(index)).point(lambda value: 255 * (value > 40)).getbbox()
        for index in range(count)
    ]
    assert all(boxes)
    # Each in its own column, in the order of the teams.
    assert all(left[2] < right[0] for left, right in pairwise(boxes))


def test_a_long_role_name_leaves_the_player_theirs() -> None:
    """A role without an icon is written out, whatever length some game gives it."""
    role = LineupRole(name="Хранитель долгого дозора " * 3)

    def drawn(player: str) -> bytes:
        picture = _picture(_document({"Tank": [(player, 3000)]}, {"Tank": [("Bob", 2900)]}))
        teams = tuple(
            replace(team, seats=tuple(replace(seat, role=role) for seat in team.seats)) for team in picture.teams
        )
        return render_jpeg(replace(picture, teams=teams), {})

    assert drawn("Ana") != drawn("Cid")


def test_the_card_shows_its_picture_and_pings_the_seated_players_it_was_given_ids_for() -> None:
    card = _lineup()

    assert card.image_url == "attachment://lineup-abc.jpg"
    assert card.attachment_name == "lineup-abc.jpg"
    assert card.details is None
    assert _lineup(mentions=["111", "222"]).details == "-# :owt_players: <@111> <@222>"


def test_only_a_card_given_a_voice_target_offers_to_move_the_lobby() -> None:
    """The two voice buttons are the newest card's; an older one carries none."""
    card = _lineup(voice_target="42-0")

    assert [(button.action, button.target) for button in card.answers] == [
        ("voice.move", "42-0"),
        ("voice.return", "42-0"),
    ]
    assert [button.style for button in card.answers] == ["primary", "secondary"]
    assert _lineup().answers == []


# ── the evening's summary ──────────────────────────────────────────────────


def _summary(*players: SummaryPlayer, **overrides):
    return summary_card(
        **{
            "mix_name": "Friday Scrim",
            "matches": 7,
            "players": players,
            "board_url": BOARD_URL,
            "look": DisciplineLook.of("overwatch"),
            **overrides,
        }
    )


def test_the_summary_names_the_mix_its_totals_and_every_player_in_order() -> None:
    card = _summary(
        SummaryPlayer("Nova", games=7, wins=6, rank_change=250),
        SummaryPlayer("_Kestrel_", games=7, wins=5, rank_change=0),
        SummaryPlayer("Cid", games=7, wins=1, rank_change=-250),
    )

    assert card.text.splitlines() == [
        "## :owt_trophy: Итог микса «Friday Scrim»",
        ":owt_game_overwatch: Overwatch · Матчей: **7** · Игроков: **3**",
    ]
    assert (card.details or "").splitlines() == [
        "1. **Nova** · 6 из 7 · +250",
        r"2. **\_Kestrel\_** · 5 из 7 · 0",
        "3. **Cid** · 1 из 7 · −250",
    ]
    assert card.answers == []
    [[link]] = card.rows
    assert (link.label, link.url) == ("Доска микса", BOARD_URL)


def test_a_summary_without_a_public_change_prints_none() -> None:
    """The ranker's evening: the amounts are each player's own."""
    card = _summary(SummaryPlayer("Nova", games=7, wins=6))

    assert card.details == "1. **Nova** · 6 из 7"


def test_a_summary_of_a_hundred_long_names_is_cut_and_counted() -> None:
    card = _summary(*[SummaryPlayer("*" * 32, games=7, wins=6, rank_change=250)] * 100, mix_name="*" * 255)

    assert len(_rendered(card)) < 4000
    *shown, rest = (card.details or "").splitlines()
    assert rest == f"-# и ещё {100 - len(shown)}"


# ── render(): the mix rows, from balancer's view ───────────────────────────


def _view(**lineup: Any) -> dict:
    """``rpc.balancer.custom.discord_view`` for mix 42, with lobby 0's lineup for game 3."""
    document = _document({"Tank": [("Ana", 3000)]}, {"Tank": [("Bob", 2900)]})
    return {
        "custom_game_id": 42,
        "workspace_id": 7,
        "status": "draft",
        "board_url": BOARD_URL,
        "discipline": "overwatch",
        "signup": {
            "mix_name": "Friday Scrim",
            "host_name": "Foxx",
            "self_signup": "pool",
            "status": "draft",
            "lobby_count": 1,
            "players": [{"name": "Ana", "role": "damage", "benched": False, "rank": 2450, "away": False}],
            "lobbies": [],
            "updated_at": NOW.isoformat(),
        },
        "lineups": [
            {
                "lobby_index": 0,
                "match_number": 3,
                "current": True,
                "variant": document["variants"][0],
                "players": document["players"],
                "team_names": {"1": "Синие"},
                "next_map": ["Busan", "Контроль"],
                "map_image": None,
                "lobby_code": "ABC123",
                "points_per_win": 25,
                "lobby_label": None,
                "mention_user_ids": ["111"],
                "voice_target": "42-0",
                **lineup,
            }
        ],
    }


def _message(row_id: int, slot: str, **fields: Any) -> models.DiscordMessage:
    kind = {"signup": "mix.signup", "summary": "mix.summary"}.get(slot, "mix.lineup")
    return models.DiscordMessage(
        id=row_id,
        channel="discord_channel",
        target="555",
        subject="mix:42",
        slot=slot,
        kind=kind,
        status=fields.pop("status", "posted"),
        workspace_id=7,
        **fields,
    )


class RenderMixRowTests(IsolatedAsyncioTestCase):
    async def _render(
        self, row: models.DiscordMessage, reply: RpcReply, live: list[models.DiscordMessage] = ()
    ) -> tuple[Any, AsyncMock, AsyncMock]:
        """``render`` of ``row`` with the view answering ``reply`` and ``live`` the subject's live rows."""
        request = AsyncMock(return_value=reply)
        draw = AsyncMock(side_effect=lambda picture: discord.File(io.BytesIO(b"jpeg"), filename=picture.filename))
        with (
            patch("src.render.request_rpc", request),
            patch("src.render.draw_picture", draw),
            patch.object(discord_messages.repository, "for_subject", AsyncMock(return_value=list(live) or [row])),
        ):
            result = await render(None, row, broker="broker")
        return result, request, draw

    async def test_a_signup_row_is_the_signup_card_of_the_mix_as_balancer_sees_it(self) -> None:
        result, request, _ = await self._render(_message(1, "signup"), RpcReply(ok=True, data=_view()))

        self.assertEqual(request.await_args.args[1], {"custom_game_id": 42, "lineups": []})
        self.assertEqual(request.await_args.args[2], "rpc.balancer.custom.discord_view")
        self.assertTrue(result.card.text.startswith("## :owt_live: Запись на микс «Friday Scrim»"))
        self.assertIn(":owt_ow_damage|Дамаг: :owt_div_ow_platinum_1: Ana · 2450", result.card.details)
        self.assertIn(f"<t:{int(NOW.timestamp())}:R>", result.card.details)
        self.assertEqual(result.card.rows[0][0].url, BOARD_URL)
        self.assertIsNone(result.file)
        self.assertEqual(result.allowed_mentions.to_dict(), discord.AllowedMentions.none().to_dict())

    async def test_a_signup_row_reads_the_game_the_lobbies_and_the_away_marks_from_the_view(self) -> None:
        view = {**_view(), "discipline": "lol"}
        view["signup"]["players"] = [{"name": "Ana", "role": "mid", "benched": False, "rank": 2450, "away": True}]
        view["signup"]["lobbies"] = [{"lobby_index": 0, "state": "live", "live_started_at": NOW.isoformat()}]

        result, _, _ = await self._render(_message(1, "signup"), RpcReply(ok=True, data=view))

        lines = result.card.details.splitlines()
        self.assertEqual(
            ":owt_players: **1** записано · Топ 0 · Лес 0 · Мид 0 · Бот 0 · Саппорт 0 · :owt_flex: 0", lines[0]
        )
        self.assertEqual(f":owt_lobby_a: Лобби A — Идёт матч · начат <t:{int(NOW.timestamp())}:R>", lines[1])
        self.assertIn("Мид :owt_div_lol_diamond: Ana · 2450 · отошёл", lines)

    async def test_a_signup_row_reads_the_start_from_the_view(self) -> None:
        """A balancer that has not been updated yet sends no start at all."""
        plain, _, _ = await self._render(_message(1, "signup"), RpcReply(ok=True, data=_view()))
        view = _view()
        view["signup"]["starts_at"] = NOW.isoformat()
        scheduled, _, _ = await self._render(_message(1, "signup"), RpcReply(ok=True, data=view))

        self.assertNotIn("Начало", plain.card.text)
        self.assertIn(f"Начало: <t:{int(NOW.timestamp())}:F>", scheduled.card.text)

    async def test_a_summary_row_is_the_evening_as_balancer_counts_it(self) -> None:
        """A view without one -- the mix recorded nothing, or the balancer is older -- leaves nothing to post."""
        view = {
            **_view(),
            "summary": {"matches": 2, "players": [{"name": "Ana", "games": 2, "wins": 1, "rank_change": None}]},
        }

        result, request, _ = await self._render(_message(9, "summary"), RpcReply(ok=True, data=view))
        empty, _, _ = await self._render(_message(9, "summary"), RpcReply(ok=True, data={**view, "summary": None}))
        older, _, _ = await self._render(_message(9, "summary"), RpcReply(ok=True, data=_view()))

        self.assertEqual(request.await_args.args[1], {"custom_game_id": 42, "lineups": []})
        self.assertIn("Итог микса «Friday Scrim»", result.card.text)
        self.assertEqual("1. **Ana** · 1 из 2", result.card.details)
        self.assertEqual(result.allowed_mentions.to_dict(), discord.AllowedMentions.none().to_dict())
        self.assertEqual((None, None), (empty, older))

    async def test_a_mix_balancer_no_longer_knows_has_nothing_to_show(self) -> None:
        missing = RpcReply(ok=False, error={"code": "not_found", "message": "gone"})

        result, _, _ = await self._render(_message(1, "signup"), missing)

        self.assertIsNone(result)

    async def test_an_unreachable_balancer_is_an_outage_not_an_answer(self) -> None:
        down = RpcReply(ok=False, error={"code": "internal", "message": "boom"})

        with self.assertRaises(RuntimeError):
            await self._render(_message(1, "signup"), down)

    async def test_the_lobbys_newest_lineup_moves_people_and_pings_its_players(self) -> None:
        row = _message(5, "lineup:0:3", status="pending")

        result, request, draw = await self._render(row, RpcReply(ok=True, data=_view()))

        self.assertEqual(
            request.await_args.args[1], {"custom_game_id": 42, "lineups": [{"lobby_index": 0, "match_number": 3}]}
        )
        self.assertTrue(result.card.text.startswith("## :owt_vs: Friday Scrim · Игра 3"))
        self.assertIn("Код лобби: `ABC123`", result.card.text)
        self.assertEqual([button.target for button in result.card.answers], ["42-0", "42-0"])
        self.assertEqual(result.card.details, "-# :owt_players: <@111>")
        self.assertEqual(result.allowed_mentions.to_dict(), {"parse": ["users"]})
        # Drawn, and named after what it shows.
        (picture,) = draw.await_args.args
        self.assertEqual(picture.teams[1].name, "Синие")
        self.assertEqual(result.file.filename, result.card.attachment_name)

    async def test_an_older_lineup_of_the_lobby_carries_no_voice_buttons(self) -> None:
        older, newer = _message(5, "lineup:0:3"), _message(6, "lineup:0:3", status="pending")
        other_lobby = _message(7, "lineup:1:1")

        result, _, _ = await self._render(older, RpcReply(ok=True, data=_view()), [older, newer, other_lobby])

        self.assertEqual(result.card.answers, [])

    async def test_the_picture_the_message_already_shows_is_not_drawn_again(self) -> None:
        first, _, _ = await self._render(_message(5, "lineup:0:3"), RpcReply(ok=True, data=_view()))
        shown = _message(5, "lineup:0:3", card_json=first.card.model_dump(mode="json"))

        again, _, draw = await self._render(shown, RpcReply(ok=True, data=_view()))

        draw.assert_not_awaited()
        self.assertIsNone(again.file)
        self.assertEqual(again.card, first.card)

    async def test_a_live_card_posted_under_another_name_gets_the_picture_of_today(self) -> None:
        """Pictures used to be PNGs: such a card is redrawn at its next change, a played one is left alone."""
        first, _, _ = await self._render(_message(5, "lineup:0:3"), RpcReply(ok=True, data=_view()))
        posted = first.card.model_dump(mode="json")
        posted["image_url"] = posted["image_url"].removesuffix(".jpg") + ".png"
        shown = _message(5, "lineup:0:3", card_json=posted)

        redrawn, _, _ = await self._render(shown, RpcReply(ok=True, data=_view()))
        played, _, _ = await self._render(
            shown, RpcReply(ok=True, data=_view(current=False)), [shown, _message(6, "lineup:0:4")]
        )

        self.assertEqual(redrawn.file.filename, redrawn.card.attachment_name)
        self.assertEqual(redrawn.card.image_url, first.card.image_url)
        self.assertIsNone(played.file)
        self.assertEqual(played.card.image_url, posted["image_url"])

    async def test_a_played_lineup_stays_as_it_was_posted_but_gives_up_its_voice_buttons(self) -> None:
        """A recorded match is history -- unless a newer card of the lobby now owns the buttons."""
        played = RpcReply(ok=True, data=_view(current=False))
        posted, _, _ = await self._render(_message(5, "lineup:0:3"), RpcReply(ok=True, data=_view()))
        shown = posted.card.model_dump(mode="json")
        newest = _message(5, "lineup:0:3", card_json=shown)
        older = _message(5, "lineup:0:3", card_json=shown)

        kept, _, _ = await self._render(newest, played)
        stripped, _, draw = await self._render(older, played, [older, _message(6, "lineup:0:4")])

        self.assertIs(kept, KEEP)
        self.assertEqual(stripped.card, posted.card.model_copy(update={"answers": []}))
        self.assertIsNone(stripped.file)
        draw.assert_not_awaited()

    async def test_a_kind_nothing_renders_is_nothing_to_show(self) -> None:
        row = _message(1, "signup")
        row.kind = "mix.unknown"

        result, request, _ = await self._render(row, RpcReply(ok=True, data=_view()))

        self.assertIsNone(result)
        request.assert_not_awaited()
