"""Card action buttons: who the bot acts as, what it calls, and what the card becomes.

The security half is the first class: the bot must never call an action RPC for
a Discord user who has not linked an account, and the identity it acts with is
the one identity-service returned -- never one assembled here. The rest pins
the user-visible contract: refusals worded by their machine code, and a DM card
that loses its spent buttons while a channel post is never touched.
"""

import sys
from copy import deepcopy
from pathlib import Path
from typing import Any, get_args
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import discord  # noqa: E402

from shared.disciplines import DISCIPLINES  # noqa: E402
from shared.schemas.rpc import parse_rpc, rpc_error, rpc_ok  # noqa: E402
from src.cogs.interactions import InteractionsCog, SlashTranslator  # noqa: E402
from src.discipline_look import DisciplineLook  # noqa: E402
from src.interactions import copy  # noqa: E402
from src.interactions import dispatcher as dispatcher_module  # noqa: E402
from src.interactions.actions import (  # noqa: E402
    ACTIONS,
    parse_custom_id,
    parse_setup_target,
    setup_target,
)
from src.interactions.cards import card_view, seat_modal, settle  # noqa: E402
from src.interactions.dispatcher import (  # noqa: E402
    IDENTITY_SUBJECT,
    MIX_CURRENT_SUBJECT,
    MIX_HOSTED_SUBJECT,
    MIX_OPEN_SUBJECT,
    MIX_SEAT_SUBJECT,
    ActionDispatcher,
    Outcome,
)
from src.render.card import DiscordAction, DiscordCard  # noqa: E402
from src.render.notifications import render_discord  # noqa: E402
from src.ui import GREEN  # noqa: E402

SITE = "https://owt.example"
IDENTITY = {"sub": 77, "username": "kira", "credential_type": "discord", "workspaces": []}


class _Rpc:
    """Stands in for ``request_rpc``: canned envelopes by subject, calls recorded."""

    def __init__(self, replies: dict[str, Any]) -> None:
        self.replies = replies
        self.calls: list[tuple[str, dict[str, Any]]] = []
        #: One per call, in order: an action that may legitimately take seconds asks for longer.
        self.timeouts: list[float] = []

    async def __call__(self, broker: Any, payload: dict[str, Any], queue: str, *, timeout: float) -> Any:
        self.calls.append((queue, payload))
        self.timeouts.append(timeout)
        reply = self.replies[queue]
        if isinstance(reply, Exception):
            raise reply
        return parse_rpc(reply)

    def subjects(self) -> list[str]:
        return [queue for queue, _ in self.calls]


class _SeatService:
    """Stands in for balancer's self-service: one player's seat, changed the way ``self_update``/``self_away`` do.

    A body is checked as strictly as the real schemas check it (``extra="forbid"``, strict booleans, the mix
    game's own rated dimension and roles) and the answer is the state the change left behind -- so a test proves
    a click by what the seat became and what the panel then shows, never by the arguments it was sent.
    """

    def __init__(self, state: dict[str, Any]) -> None:
        self.state = state

    @property
    def seat(self) -> dict[str, Any]:
        return self.state["seat"]

    async def __call__(self, broker: Any, payload: dict[str, Any], queue: str, *, timeout: float) -> Any:
        if queue == IDENTITY_SUBJECT:
            return parse_rpc(rpc_ok(IDENTITY))
        body = payload.get("payload")
        if payload.get("custom_game_id") != self.state["custom_game_id"] or not isinstance(body, dict):
            return parse_rpc(rpc_error("not_found", "no such mix"))
        if queue == "rpc.balancer.custom.self_away" and set(body) == {"away"} and isinstance(body["away"], bool):
            self.seat["away"] = body["away"]
        elif queue == "rpc.balancer.custom.self_update" and self._valid_update(body):
            self.seat.update(body)
        else:
            return parse_rpc(rpc_error("validation_error", f"{queue} refused {body!r}"))
        return parse_rpc(rpc_ok(deepcopy(self.state)))

    def _valid_update(self, body: dict[str, Any]) -> bool:
        dimension = DISCIPLINES[self.state["discipline"]].rated_dimension
        allowed = [{"dimension": dimension.code, "role": role.code} for role in dimension.roles]
        roles = body.get("roles")
        return (
            set(body) <= {"roles", "is_flex"}
            and isinstance(body.get("is_flex", False), bool)
            and (roles is None or isinstance(roles, list) and all(role in allowed for role in roles))
        )


def _session_maker() -> MagicMock:
    """``async with session_maker() as session`` over a session nothing reads."""
    maker = MagicMock()
    maker.return_value.__aenter__ = AsyncMock(return_value=MagicMock())
    maker.return_value.__aexit__ = AsyncMock(return_value=False)
    return maker


def _dispatcher(workspaces: Any = None, games: Any = None, tournaments: Any = None) -> ActionDispatcher:
    return ActionDispatcher(
        site_url=SITE,
        broker=lambda: object(),
        session_maker=_session_maker() if workspaces is not None or tournaments is not None else None,
        workspaces=workspaces if workspaces is not None else MagicMock(),
        games=games if games is not None else MagicMock(),
        tournaments=tournaments if tournaments is not None else MagicMock(),
    )


def _games(*, workspace_id: int, name: str = "Пятничный микс") -> MagicMock:
    game = MagicMock(workspace_id=workspace_id)
    game.name = name
    return MagicMock(get=AsyncMock(return_value=game))


def _invite_card() -> DiscordCard:
    return DiscordCard(
        text="### Team invite",
        answers=[
            {"type": "action", "label": "Accept", "action": "invite.accept", "target": "42", "style": "success"},
            {"type": "action", "label": "Decline", "action": "invite.decline", "target": "42", "style": "danger"},
        ],
        rows=[
            [
                {"type": "link", "label": "View participants", "url": f"{SITE}/tournaments/3/participants"},
                {"type": "action", "label": "🔕", "action": "notifications.menu", "target": "all"},
            ],
        ],
    )


def _mix_state(**overrides: Any) -> dict[str, Any]:
    """The ``self_*`` wire answer: a seated player who may reorder their roles."""
    state: dict[str, Any] = {
        "custom_game_id": 42,
        "name": "Пятничный микс",
        "status": "balanced",
        "self_signup": "pool",
        "self_role_edit": True,
        "discipline": "overwatch",
        "seat": {
            "participation": "pool",
            "roles": [{"dimension": "player_role", "role": code} for code in ("tank", "support")],
            "is_flex": False,
            "ranks": {"tank": 3100, "damage": None, "support": None},
            "divisions": {"tank": {"name": "Diamond 4", "slug": "diamond-4"}, "damage": None, "support": None},
        },
        "unranked_roles": ["support"],
        "policy": {
            "can_join": False,
            "can_leave": True,
            "can_edit_roles": True,
            "join_blocker": "already_joined",
            "edit_blocker": None,
        },
    }
    state.update(overrides)
    return state


