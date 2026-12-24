"""Every game the platform has, and one it does not, through every card, form and picture the bot makes.

The bot may know nothing about a game but what its module says (:mod:`src.discipline_look`). So the walk is over the
registry -- a new game joins it by being registered -- plus :data:`AWKWARD`, a game nobody wrote with every answer a real
one happens not to give: no icons, no ladder, no Russian names, two roles on one letter and one on the letter the seat
form spends, more roles than the form has slots, an account provider the bot has no sentence for, a name too long for
an emoji, and a code as long as the database takes. What it catches is the three ways the bot used to fail a game
silently: a code where a name belongs, another game's picture, and a control that is simply not there.
"""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch
from urllib.parse import urlparse

import pytest

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shared.core.social import PROVIDERS  # noqa: E402
from shared.disciplines import DISCIPLINES, DimensionSpec, DisciplineSpec, RoleSpec  # noqa: E402
from shared.domain.roster_shape import FLEX_SLOT_CODE  # noqa: E402
from src.discipline_look import DisciplineLook  # noqa: E402
from src.interactions import copy  # noqa: E402
from src.interactions.actions import ALL_ROLES, NO_ROLE, form_roles, parse_custom_id, parse_setup_target  # noqa: E402
from src.interactions.cards import seat_modal  # noqa: E402
from src.interactions.dispatcher import ActionDispatcher, Outcome  # noqa: E402
from src.render.mix import SignupPlayer, lineup_picture, signup_card  # noqa: E402
from src.render.mix_lineup_image import LineupPicture, render_jpeg  # noqa: E402
from src.render.notifications import render_discord  # noqa: E402
from src.tools.emoji_sync import _collect  # noqa: E402
from src.ui import EMOJI, SHORTCODE  # noqa: E402

SITE = "https://owt.example"
FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
LOCALES = ("ru", "en")

AWKWARD = DisciplineSpec(
    code="awkward_game_with_the_longest_id",
    name="A Game With A Very Long Official Name",
    identity_provider="epic",
    dimensions=(
        DimensionSpec(
            "job",
            "Job",
            "single",
            True,
            tuple(
                RoleSpec(code, name)
                for code, name in (
                    ("assassin", "Assassin"),
                    ("mage", "Mage"),
                    ("marksman", "Marksman"),
                    ("healer", "Healer"),
                    ("hunter", "Hunter"),
                    ("warden_of_the_long_watch_i", "Warden I"),
                )
            ),
        ),
    ),
)


@pytest.fixture(autouse=True)
def _awkward_is_installed() -> Iterator[None]:
    epic = SimpleNamespace(label="Epic Games", supports_oauth=True)
    with patch.dict(DISCIPLINES, {AWKWARD.code: AWKWARD}), patch.dict(PROVIDERS, {"epic": epic}):
        yield


every_game = pytest.mark.parametrize("game", [*DISCIPLINES, AWKWARD.code])


def _codes(look: DisciplineLook) -> list[str]:
    """What must never reach a reader: the role codes that are not also what the role is called."""
    names = {look.role_name(locale, role.code) for role in look.roles for locale in LOCALES}
    return [role.code for role in look.roles if role.code not in names]


def _said(text: str, look: DisciplineLook) -> str:
    """``text`` as a reader sees it before any emoji is uploaded; no role code of ``look`` may be left in it."""
    said = SHORTCODE.sub(lambda match: match[2] or "", text)
    for code in _codes(look):
        assert not re.search(rf"\b{code}\b", said), f"{code!r} is a code, not a name:\n{said}"
    return said


def _players(look: DisciplineLook) -> list[SignupPlayer]:
    rows = [SignupPlayer(name=f"P{index}", role=role.code, rank=2000) for index, role in enumerate(look.roles)]
    return [*rows, SignupPlayer(name="Flexer", role=FLEX_SLOT_CODE, rank=None)] if look.spec.flex else rows


def _seat_state(look: DisciplineLook) -> dict[str, Any]:
    codes = [role.code for role in look.roles]
    return {
        "custom_game_id": 42,
        "name": "Mix",
        "discipline": look.spec.code,
        "seat": {
            "participation": "pool",
            "roles": [{"role": code} for code in reversed(codes)],
            "is_flex": True,
            "ranks": dict.fromkeys(codes, 2000),
            "divisions": {},
        },
        "unranked_roles": codes,
        "policy": {"can_edit_roles": True, "can_leave": True},
    }


