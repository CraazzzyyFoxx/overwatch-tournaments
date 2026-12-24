"""The caller owns the session read, and only chooses to post it for this invocation."""

import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import discord
import pytest
from discord import app_commands

from shared.schemas.rpc import rpc_error, rpc_ok
from src.cogs.interactions import InteractionsCog, SlashTranslator
from src.interactions import dispatcher as module
from src.interactions.dispatcher import IDENTITY_SUBJECT, Outcome
from tests.test_interactions import IDENTITY, SITE, _dispatcher, _interaction, _reply_text, _Rpc
from tests.test_session_picture import answer

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


DAYS = "rpc.stats.rank.play_days"
REFRESH = "rpc.stats.rank.play_refresh"


@pytest.mark.parametrize("share,guild", [(False, None), (True, 123)])
async def test_session_card_visibility_and_link(share, guild):
    day = answer("2026-11-20")
    rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), DAYS: rpc_ok(day.model_dump(mode="json"))})
    workspaces = MagicMock(
        list_ids_by_discord_guild=AsyncMock(return_value=[12]),
        get=AsyncMock(return_value=MagicMock(timezone="Europe/Moscow")),
    )
    command = _interaction(guild_id=guild)
    with patch.object(module, "request_rpc", rpc), patch("src.render._load_images", AsyncMock(return_value={})):
        await _dispatcher(workspaces).show_session(command, str(day.day), share)
    query = {"day": [str(day.day)], **({"tz": ["Europe/Moscow"]} if guild else {})}
    assert rpc.calls[-1] == (DAYS, {"identity": IDENTITY, "query": query})
    command.response.defer.assert_awaited_once_with(ephemeral=not share, thinking=True)
    sent = command.followup.send.await_args.kwargs
    assert sent["ephemeral"] is not share
    assert "20 ноября 2026 · Победы и поражения: 7–6" in _reply_text(sent["view"])
    container, row = sent["view"].to_components()
    assert container["components"][-1]["items"][0]["media"]["url"] == "attachment://" + sent["file"].filename
    assert row["components"][0]["url"] == SITE + "/users/Replay-1234?tab=sessions&day=2026-11-20"
    if guild is None:
        workspaces.get.assert_not_awaited()


@pytest.mark.parametrize("queued,polls", [(False, 0), (True, 5)])
async def test_failed_or_unfinished_refresh_keeps_the_original_answer(queued, polls):
    day = answer("latest")
    rpc = _Rpc(
        {
            IDENTITY_SUBJECT: rpc_ok(IDENTITY),
            DAYS: rpc_ok(day.model_dump(mode="json")),
            REFRESH: rpc_ok({"enqueued": 2}) if queued else RuntimeError("broker offline"),
        }
    )
    command = _interaction()
    with (
        patch.object(module, "request_rpc", rpc),
        patch("asyncio.sleep", AsyncMock()) as sleep,
        patch("src.render._load_images", AsyncMock(return_value={})),
    ):
        await _dispatcher().show_session(command, None, False)
    assert rpc.subjects() == [IDENTITY_SUBJECT, DAYS, REFRESH] + [DAYS] * polls
    assert all(call.args == (2,) for call in sleep.await_args_list) and sleep.await_count == polls
    assert "3–2" in _reply_text(command.followup.send.await_args.kwargs["view"])
    assert rpc.calls[2][1] == {"identity": IDENTITY, "query": {}}


async def test_refresh_waits_for_every_account_being_read_again():
    day = answer("latest")
    second = day.accounts[0].model_copy(update={"social_account_id": 9876})
    day.accounts.append(second)
    half, whole = day.model_copy(deep=True), day.model_copy(deep=True)
    for fresh, moved, won in ((half, 1, 4), (whole, 2, 5)):
        fresh.selected.won = won
        for account in fresh.accounts[:moved]:
            account.fetched_at += timedelta(minutes=5)
    answers = [reply.model_dump(mode="json") for reply in (day, half, half, whole)]
    answers.insert(1, {"enqueued": 2})
    rpc = AsyncMock(side_effect=[Outcome("ok", data) for data in answers])
    command = _interaction()
    dispatcher = _dispatcher()
    with (
        patch.object(dispatcher, "_call", rpc),
        patch("asyncio.sleep", AsyncMock()) as sleep,
        patch("src.render._load_images", AsyncMock(return_value={})),
    ):
        await dispatcher.show_session(command, None, False)
    assert sleep.await_count == 3
    assert "5–2" in _reply_text(command.followup.send.await_args.kwargs["view"])


async def test_a_day_typed_by_hand_is_read_or_explained():
    dispatcher = _dispatcher()
    call = AsyncMock(return_value=Outcome("ok", answer("2026-11-20").model_dump(mode="json")))
    with patch.object(dispatcher, "_call", call), patch("src.render._load_images", AsyncMock(return_value={})):
        compact, wrong = _interaction(), _interaction()
        await dispatcher.show_session(compact, " 20261120 ", False)
        assert "7–6" in _reply_text(compact.followup.send.await_args.kwargs["view"])
        assert call.await_args.args[2]["query"]["day"] == ["2026-11-20"]
        call.reset_mock()
        await dispatcher.show_session(wrong, "вчера", True)
    call.assert_not_awaited()
    sent = wrong.followup.send.await_args.kwargs
    assert sent["ephemeral"] and "2026-11-20" in _reply_text(sent["view"])