def _lol_state() -> dict[str, Any]:
    """A LoL seat with no order picked yet and flex off; ranked on jungle alone."""
    state = _mix_state(discipline="lol")
    state["seat"] = {**state["seat"], "roles": [], "is_flex": False, "ranks": {"jungle": 2450}, "divisions": {}}
    state["unranked_roles"] = []
    return state


def _interaction(*, guild_id: int | None = None, locale: str = "ru", ephemeral: bool = False) -> MagicMock:
    return MagicMock(
        user=MagicMock(id=4242),
        locale=locale,
        guild_id=guild_id,
        message=MagicMock(flags=MagicMock(ephemeral=ephemeral)),
        response=MagicMock(defer=AsyncMock(), send_message=AsyncMock(), send_modal=AsyncMock()),
        followup=MagicMock(send=AsyncMock()),
        edit_original_response=AsyncMock(),
    )


def _reply_text(view: discord.ui.LayoutView) -> str:
    """Every line the coloured container holds: the heading and, past the divider, the details."""
    container, *_rows = view.to_components()
    return "\n".join(child["content"] for child in container["components"] if child["type"] == 10)


class ActingAsTheClickerTests(IsolatedAsyncioTestCase):
    async def test_an_unlinked_discord_user_triggers_no_platform_call(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_error("not_found", "Discord account is not linked")})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(4242, "invite.accept", "42")

        self.assertEqual(outcome.status, "not_linked")
        self.assertEqual(rpc.subjects(), [IDENTITY_SUBJECT])

    async def test_the_action_runs_with_the_identity_identity_service_returned(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.tournament.regteam_accept": rpc_ok({"id": 1})})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(4242, "invite.accept", "42")

        self.assertEqual(outcome.status, "ok")
        (_, lookup), (subject, body) = rpc.calls
        self.assertEqual(lookup, {"discord_user_id": "4242"})
        self.assertEqual(subject, "rpc.tournament.regteam_accept")
        self.assertEqual(body, {"identity": IDENTITY, "payload": {"invite_id": 42}})

    async def test_the_entry_buttons_send_the_registration_node_as_a_query_parameter(self) -> None:
        """The entry routes require ``?registration_node_id=``; the target is ``<tournament>-<node>``."""
        replies = {
            IDENTITY_SUBJECT: rpc_ok(IDENTITY),
            "rpc.tournament.reg_pub_check_in": rpc_ok({"id": 1}),
            "rpc.tournament.reg_pub_get_me": rpc_ok(None),
        }
        rpc = _Rpc(replies)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher().perform(4242, "check_in", "3-7")
            await _dispatcher().perform(4242, "registration.view", "3-7")
            malformed = await _dispatcher().perform(4242, "check_in", "3")

        expected = {"identity": IDENTITY, "tournament_id": 3, "query": {"registration_node_id": ["7"]}}
        self.assertEqual(
            [call for call in rpc.calls if call[0] != IDENTITY_SUBJECT],
            [("rpc.tournament.reg_pub_check_in", expected), ("rpc.tournament.reg_pub_get_me", expected)],
        )
        self.assertEqual((malformed.status, malformed.code), ("failed", "bad_values"))

    async def test_a_deactivated_account_is_not_acted_for(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_error("forbidden", "Inactive user")})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(4242, "check_in", "3-7")

        self.assertEqual(outcome.status, "inactive")
        self.assertEqual(rpc.subjects(), [IDENTITY_SUBJECT])

    async def test_a_platform_that_does_not_answer_is_unavailable_not_a_refusal(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.tournament.reg_pub_check_in": TimeoutError()})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(4242, "check_in", "3-7")

        self.assertEqual(outcome.status, "unavailable")

    async def test_a_second_click_inside_the_window_reuses_the_identity(self) -> None:
        """A mix panel is a chain of clicks; asking who the clicker is once covers the lot."""
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.tournament.reg_pub_check_in": rpc_ok({"id": 1})})
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await dispatcher.perform(4242, "check_in", "3-7")
            await dispatcher.perform(4242, "check_in", "3-7")

        self.assertEqual(rpc.subjects().count(IDENTITY_SUBJECT), 1)
        self.assertEqual(rpc.subjects().count("rpc.tournament.reg_pub_check_in"), 2)

    async def test_an_unlinked_account_is_asked_again_on_the_next_click(self) -> None:
        """Caching a "not linked" would hide the link the clicker just made."""
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_error("not_found", "Discord account is not linked")})
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await dispatcher.perform(4242, "check_in", "3-7")
            await dispatcher.perform(4242, "check_in", "3-7")

        self.assertEqual(rpc.subjects(), [IDENTITY_SUBJECT, IDENTITY_SUBJECT])


class ButtonContractTests(IsolatedAsyncioTestCase):
    def test_every_action_the_card_contract_allows_is_one_the_bot_answers(self) -> None:
        self.assertEqual(set(ACTIONS), set(get_args(DiscordAction)))

    def test_only_well_formed_buttons_reach_an_action(self) -> None:
        self.assertEqual(parse_custom_id("owt:invite.accept:42"), ("invite.accept", "42"))
        self.assertEqual(parse_custom_id("owt:notifications.mute:all"), ("notifications.mute", "all"))
        for refused in (
            "owt:invite.accept:abc",  # an id that is not one
            "owt:notifications.mute:team",  # muting is all or nothing
            "owt:admin.delete:1",  # an action that is not on the list
            "someone-else:button",
            None,
        ):
            self.assertIsNone(parse_custom_id(refused), refused)
        self.assertEqual(parse_custom_id("owt:check_in:3-7"), ("check_in", "3-7"))
        self.assertIsNone(parse_custom_id("owt:check_in:3"))  # the pre-flow format: no registration node
        self.assertIsNone(parse_custom_id("owt:registration.view:3"))

    async def test_a_refusal_is_worded_by_its_machine_code(self) -> None:
        error = rpc_error(
            "conflict",
            "This invite has expired",
            {"fields": [{"field": None, "msg": "This invite has expired", "code": "invite_expired"}]},
        )
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.tournament.regteam_accept": error})
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "invite.accept", "42")

        self.assertEqual((outcome.status, outcome.code), ("failed", "invite_expired"))
        self.assertIn("Срок приглашения истёк", _reply_text(dispatcher.reply(outcome, "invite.accept", "ru")))