@every_game
def test_the_signup_card_names_the_game_and_counts_its_roles(game: str) -> None:
    look = DisciplineLook.of(game)
    card = signup_card(
        mix_name="Mix",
        host_name="Host",
        board_url=f"{SITE}/balancer/mix/42",
        custom_game_id=42,
        self_signup="pool",
        status="draft",
        lobby_count=1,
        players=_players(look),
        updated_at=datetime(2026, 12, 22, tzinfo=UTC),
        look=look,
        lobbies=[],
    )

    assert look.name in card.text
    counters, *lines = _said(card.details or "", look).splitlines()
    counted = [look.role_name("ru", role.code) for role in look.roles] if look.picks_roles else []
    assert [name for name in counted if f"· {name} 1" not in counters] == []
    assert counters.count("·") == len(counted) + (look.picks_roles and look.spec.flex)
    provider = PROVIDERS[look.spec.identity_provider]
    assert (provider.label in lines[-1]) is provider.supports_oauth


@every_game
@pytest.mark.parametrize("locale", LOCALES)
def test_the_seat_panel_and_its_form_offer_exactly_the_games_roles(game: str, locale: copy.Locale) -> None:
    """A game with roles to order gets the button, the button opens the form on the seat as it is, and every role the
    form offers has its name -- however the roles are spelled."""
    look = DisciplineLook.of(game)
    state = _seat_state(look)
    head, details = copy.mix_text(locale, state)
    panel = _said(f"{head}\n{details}", look)
    view = ActionDispatcher(site_url=SITE, broker=lambda: None).reply(Outcome("ok", state), "mix.roles", locale)
    _container, row = view.to_components()
    setup = [parse_custom_id(button["custom_id"]) for button in row["components"] if "setup" in button["custom_id"]]

    if not look.picks_roles:
        assert setup == [] and form_roles(game) == ()
        return
    ranked = [line.removesuffix(" — 2000") for line in panel.splitlines() if line.endswith(" — 2000")]
    in_order = [look.role_name(locale, role.code) for role in reversed(look.roles)]
    assert all(line.endswith(f" {name}") for line, name in zip(ranked, in_order, strict=True))
    codes = [role.code for role in look.roles]
    assert not {ALL_ROLES, NO_ROLE} & set(codes), "the form's own two answers"
    [(_action, target)] = setup
    picked = list(reversed(codes))[:3]
    assert parse_setup_target(target) == (42, game, picked, True)
    first, *_others = seat_modal(locale, 42, game, picked, True).to_dict()["components"]
    options = first["component"]["options"]
    assert [option["value"] for option in options] == [*codes, "all"]
    assert [option["value"] for option in options if option["default"]] == picked[:1]
    _said("\n".join(option["label"] for option in options), look)


@every_game
@pytest.mark.parametrize("locale", LOCALES)
def test_tournament_cards_say_roles_in_the_games_words(game: str, locale: copy.Locale) -> None:
    look = DisciplineLook.of(game)
    for role in look.roles:
        invite = render_discord(
            "team_invite.received",
            {"team_name": "T", "tournament_name": "Cup", "slot_code": role.code, "is_substitute": True},
            locale=locale,
            site_url=SITE,
            look=look,
            name_game=True,
        )
        registration = copy.registration_text(
            locale,
            {"roles": [{"role": {"role": role.code}}], "team": {"name": "T", "slot_code": role.code}},
            look,
        )
        assert look.name in invite.text
        for said in (_said(invite.details or "", look), _said(registration, look)):
            assert (look.role_name(locale, role.code) in said) is look.picks_roles


@every_game
@pytest.mark.parametrize("locale", LOCALES)
def test_a_missing_account_is_named_by_its_service_and_sends_to_the_profile(game: str, locale: copy.Locale) -> None:
    provider = DisciplineLook.of(game).spec.identity_provider
    view = ActionDispatcher(site_url=SITE, broker=lambda: None).reply(
        Outcome("failed", code="forbidden", message=f"{provider}_not_linked"), "mix.join", locale
    )

    container, row = view.to_components()
    assert PROVIDERS[provider].label in container["components"][0]["content"]
    assert [button["url"] for button in row["components"]] == [f"{SITE}/?settings=profile"]