async def test_refresh_notices_even_a_less_recent_account_and_stops():
    day = answer("latest")
    day.today = day.day
    other = day.accounts[0].model_copy(
        update={"social_account_id": 9876, "fetched_at": day.accounts[0].fetched_at - timedelta(days=3)}
    )
    day.accounts.append(other)
    fresh = day.model_copy(deep=True)
    fresh.accounts[1].fetched_at += timedelta(minutes=5)
    fresh.selected.won += 1
    rpc = AsyncMock(
        side_effect=[
            Outcome("ok", day.model_dump(mode="json")),
            Outcome("ok", {"enqueued": 1}),
            Outcome("ok", day.model_dump(mode="json")),
            Outcome("ok", fresh.model_dump(mode="json")),
        ]
    )
    command = _interaction()
    dispatcher = _dispatcher()
    with (
        patch.object(dispatcher, "_call", rpc),
        patch("asyncio.sleep", AsyncMock()) as sleep,
        patch("src.render._load_images", AsyncMock(return_value={})),
    ):
        await dispatcher.show_session(command, str(day.today), False)
    assert [c.args[1] for c in rpc.await_args_list] == [DAYS, REFRESH, DAYS, DAYS]
    assert sleep.await_count == 2
    assert "4–2" in _reply_text(command.followup.send.await_args.kwargs["view"])


@pytest.mark.parametrize(
    "locale,needle,label",
    [
        ("ru", "ноября", "20 ноября · 7–6"),
        ("en-US", "11-20", "November 20 · 7–6"),
        ("ru", "только", "19 декабря · только рейтинг"),
        ("en-US", "rank only", "December 19 · rank only"),
    ],
)
async def test_autocomplete_matches_localized_or_iso_date_and_rank_only(locale, needle, label):
    data = answer("rank-only" if ("только" in needle or "rank" in needle) else "2026-11-20").model_dump(mode="json")
    data["earlier"] = None
    dispatcher = _dispatcher()
    with patch.object(dispatcher, "_call", AsyncMock(return_value=Outcome("ok", data))):
        options = await dispatcher.session_choices(_interaction(locale=locale), needle)
        recent = await dispatcher.session_choices(_interaction(locale=locale), "")
    assert label in [o.name for o in options]
    assert [o.value for o in recent] == sorted((m["day"] for m in data["days"]), reverse=True)[:25]


async def test_entire_autocomplete_has_one_deadline():
    dispatcher = _dispatcher()

    async def stalled(*args):
        await asyncio.Event().wait()

    with patch.object(dispatcher, "_session_query", stalled), patch.object(module, "_AUTOCOMPLETE_TIMEOUT", 0.01):
        assert await asyncio.wait_for(dispatcher.session_choices(_interaction(), ""), timeout=0.3) == []


@pytest.mark.parametrize(
    "subject,error,expected",
    [(IDENTITY_SUBJECT, "not_found", "Discord"), (DAYS, "not_found", "профиль игрока"), (DAYS, "unavailable", "")],
)
async def test_session_refusals_do_not_make_a_picture(subject, error, expected):
    rpc = _Rpc(
        {
            IDENTITY_SUBJECT: rpc_ok(IDENTITY),
            subject: rpc_error(error, "player_not_linked" if subject == DAYS else "not found"),
        }
    )
    command = _interaction()
    with patch.object(module, "request_rpc", rpc):
        dispatcher = _dispatcher()
        await dispatcher.show_session(command, "2026-11-20", False)
        assert await dispatcher.session_choices(command, "") == []
    sent = command.followup.send.await_args.kwargs
    text = _reply_text(sent["view"])
    assert (expected or module.copy.text("ru", "unavailable")) in text
    assert "file" not in sent and "player_not_linked" not in text


@pytest.mark.parametrize("has_read", [True, False])
async def test_no_observed_day_reports_last_read_without_a_zero_score(has_read):
    day = answer("latest")
    day.selected = None
    if not has_read:
        day.accounts = []
    dispatcher = _dispatcher()
    command = _interaction(locale="en-US")
    with patch.object(dispatcher, "_call", AsyncMock(return_value=Outcome("ok", day.model_dump(mode="json")))):
        await dispatcher.show_session(command, str(day.day), False)
    sent = command.followup.send.await_args.kwargs
    text = _reply_text(sent["view"])
    assert "No games were seen" in text and "0–0" not in text and "file" not in sent
    assert ("Profile last read: December" if has_read else "hasn't been read") in text


async def test_session_registration_and_translations():
    tree = MagicMock(
        allowed_contexts=app_commands.AppCommandContext(), allowed_installs=app_commands.AppInstallationType()
    )
    payload = await InteractionsCog.session.get_translated_payload(tree, SlashTranslator())
    assert not InteractionsCog.session.guild_only
    day, share = payload["options"]
    assert day["autocomplete"] and not day.get("required")
    assert share["type"] == discord.AppCommandOptionType.boolean.value and not share.get("required")
    assert (
        share["description"] == "Показать всем в канале"
        and share["description_localizations"]["en-US"] == "Show everyone in the channel"
    )