class CardLayoutTests(IsolatedAsyncioTestCase):
    """What the coloured container holds, and in which order."""

    async def test_a_cards_own_picture_hangs_under_its_text(self) -> None:
        """``image_url`` is the card's subject (an encounter's OpenGraph image),
        so it is a full-width gallery below the details, not the thumbnail."""
        plain = card_view(DiscordCard(text="### Match", details="**Starts:** soon"))
        with_image = card_view(
            DiscordCard(text="### Match", details="**Starts:** soon", image_url="https://og.example/5.png")
        )

        (bare,) = plain.to_components()
        (container,) = with_image.to_components()
        # 10 text, 14 separator, 12 media gallery.
        self.assertEqual([child["type"] for child in bare["components"]], [10, 14, 10])
        self.assertEqual([child["type"] for child in container["components"]], [10, 14, 10, 12])
        gallery = container["components"][-1]
        self.assertEqual([item["media"]["url"] for item in gallery["items"]], ["https://og.example/5.png"])


class CardAfterTheClickTests(IsolatedAsyncioTestCase):
    async def test_settling_removes_only_the_spent_buttons(self) -> None:
        settled = settle(card_view(_invite_card()), retire=ACTIONS["invite.accept"].settles, note="-# accepted")

        container, remaining = settled.to_components()
        labels = [button["label"] for button in remaining["components"]]
        self.assertEqual(labels, ["View participants", "🔕"])
        # The spent row leaves the card entirely; only the heading and the note remain.
        _heading, note = container["components"]
        self.assertEqual(note["content"], "-# accepted")

    async def test_a_dm_card_loses_its_spent_buttons_and_a_channel_post_is_never_edited(self) -> None:
        replies = {IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.tournament.regteam_accept": rpc_ok({"id": 1})}
        dm, post = _interaction(guild_id=None), _interaction(guild_id=555)

        with (
            patch.object(dispatcher_module, "request_rpc", _Rpc(replies)),
            patch.object(discord.ui.LayoutView, "from_message", side_effect=lambda *a, **k: card_view(_invite_card())),
        ):
            await _dispatcher().handle(dm, "invite.accept", "42")
            await _dispatcher().handle(post, "invite.accept", "42")

        for interaction in (dm, post):
            interaction.response.defer.assert_awaited_once()
            self.assertTrue(interaction.followup.send.await_args.kwargs["ephemeral"])
        container, *_rows = dm.edit_original_response.await_args.kwargs["view"].to_components()
        self.assertIn("Вы приняли приглашение", container["components"][-1]["content"])
        post.edit_original_response.assert_not_awaited()

    async def test_a_retired_button_is_answered_instead_of_failing_silently(self) -> None:
        dispatcher = MagicMock(handle=AsyncMock())
        cog = InteractionsCog(MagicMock(action_dispatcher=dispatcher))
        stale = _interaction(locale="en-US")
        stale.type = discord.InteractionType.component
        stale.data = {"custom_id": "owt:admin.delete:1"}
        foreign = _interaction()
        foreign.type = discord.InteractionType.component
        foreign.data = {"custom_id": "poll:vote:1"}

        await cog.on_interaction(stale)
        await cog.on_interaction(foreign)

        dispatcher.handle.assert_not_awaited()
        self.assertIn("no longer works", stale.response.send_message.await_args.args[0])
        foreign.response.send_message.assert_not_awaited()


class MuteEverythingTests(IsolatedAsyncioTestCase):
    """The card only carries a small trigger; the switch itself is shown to the reader alone."""

    async def test_the_trigger_opens_a_private_prompt_without_touching_the_platform(self) -> None:
        rpc = _Rpc({})
        dm = _interaction()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher().handle(dm, "notifications.menu", "all")

        self.assertEqual(rpc.calls, [])
        sent = dm.followup.send.await_args.kwargs
        self.assertTrue(sent["ephemeral"])
        _container, row = sent["view"].to_components()
        custom_ids = [b.get("custom_id") for b in row["components"]]
        self.assertIn("owt:notifications.mute:all", custom_ids)

    async def test_muting_switches_every_group_off_and_answers_in_place(self) -> None:
        replies = {IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.app.notification_preferences_update": rpc_ok({})}
        rpc = _Rpc(replies)
        prompt = _interaction(ephemeral=True)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher().handle(prompt, "notifications.mute", "all")

        (_, body) = rpc.calls[-1]
        self.assertEqual(
            body["payload"],
            {
                "discord_dm": dict.fromkeys(
                    ("tournament", "matches", "team", "staff", "favorites", "invites", "platform"), False
                )
            },
        )
        # The prompt becomes the answer rather than gaining a second reply beneath it.
        prompt.followup.send.assert_not_awaited()
        self.assertIn("отключены", _reply_text(prompt.edit_original_response.await_args.kwargs["view"]))


class MuteCommunityTests(IsolatedAsyncioTestCase):
    async def test_one_click_stops_that_communitys_invites_even_if_it_is_gone_by_now(self) -> None:
        payload = {"tournament_id": 3, "tournament_name": "Cup", "workspace_id": 7, "workspace_name": "Org"}
        card = render_discord("registration.invite", payload, locale="ru", site_url=SITE, personal=True)
        gone = {"fields": [{"field": None, "msg": "Unknown workspace(s): [7]", "code": "workspace_not_found"}]}
        for name, answer in (
            ("saved", rpc_ok({})),
            ("deleted since", rpc_error("unprocessable", "Unknown workspace(s): [7]", gone)),
        ):
            with self.subTest(name):
                rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.app.notification_preferences_update": answer})
                dm = _interaction()
                with (
                    patch.object(dispatcher_module, "request_rpc", rpc),
                    patch.object(discord.ui.LayoutView, "from_message", side_effect=lambda *a, **k: card_view(card)),
                ):
                    await _dispatcher().handle(dm, *parse_custom_id("owt:notifications.mute_workspace:7"))

                self.assertEqual({"invite_workspaces": {"7": False}}, rpc.calls[-1][1]["payload"])
                container, row = dm.followup.send.await_args.kwargs["view"].to_components()
                self.assertEqual(GREEN, container["accent_color"])
                self.assertEqual([f"{SITE}/?settings=notifications"], [button["url"] for button in row["components"]])
                # The card keeps its sign-up link and loses the spent button.
                _container, left = dm.edit_original_response.await_args.kwargs["view"].to_components()
                self.assertEqual(
                    [f"{SITE}/tournaments/3", "owt:notifications.menu:all"],
                    [button.get("url") or button["custom_id"] for button in left["components"]],
                )

    def test_the_target_is_one_workspace_id(self) -> None:
        for refused in ("all", "7-1", "x"):
            self.assertIsNone(parse_custom_id(f"owt:notifications.mute_workspace:{refused}"), refused)


class SeatFormTests(IsolatedAsyncioTestCase):
    """The seat form: what the button carries into it, and what the submit becomes on the wire."""

    def test_the_setup_target_carries_the_whole_form_both_ways(self) -> None:
        """A modal must be the first answer to a click, so the form is opened
        from the target alone -- game, roles, order and flex -- and has to
        survive the round trip exactly."""
        for roles, is_flex in (
            (["tank", "support"], True),
            (["damage"], False),
            (["support", "damage", "tank"], True),
            (None, False),  # every ranked role
            ([], True),  # nothing picked yet
        ):
            target = setup_target(42, "overwatch", roles, is_flex)
            self.assertEqual(parse_setup_target(target), (42, "overwatch", roles, is_flex), target)
            self.assertEqual(parse_custom_id(f"owt:mix.setup:{target}"), ("mix.setup", target))
        self.assertEqual(setup_target(42, "overwatch", ["tank", "support"], True), "42-overwatch-02-1")
        self.assertEqual(setup_target(42, "overwatch", None, False), "42-overwatch-a-0")
        self.assertEqual(setup_target(42, "overwatch", [], False), "42-overwatch-x-0")

    def test_a_forged_setup_target_never_reaches_an_action(self) -> None:
        for refused in (
            "owt:mix.setup:42-overwatch-00-1",  # a role twice
            "owt:mix.setup:42-overwatch-03-1",  # a place no role holds
            "owt:mix.setup:42-overwatch-ts-1",  # the format before places: first letters
            "owt:mix.setup:42",
            "owt:mix.setup:42-overwatch-02-2",
            "owt:mix.setup:42-ts-1",  # the pre-П3 format: no game
            "owt:mix.setup:42-deadlock-a-0",  # one role: no form
            "owt:mix.setup:42-chess-a-0",  # no such game
            "owt:mix.seat_set:42",
            "owt:mix.seat_set:42-deadlock",
        ):
            self.assertIsNone(parse_custom_id(refused), refused)

    async def test_the_form_opens_on_the_click_itself_and_calls_nothing(self) -> None:
        rpc = _Rpc({})
        cog = InteractionsCog(MagicMock(action_dispatcher=_dispatcher()))
        click = _interaction(ephemeral=True)
        click.type = discord.InteractionType.component
        click.data = {"custom_id": "owt:mix.setup:42-overwatch-02-1"}

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await cog.on_interaction(click)

        self.assertEqual(rpc.calls, [])
        # Discord takes a modal only as the *first* response: a defer would lose it.
        click.response.defer.assert_not_awaited()
        (modal,) = click.response.send_modal.await_args.args
        form = modal.to_dict()
        self.assertEqual(form["custom_id"], "owt:mix.seat_set:42-overwatch")
        self.assertEqual(form["title"], "Моё место")
        fields = {label["component"]["custom_id"]: label["component"] for label in form["components"]}
        self.assertEqual(list(fields), ["role1", "role2", "role3", "flex"])
        # Opened filled in: tank first, support second, nothing third, flex on.
        picked = {
            name: [option["value"] for option in field["options"] if option["default"]]
            for name, field in fields.items()
            if field["type"] == 21
        }
        self.assertEqual(picked, {"role1": ["tank"], "role2": ["support"], "role3": ["none"]})
        self.assertTrue(fields["flex"]["default"])

    async def test_the_submitted_form_becomes_one_self_update(self) -> None:
        """The three slots are a priority order, so it is kept; a role ticked
        twice is one role, and the empty slots simply do not appear."""
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.balancer.custom.self_update": rpc_ok(_mix_state())})
        cog = InteractionsCog(MagicMock(action_dispatcher=_dispatcher()))
        submit = _interaction(ephemeral=True)
        submit.type = discord.InteractionType.modal_submit
        submit.data = {
            "custom_id": "owt:mix.seat_set:42-overwatch",
            "components": [
                {"type": 18, "component": {"type": 21, "custom_id": "role1", "value": "support"}},
                {"type": 18, "component": {"type": 21, "custom_id": "role2", "value": "tank"}},
                {"type": 18, "component": {"type": 21, "custom_id": "role3", "value": "support"}},
                {"type": 18, "component": {"type": 23, "custom_id": "flex", "value": True}},
            ],
        }

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await cog.on_interaction(submit)

        subject, body = rpc.calls[-1]
        self.assertEqual(subject, "rpc.balancer.custom.self_update")
        self.assertEqual(body["custom_game_id"], 42)
        self.assertEqual(
            body["payload"],
            {
                "roles": [{"dimension": "player_role", "role": code} for code in ("support", "tank")],
                "is_flex": True,
            },
        )
        # The form was opened from a panel only the clicker sees: the answer
        # replaces that panel instead of stacking another reply under it.
        submit.followup.send.assert_not_awaited()
        self.assertIn("Пятничный микс", _reply_text(submit.edit_original_response.await_args.kwargs["view"]))

    async def test_every_ranked_role_clears_the_order(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.balancer.custom.self_update": rpc_ok(_mix_state())})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(
                4242, "mix.seat_set", "42-overwatch", {"role1": "all", "role2": "none", "role3": "none", "flex": "0"}
            )

        self.assertEqual(outcome.status, "ok")
        self.assertEqual(rpc.calls[-1][1]["payload"], {"roles": None, "is_flex": False})

    async def test_a_value_the_bot_never_minted_is_refused_before_any_call(self) -> None:
        rpc = _Rpc({})
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "mix.seat_set", "42-overwatch", {"role1": "healer", "flex": "1"})

        self.assertEqual((outcome.status, outcome.code), ("failed", "bad_values"))
        self.assertEqual(rpc.calls, [])
        self.assertIn("разобрать выбор ролей", _reply_text(dispatcher.reply(outcome, "mix.seat_set", "ru")))

    async def test_lol_asks_three_positions_and_flex_and_saves_that_order(self) -> None:
        """R3-1: the top three of LoL's five positions, in order, plus Full flex; the full order is the site's."""
        target = setup_target(42, "lol", ["mid", "top", "support", "bot"], False)
        self.assertEqual("42-lol-204-0", target)
        self.assertEqual((42, "lol", ["mid", "top", "support"], False), parse_setup_target(target))

        form = seat_modal("en", 42, "lol", ["mid", "top", "support"], False).to_dict()
        fields = {label["component"]["custom_id"]: label["component"] for label in form["components"]}
        self.assertEqual("owt:mix.seat_set:42-lol", form["custom_id"])
        self.assertEqual(["role1", "role2", "role3", "flex"], list(fields))
        self.assertEqual(
            ["top", "jungle", "mid", "bot", "support", "all"],
            [option["value"] for option in fields["role1"]["options"]],
        )

        service = _SeatService(_lol_state())
        dispatcher = _dispatcher()
        with patch.object(dispatcher_module, "request_rpc", service):
            outcome = await dispatcher.perform(
                4242, "mix.seat_set", "42-lol", {"role1": "jungle", "role2": "mid", "role3": "none", "flex": "1"}
            )

        self.assertEqual("ok", outcome.status)
        self.assertEqual(["jungle", "mid"], [role["role"] for role in service.seat["roles"]])
        self.assertIs(True, service.seat["is_flex"])
        panel = dispatcher.reply(outcome, "mix.seat_set", "ru")
        text = _reply_text(panel)
        self.assertIn("① Лес — 2450", text)
        self.assertIn("② Мид — без ранга", text)
        self.assertIn("   Топ — не играете", text)
        self.assertIn("Флекс: вкл", text)
        # The panel's own button reopens the form on exactly what was saved.
        _container, buttons = panel.to_components()
        self.assertEqual("owt:mix.setup:42-lol-12-1", buttons["components"][0]["custom_id"])

    def test_the_lol_form_says_the_full_order_is_set_on_the_site(self) -> None:
        """Q5: three slots for five positions, so the first one says where the whole order lives (≤ 100 chars)."""
        for locale, site in (("ru", "сайте"), ("en", "site")):
            with self.subTest(locale):
                lol = seat_modal(locale, 42, "lol", ["mid"], False).to_dict()["components"][0]["description"]
                overwatch = seat_modal(locale, 42, "overwatch", ["tank"], False).to_dict()["components"][0]
                self.assertIn("5", lol)
                self.assertIn(site, lol)
                self.assertNotIn(site, overwatch["description"])
                self.assertLessEqual(len(lol), 100)


class MixSelfSignupTests(IsolatedAsyncioTestCase):
    """The seat panel: which controls the policy allows, and what the card says."""

    async def test_the_panel_offers_the_form_only_while_roles_are_editable(self) -> None:
        dispatcher = _dispatcher()

        editable = dispatcher.reply(Outcome("ok", _mix_state()), "mix.roles", "ru")

        _container, buttons = editable.to_components()
        self.assertEqual(
            [button["custom_id"] for button in buttons["components"]],
            ["owt:mix.setup:42-overwatch-02-0", "owt:mix.leave:42"],
        )

        locked = dispatcher.reply(
            Outcome(
                "ok",
                _mix_state(
                    self_role_edit=False,
                    policy={
                        "can_join": False,
                        "can_leave": True,
                        "can_edit_roles": False,
                        "join_blocker": "already_joined",
                        "edit_blocker": "role_edit_off",
                    },
                ),
            ),
            "mix.roles",
            "ru",
        )

        _container, only_row = locked.to_components()
        self.assertEqual([button["custom_id"] for button in only_row["components"]], ["owt:mix.leave:42"])
        self.assertIn("не разрешил игрокам менять роли", _reply_text(locked))

    def test_the_panel_names_every_role_once_with_its_division(self) -> None:
        """Read against ``copy`` rather than the view: a shortcode is swapped
        for the uploaded emoji on the way out, and there is none in a test."""
        head, details = copy.mix_text("ru", _mix_state())

        self.assertIn("Пятничный микс", head)
        self.assertIn(":owt_ok: Вы в пуле", head)
        self.assertIn("① :owt_ow_tank: Танк — :owt_div_ow_diamond_4: Diamond 4 · 3100", details)
        self.assertIn("② :owt_ow_support: Саппорт — без ранга", details)
        # The role they did *not* pick is still on the card, so the panel
        # answers "and the others?" without a second click.
        self.assertIn("   :owt_ow_damage: Дамаг — не играете", details)
        self.assertIn(":owt_flex: Флекс: выкл", details)
        self.assertIn("-# :owt_warn: Нет ранга: Саппорт", details)

        every_ranked = _mix_state()
        every_ranked["seat"]["roles"] = None
        _head, all_details = copy.mix_text("ru", every_ranked)
        self.assertIn("все роли с рангом", all_details)
        self.assertIn(":owt_ow_tank: Танк — :owt_div_ow_diamond_4: Diamond 4 · 3100", all_details)
        self.assertNotIn("①", all_details)

        no_seat_head, _details = copy.mix_text("ru", _mix_state(seat=None))
        self.assertIn("Вы не записаны на этот микс.", no_seat_head)

    async def test_the_card_names_the_lobby_only_when_the_mix_runs_several(self) -> None:
        """With more than one lobby "you are signed up" is not enough: a player
        has to know which of the games is theirs, or whether they have a seat yet."""
        dispatcher = _dispatcher()

        one_lobby = _reply_text(dispatcher.reply(Outcome("ok", _mix_state()), "mix.roles", "ru"))
        self.assertNotIn("Лобби", one_lobby)

        seated = _mix_state(lobby_count=2)
        seated["seat"]["current_lobby"] = 1
        self.assertIn("Лобби B", _reply_text(dispatcher.reply(Outcome("ok", seated), "mix.roles", "ru")))

        third = _mix_state(lobby_count=4)
        third["seat"]["current_lobby"] = 2
        self.assertIn("Лобби C", _reply_text(dispatcher.reply(Outcome("ok", third), "mix.roles", "ru")))

        waiting = _mix_state(lobby_count=2)
        waiting["seat"]["current_lobby"] = None
        self.assertIn("Ждёте места", _reply_text(dispatcher.reply(Outcome("ok", waiting), "mix.roles", "ru")))

        english = _mix_state(lobby_count=2)
        english["seat"]["current_lobby"] = 0
        self.assertIn("Lobby A", _reply_text(dispatcher.reply(Outcome("ok", english), "mix.roles", "en")))

    async def test_a_missing_battlenet_link_is_named_and_points_at_the_profile(self) -> None:
        rpc = _Rpc(
            {
                IDENTITY_SUBJECT: rpc_ok(IDENTITY),
                "rpc.balancer.custom.self_join": rpc_error("forbidden", "battlenet_not_linked"),
            }
        )
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "mix.join", "42")

        self.assertEqual((outcome.status, outcome.message), ("failed", "battlenet_not_linked"))
        view = dispatcher.reply(outcome, "mix.join", "ru")
        _container, row = view.to_components()
        self.assertIn("Battle.net", _reply_text(view))
        self.assertEqual([button["url"] for button in row["components"]], [f"{SITE}/?settings=profile"])

    async def test_a_missing_player_names_no_provider_and_points_at_the_profile(self) -> None:
        """``player_not_linked`` reaches every game's mix -- a LoL player with Discord
        and Riot linked but no player profile gets it too -- so the copy must not
        send anyone to link a provider they may already have."""
        rpc = _Rpc(
            {
                IDENTITY_SUBJECT: rpc_ok(IDENTITY),
                "rpc.balancer.custom.self_join": rpc_error("forbidden", "player_not_linked"),
            }
        )
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "mix.join", "42")

        self.assertEqual((outcome.status, outcome.message), ("failed", "player_not_linked"))
        for locale in ("ru", "en"):
            view = dispatcher.reply(outcome, "mix.join", locale)
            _container, row = view.to_components()
            for provider in ("Battle.net", "Riot"):
                self.assertNotIn(provider, _reply_text(view))
            self.assertEqual([button["url"] for button in row["components"]], [f"{SITE}/?settings=profile"])

    async def test_a_closed_signup_is_worded_without_a_profile_link(self) -> None:
        rpc = _Rpc(
            {
                IDENTITY_SUBJECT: rpc_ok(IDENTITY),
                "rpc.balancer.custom.self_join": rpc_error("conflict", "signup_closed"),
            }
        )
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "mix.join", "42")

        view = dispatcher.reply(outcome, "mix.join", "ru")
        self.assertEqual(len(view.to_components()), 1)
        self.assertIn("Запись на этот микс закрыта", _reply_text(view))

    async def test_a_one_role_game_offers_no_role_form_and_shows_only_the_rank(self) -> None:
        """R3-1: Deadlock has one role -- no form, no role lines, no flex; its rank wears its own ladder's emblem."""
        state = _mix_state(discipline="deadlock")
        state["seat"] = {
            **state["seat"],
            "roles": None,
            "ranks": {"agent": 4100},
            "divisions": {"agent": {"name": "Emissary 5", "slug": "emissary-5"}},
        }
        state["unranked_roles"] = []

        _container, buttons = _dispatcher().reply(Outcome("ok", state), "mix.roles", "ru").to_components()
        _head, details = copy.mix_text("ru", state)

        self.assertEqual(["owt:mix.leave:42"], [button["custom_id"] for button in buttons["components"]])
        self.assertEqual("Ранг: :owt_div_deadlock_emissary: Emissary 5 · 4100", details)

        state["seat"]["ranks"], state["unranked_roles"] = {"agent": None}, ["agent"]
        _head, unranked = copy.mix_text("ru", state)
        self.assertEqual("Ранг: без ранга\n-# :owt_warn: Нет ранга — хост проставит", unranked)

    def test_a_seat_wears_its_own_games_emblem_never_an_overwatch_badge(self) -> None:
        """A LoL seat names its position, and its rank by LoL's own emblem."""
        state = _mix_state(discipline="lol")
        state["seat"] = {
            **state["seat"],
            "roles": [{"dimension": "position", "role": "mid"}],
            "ranks": {"mid": 3100},
            "divisions": {"mid": {"name": "Grandmaster", "slug": "grandmaster"}},
        }
        state["unranked_roles"] = []

        _head, details = copy.mix_text("ru", state)

        self.assertIn("① Мид — :owt_div_lol_grandmaster: Grandmaster · 3100", details)
        self.assertIn("   Топ — не играете", details)

    def test_the_panel_says_when_the_player_is_away(self) -> None:
        away = _mix_state()
        away["seat"]["away"] = True

        _head, details = copy.mix_text("en", away)
        _head, present = copy.mix_text("en", _mix_state())

        self.assertIn(":owt_clock: You're away: no balance seats you until you're back", details)
        self.assertNotIn("You're away", present)

    async def test_away_and_back_from_the_shared_card_flip_the_seat_and_the_panel_says_so(self) -> None:
        """R3-2: the switch is the button, not the target -- one shared card serves every reader."""
        service = _SeatService(_mix_state())
        service.seat["away"] = False
        dispatcher = _dispatcher()
        away_click, back_click = _interaction(guild_id=555), _interaction(guild_id=555)

        with patch.object(dispatcher_module, "request_rpc", service):
            await dispatcher.handle(away_click, "mix.away", "42")
            stepped_away = service.seat["away"]
            await dispatcher.handle(back_click, "mix.back", "42")

        self.assertIs(True, stepped_away)
        self.assertIs(False, service.seat["away"])
        # Each click answers the clicker alone, with their own panel as it now is.
        away_reply, back_reply = (click.followup.send.await_args.kwargs for click in (away_click, back_click))
        self.assertTrue(away_reply["ephemeral"] and back_reply["ephemeral"])
        self.assertIn("Вы отошли", _reply_text(away_reply["view"]))
        self.assertNotIn("Вы отошли", _reply_text(back_reply["view"]))
        self.assertEqual(("mix.away", "42"), parse_custom_id("owt:mix.away:42"))
        self.assertIsNone(parse_custom_id("owt:mix.back:all"))