def _lineup(look: DisciplineLook, code: str) -> LineupPicture:
    """The picture of one lobby with one player, seated on ``code``."""
    return lineup_picture(
        mix_name="Mix",
        match_number=1,
        variant={"teams": [{"roster": {code: ["1"]}}]},
        players={"1": {"name": "P", "ratings": {code: 2000}}},
        team_names={},
        next_map=None,
        map_image=None,
        points_per_win=None,
        board_url=f"{SITE}/balancer/mix/42",
        look=look,
    )


@every_game
def test_the_lineup_picture_tells_the_roles_apart_whether_or_not_their_icons_arrived(game: str) -> None:
    """A role wears its own game's icon, or its name; a one-role game keeps no column for a mark it does not draw."""
    look = DisciplineLook.of(game)
    codes = [role.code for role in look.roles]
    seats = {code: _lineup(look, code).teams[0].seats[0] for code in codes}
    if not look.picks_roles:
        assert [seat.role for seat in seats.values()] == [None]
        return
    pictures = {code: _lineup(look, code) for code in (*codes, FLEX_SLOT_CODE)}
    assert [seat.role.name for seat in seats.values()] == [look.role_name("ru", code) for code in codes]
    assert not any(re.search(f"/disciplines/(?!{game}/)", seat.role.icon or "") for seat in seats.values())

    def drawn(picture: LineupPicture, *, loaded: bool) -> bytes:
        """Only the role's icon is loaded, never the rank's badge: the role is all that can differ."""
        icon = picture.teams[0].seats[0].role.icon
        path = FRONTEND / "public" / urlparse(icon or "").path.lstrip("/")
        return render_jpeg(picture, {icon: path.read_bytes()} if icon and loaded else {})

    written = {code: drawn(picture, loaded=False) for code, picture in pictures.items()}
    marked = {code: drawn(picture, loaded=True) for code, picture in pictures.items()}
    assert len(set(written.values())) == len(set(marked.values())) == len(pictures)
    assert [code for code in codes if marked[code] != written[code]] == [
        role.code for role in look.roles if role.attrs.get("icon")
    ]


@every_game
def test_every_emoji_a_game_can_name_is_uploaded_and_is_its_own(game: str) -> None:
    look = DisciplineLook.of(game)
    # Ranks may share a picture, and with it an emoji; two pictures may not share an emoji.
    pictures = {(name, path) for name, path, _tint in look.pictures()}
    named = {name for name, _path in pictures}
    others = {name for code in DISCIPLINES if code != game for name, _path, _tint in DisciplineLook.of(code).pictures()}

    assert len(named) == len(pictures)
    assert named <= _collect([]).keys()
    assert named.isdisjoint(others | EMOJI.keys())
    assert all(re.fullmatch("[a-z0-9_]{1,28}", name) for name in named)
    for role in look.roles:
        mark = look.role_mark("ru", role.code)
        assert SHORTCODE.sub(lambda match: match[2] or "", mark) == look.role_name("ru", role.code)


def test_alike_roles_of_alike_games_have_an_emoji_each() -> None:
    """Discord takes 28 characters after ``owt_``; cut alone, two long names would share one picture."""
    icon = {"icon": "/disciplines/overwatch/roles/tank.svg"}
    twins = tuple(RoleSpec(f"warden_of_the_long_watch_{suffix}", "Warden", icon) for suffix in ("i", "ii"))
    jobs = (DimensionSpec("job", "Job", "single", True, (RoleSpec("tank", "Tank", icon), *twins)),)
    looks = [DisciplineLook(DisciplineSpec(code, code, dimensions=jobs)) for code in ("one", "two")]

    names = [name for look in looks for name, _path, _tint in look.pictures()]

    assert len(set(names)) == 6
    assert max(map(len, names)) <= 28


@pytest.mark.parametrize("game", list(DISCIPLINES))
@pytest.mark.parametrize("locale", LOCALES)
def test_the_site_calls_every_role_the_same(game: str, locale: str) -> None:
    """The site words roles in its own messages (``common.roles``): one role, two names is a player asking which is
    theirs."""
    messages = json.loads((FRONTEND / "src" / "i18n" / "messages" / f"{locale}.json").read_text(encoding="utf-8"))
    look = DisciplineLook.of(game)
    ours = {role.code: look.role_name(locale, role.code) for role in look.roles} if look.picks_roles else {}

    assert {code: messages["common"]["roles"].get(code) for code in ours} == ours