class RegistrationCardTests(IsolatedAsyncioTestCase):
    """«Моя заявка»: the registration's codes said in the words of its tournament's game."""

    def _registration(self, *codes: str, **team: Any) -> dict[str, Any]:
        roles = [
            {"role": {"dimension": "d", "role": code}, "is_primary": index == 0} for index, code in enumerate(codes)
        ]
        return {"tournament_id": 3, "status": "approved", "roles": roles, "team": {"name": "T", **team}}

    def test_roles_and_the_roster_slot_are_the_games_words_and_absent_where_there_is_one_role(self) -> None:
        lol = copy.registration_text(
            "ru", self._registration("mid", "jungle", slot_code="mid"), DisciplineLook.of("lol")
        ).splitlines()
        deadlock = copy.registration_text(
            "ru", self._registration("agent", slot_code="agent", is_substitute=True), DisciplineLook.of("deadlock")
        ).splitlines()

        self.assertIn("**Роли:** Мид (основная), Лес", lol)
        self.assertIn("**Команда:** T (Мид)", lol)
        self.assertFalse([line for line in deadlock if line.startswith("**Роли")])
        self.assertIn("**Команда:** T (замена)", deadlock)

    def test_specialisations_of_one_role_read_as_that_role_once(self) -> None:
        """A specialisation is the workspace's own code; the game has a word only for the role above it."""
        registration = self._registration()
        registration["roles"] = [
            {"role": {"dimension": "player_role", "role": leaf, "parent": "damage"}, "is_primary": main}
            for leaf, main in (("hitscan", False), ("flex_dps", True))
        ]

        text = copy.registration_text("ru", registration, DisciplineLook.of("overwatch"))

        self.assertIn("**Роли:** Дамаг (основная)", text.splitlines())

    async def test_the_card_asks_the_tournament_which_game_it_is(self) -> None:
        rpc = _Rpc(
            {
                IDENTITY_SUBJECT: rpc_ok(IDENTITY),
                "rpc.tournament.reg_pub_get_me": rpc_ok(self._registration("vanguard")),
            }
        )
        tournaments = MagicMock(get_owner=AsyncMock(return_value=(7, "marvel_rivals")))
        dispatcher = _dispatcher(tournaments=tournaments)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "registration.view", "3-7")

        self.assertEqual(tournaments.get_owner.await_args.args[1], 3)
        self.assertIn("Авангард (основная)", _reply_text(dispatcher.reply(outcome, "registration.view", "ru")))


class MixSeatCommandTests(IsolatedAsyncioTestCase):
    """``/mix seat``: the same seat panel, found from the guild instead of from a button."""

    async def test_the_command_reads_the_workspace_off_the_guild_and_shows_the_seat(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_CURRENT_SUBJECT: rpc_ok(_mix_state())})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        command = _interaction(guild_id=555)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher(workspaces=workspaces).show_mix_seat(command)

        command.response.defer.assert_awaited_once_with(ephemeral=True, thinking=True)
        self.assertEqual(workspaces.list_ids_by_discord_guild.await_args.args[1], "555")
        subject, body = rpc.calls[-1]
        self.assertEqual(subject, MIX_CURRENT_SUBJECT)
        self.assertEqual(body, {"identity": IDENTITY, "workspace_id": 7})
        sent = command.followup.send.await_args.kwargs
        self.assertTrue(sent["ephemeral"])
        self.assertIn("Пятничный микс", _reply_text(sent["view"]))

    async def test_a_named_mix_is_asked_for_inside_the_guilds_workspace(self) -> None:
        """The workspace rides along, so a mix of another guild is "not found", never a seat."""
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_SEAT_SUBJECT: rpc_ok(_mix_state())})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        command = _interaction(guild_id=555)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher(workspaces=workspaces).show_mix_seat(command, 42)

        self.assertEqual(
            rpc.calls[-1], (MIX_SEAT_SUBJECT, {"identity": IDENTITY, "workspace_id": 7, "custom_game_id": 42})
        )
        self.assertIn("Пятничный микс", _reply_text(command.followup.send.await_args.kwargs["view"]))

    async def test_no_open_mix_is_said_plainly_instead_of_as_a_failure(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_CURRENT_SUBJECT: rpc_error("not_found", "no mix")})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        command = _interaction(guild_id=555)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher(workspaces=workspaces).show_mix_seat(command)

        self.assertIn("Сейчас нет открытого микса", _reply_text(command.followup.send.await_args.kwargs["view"]))

    async def test_a_guild_wired_to_no_workspace_asks_the_platform_nothing(self) -> None:
        rpc = _Rpc({})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[]))
        command = _interaction(guild_id=555)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await _dispatcher(workspaces=workspaces).show_mix_seat(command)

        self.assertEqual(rpc.calls, [])
        self.assertIn("Сейчас нет открытого микса", _reply_text(command.followup.send.await_args.kwargs["view"]))


def _report(**overrides: Any) -> dict[str, Any]:
    """What a voice move answers with: the count, then a row per person."""
    report: dict[str, Any] = {
        "moved": 1,
        "results": [
            {"workspace_member_id": 1, "name": "Ana", "status": "moved", "channel_id": "900"},
            {"workspace_member_id": 2, "name": "Bob", "status": "not_in_voice", "channel_id": None},
        ],
    }
    report.update(overrides)
    return report


class VoiceControlsTests(IsolatedAsyncioTestCase):
    """The lineup card's voice buttons and ``/mix move|return``: ask first, then one call, one report."""

    def test_a_voice_button_names_one_mix_and_one_lobby_or_all_of_them(self) -> None:
        self.assertEqual(parse_custom_id("owt:voice.move:42-0"), ("voice.move", "42-0"))
        self.assertEqual(parse_custom_id("owt:voice.return_confirm:42-all"), ("voice.return_confirm", "42-all"))
        for refused in ("owt:voice.move:42-6", "owt:voice.move:42", "owt:voice.move_confirm:all-0"):
            self.assertIsNone(parse_custom_id(refused), refused)

    async def test_moving_every_lobby_is_one_call_with_room_for_discords_rate_limit(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.balancer.custom.voice_move": rpc_ok(_report())})

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await _dispatcher().perform(4242, "voice.move_confirm", "42-all")

        self.assertEqual(outcome.status, "ok")
        self.assertEqual(
            rpc.calls[-1],
            (
                "rpc.balancer.custom.voice_move",
                {"identity": IDENTITY, "custom_game_id": 42, "payload": {"lobby_index": None}},
            ),
        )
        self.assertEqual(rpc.timeouts[-1], 40.0)

    async def test_the_card_button_only_asks_and_names_the_guilds_own_mix(self) -> None:
        rpc = _Rpc({})
        click = _interaction(guild_id=555)
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        dispatcher = _dispatcher(workspaces=workspaces, games=_games(workspace_id=7))

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await dispatcher.handle(click, "voice.move", "42-0")

        self.assertEqual(rpc.calls, [])
        sent = click.followup.send.await_args.kwargs
        self.assertTrue(sent["ephemeral"])
        self.assertIn("Микс «Пятничный микс» · Лобби A", _reply_text(sent["view"]))
        _container, row = sent["view"].to_components()
        self.assertEqual([b.get("custom_id") for b in row["components"]], ["owt:voice.move_confirm:42-0"])

    async def test_the_prompt_never_names_another_workspaces_mix(self) -> None:
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        dispatcher = _dispatcher(workspaces=workspaces, games=_games(workspace_id=8))
        command = _interaction(guild_id=555)

        await dispatcher.run_voice(command, "voice.move", 42, "all")

        text = _reply_text(command.followup.send.await_args.kwargs["view"])
        self.assertNotIn("Микс", text)
        self.assertIn("Все лобби", text)

    async def test_the_slash_command_asks_and_the_confirm_moves_in_place(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.balancer.custom.voice_return": rpc_ok(_report())})
        command = _interaction(guild_id=555)
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            await dispatcher.run_voice(command, "voice.return", 42, "1")

        command.response.defer.assert_awaited_once_with(ephemeral=True, thinking=True)
        self.assertEqual(rpc.calls, [])
        self.assertTrue(command.followup.send.await_args.kwargs["ephemeral"])
        _container, row = command.followup.send.await_args.kwargs["view"].to_components()
        self.assertEqual([b.get("custom_id") for b in row["components"]], ["owt:voice.return_confirm:42-1"])

        prompt = _interaction(guild_id=555, ephemeral=True)
        with patch.object(dispatcher_module, "request_rpc", rpc):
            await dispatcher.handle(prompt, "voice.return_confirm", "42-1")

        subject, body = rpc.calls[-1]
        self.assertEqual(subject, "rpc.balancer.custom.voice_return")
        self.assertEqual(body, {"identity": IDENTITY, "custom_game_id": 42, "payload": {"lobby_index": 1}})
        # The prompt becomes the report rather than gaining a second reply beneath it.
        prompt.followup.send.assert_not_awaited()
        self.assertIn("Перенесено: 1", _reply_text(prompt.edit_original_response.await_args.kwargs["view"]))

    def test_the_report_counts_who_moved_and_names_everyone_who_did_not(self) -> None:
        text = _reply_text(_dispatcher().reply(Outcome("ok", data=_report()), "voice.move_confirm", "ru"))

        self.assertIn("Перенесено: 1", text)
        self.assertIn("**Не в войсе:** Bob", text)

    async def test_a_mix_without_a_general_voice_is_told_what_to_fix(self) -> None:
        # The balancer raises ``HTTPException(409, detail="general_voice_not_configured")``:
        # a bare string detail, which the envelope carries as the human message
        # while ``code`` is only the status. The sentence must survive that.
        refusal = rpc_error("conflict", "general_voice_not_configured")
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), "rpc.balancer.custom.voice_return": refusal})
        dispatcher = _dispatcher()

        with patch.object(dispatcher_module, "request_rpc", rpc):
            outcome = await dispatcher.perform(4242, "voice.return_confirm", "42-all")

        self.assertEqual((outcome.status, outcome.code), ("failed", "conflict"))
        reply = dispatcher.reply(outcome, "voice.return_confirm", "ru")
        self.assertIn("У микса не выбран общий войс.", _reply_text(reply))

    async def test_autocomplete_offers_the_open_mixes_matching_what_was_typed(self) -> None:
        hosted = [
            {"id": 12, "name": "Пятничный микс", "lobby_count": 2, "discipline": "overwatch"},
            {"id": 11, "name": "Training", "lobby_count": 1, "discipline": "overwatch"},
        ]
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_HOSTED_SUBJECT: rpc_ok(hosted)})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))

        with patch.object(dispatcher_module, "request_rpc", rpc):
            choices = await _dispatcher(workspaces=workspaces).mix_choices(
                _interaction(guild_id=555), "TRAIN", MIX_HOSTED_SUBJECT
            )

        self.assertEqual([(choice.name, choice.value) for choice in choices], [("Training", 11)])
        self.assertEqual(rpc.calls[-1][1], {"identity": IDENTITY, "workspace_id": 7})

    async def test_autocomplete_says_the_game_when_there_are_several_to_tell_apart(self) -> None:
        mixes = [
            {"id": 12, "name": "Friday mix", "lobby_count": 1, "discipline": "lol"},
            {"id": 11, "name": "Friday mix", "lobby_count": 1, "discipline": "deadlock"},
        ]
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_OPEN_SUBJECT: rpc_ok(mixes)})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))
        dispatcher = _dispatcher(workspaces=workspaces)

        with patch.object(dispatcher_module, "request_rpc", rpc):
            both = await dispatcher.mix_choices(_interaction(guild_id=555), "friday", MIX_OPEN_SUBJECT)
            typed = await dispatcher.mix_choices(_interaction(guild_id=555), "lol", MIX_OPEN_SUBJECT)

        self.assertEqual(
            [(choice.name, choice.value) for choice in both], [("LoL · Friday mix", 12), ("Deadlock · Friday mix", 11)]
        )
        self.assertEqual([choice.value for choice in typed], [12])

    async def test_autocomplete_offers_nothing_when_the_platform_refuses(self) -> None:
        rpc = _Rpc({IDENTITY_SUBJECT: rpc_ok(IDENTITY), MIX_HOSTED_SUBJECT: rpc_error("internal", "boom")})
        workspaces = MagicMock(list_ids_by_discord_guild=AsyncMock(return_value=[7]))

        with patch.object(dispatcher_module, "request_rpc", rpc):
            choices = await _dispatcher(workspaces=workspaces).mix_choices(
                _interaction(guild_id=555), "", MIX_HOSTED_SUBJECT
            )

        self.assertEqual(choices, [])


class SlashCopyTests(IsolatedAsyncioTestCase):
    async def test_the_mix_group_is_russian_by_default_and_translated_for_every_other_client(self) -> None:
        """What ``sync_commands`` publishes: ``copy``'s Russian as the base, English localisations beside it."""
        tree = MagicMock(
            allowed_contexts=discord.app_commands.AppCommandContext(),
            allowed_installs=discord.app_commands.AppInstallationType(),
        )
        payload = await InteractionsCog.mix.get_translated_payload(tree, SlashTranslator())
        commands = {option["name"]: option for option in payload["options"]}
        move = commands["move"]
        lobby_a = move["options"][1]["choices"][1]

        self.assertEqual(payload["description"], copy.text("ru", "slash_mix"))
        self.assertNotIn("ru", payload["description_localizations"])
        self.assertEqual(move["description_localizations"]["en-US"], copy.text("en", "slash_move"))
        self.assertEqual(move["description_localizations"]["de"], copy.text("en", "slash_move"))
        self.assertEqual((lobby_a["name"], lobby_a["name_localizations"]["en-GB"]), ("Лобби A", "Lobby A"))
        # ``/mix seat`` alone still answers: naming a mix is a choice from a list, not a demand.
        [mix_option] = commands["seat"]["options"]
        self.assertEqual((mix_option["name"], mix_option["autocomplete"]), ("mix", True))
        self.assertFalse(mix_option.get("required"))
