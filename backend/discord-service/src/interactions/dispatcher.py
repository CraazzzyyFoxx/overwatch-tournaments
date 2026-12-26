"""Run one card action for the person who pressed the button.

Two RPCs, in order: ``rpc.identity.discord_identity`` turns the clicking
Discord user into the linked account's identity payload (the same shape the
gateway injects for a signed-in request), then the action's own subject runs
with it. No link, no call: an unlinked clicker is told how to link and nothing
else happens.

``perform`` knows nothing about Discord responses, so a slash command can call
it as is; ``handle`` is the button's glue: acknowledge, perform, answer the
clicker privately, and in a DM take the spent buttons off the card.
``show_mix_seat`` is ``/mix seat``: the same two RPCs, with the workspace read
from the guild the command was typed in rather than from a button's target;
``run_voice`` is ``/mix move|return``, which is the lineup card's voice button
with the mix named by the command instead of by the button. Both only ask: the
confirm button on that private prompt is what moves people.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from datetime import date
from typing import Any, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

import discord
from cachetools import TTLCache
from discord import app_commands
from loguru import logger
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared.messaging.rpc import request_rpc
from shared.repository import CustomGameRepository, TournamentRepository, WorkspaceRepository
from shared.schemas.rank_collection import PlayDaysResponse, PlayRefreshResponse
from src.core.broker import optional_broker
from src.discipline_look import DisciplineLook
from src.interactions import copy
from src.interactions.actions import (
    ACTIONS,
    form_roles,
    parse_setup_target,
    parse_voice_target,
    setup_target,
    voice_target,
)
from src.interactions.cards import card_view, seat_modal, settle
from src.render import draw_picture
from src.render.card import DiscordActionButton, DiscordButton, DiscordCard, DiscordLinkButton
from src.render.session import day_label, day_picture
from src.ui import AMBER, BLUE, GREEN, RED, emoji

__all__ = (
    "IDENTITY_SUBJECT",
    "MIX_CURRENT_SUBJECT",
    "MIX_HOSTED_SUBJECT",
    "MIX_OPEN_SUBJECT",
    "MIX_SEAT_SUBJECT",
    "ActionDispatcher",
    "Outcome",
)

IDENTITY_SUBJECT = "rpc.identity.discord_identity"
#: ``/mix seat``: the caller's seat in the open mix they mean, or in the one they named.
MIX_CURRENT_SUBJECT = "rpc.balancer.custom.self_current"
MIX_SEAT_SUBJECT = "rpc.balancer.custom.self_get"
#: The autocompletes: every open mix of the workspace (``seat``), or the ones the caller may run (``move|return``).
MIX_OPEN_SUBJECT = "rpc.balancer.custom.open_active"
MIX_HOSTED_SUBJECT = "rpc.balancer.custom.hosted_active"
_PLAY_DAYS = "rpc.stats.rank.play_days"
_PLAY_REFRESH = "rpc.stats.rank.play_refresh"

#: Envelope codes that say "the platform is having a bad moment", not "no".
_TRANSIENT = frozenset({"unavailable", "internal", "rate_limited"})

#: How long a *successful* identity answer is reused for the same Discord user.
#: A mix panel is a chain of clicks -- open, edit roles, submit, leave -- that
#: all need the same answer. An unlink or a deactivation bites within this
#: window; nothing destructive happens in it that the platform call itself
#: would not refuse on its own authorisation.
#: ponytail: per-process memory, like every other window in this service.
IDENTITY_CACHE_TTL = 30.0
IDENTITY_CACHE_SIZE = 2048

Status = Literal["ok", "not_linked", "inactive", "unavailable", "failed"]


@dataclass(frozen=True, slots=True)
class Outcome:
    status: Status
    data: Any = None
    code: str | None = None
    message: str = ""
    #: The game of the tournament ``data`` belongs to, where the answer does not say it itself.
    discipline: str = ""


def _refusal_code(error: Mapping[str, Any] | None) -> str | None:
    """The most specific machine code: a field's (``invite_expired``) over the envelope's (``conflict``)."""
    if not error:
        return None
    details = error.get("details")
    fields = details.get("fields") if isinstance(details, Mapping) else None
    if isinstance(fields, list) and fields and isinstance(fields[0], Mapping) and fields[0].get("code"):
        return str(fields[0]["code"])
    return str(error["code"]) if error.get("code") else None


#: Every action of the pickup-mix self-signup; their replies are the seat, not a sentence.
_MIX_PREFIX = "mix."
#: The action ``/mix`` answers as: no button was pressed, but the reply is the same seat panel.
_MIX_CURRENT_ACTION = "mix.roles"
#: The one action the bot answers with a form instead of a card, which Discord
#: allows only as the *first* response to the click -- never after a defer.
_SEAT_SETUP = "mix.setup"
#: The host's voice controls; their reply is a per-person report, not a sentence.
_VOICE_ACTIONS = frozenset({"voice.move_confirm", "voice.return_confirm"})
#: The card buttons and ``/mix move|return`` ask first; the answer carries the button that runs.
_VOICE_PROMPTS = {"voice.move": "voice.move_confirm", "voice.return": "voice.return_confirm"}
#: Autocomplete must answer inside Discord's 3 s; an identity already cached leaves room for this.
_AUTOCOMPLETE_TIMEOUT = 2.0


def _refusal_codes(outcome: Outcome) -> tuple[str, str]:
    """Where an envelope may carry the refusal's machine code, most specific first.

    The services raise ``HTTPException(detail="<code>")`` with a bare string, and
    ``shared.rpc.common.http_error`` puts a string detail in the envelope's
    human ``message`` -- so the code arrives there while ``code`` is only the
    status it was raised with (``conflict``). Both are read, so moving the code
    into ``details["fields"]`` later would still land here.
    """
    return (outcome.code or "").strip(), outcome.message.strip()


def _say(name: str, sentence: str) -> str:
    """A one-sentence reply, prefixed by the emoji that says how it went."""
    return f"{emoji(name)} {sentence}"


class ActionDispatcher:
    def __init__(
        self,
        *,
        site_url: str,
        broker: Callable[[], Any] = optional_broker,
        session_maker: async_sessionmaker[AsyncSession] | None = None,
        workspaces: WorkspaceRepository = WorkspaceRepository(),
        games: CustomGameRepository = CustomGameRepository(),
        tournaments: TournamentRepository = TournamentRepository(),
        timeout: float = 5.0,
    ) -> None:
        self._site = site_url.rstrip("/")
        self._broker = broker
        self._session_maker = session_maker
        self._workspaces = workspaces
        self._games = games
        self._tournaments = tournaments
        self._timeout = timeout
        # Keyed by Discord user id; holds the identity payload alone, never a
        # refusal (see IDENTITY_CACHE_TTL). One per dispatcher, i.e. one per bot.
        self._identities: TTLCache[int, Any] = TTLCache(maxsize=IDENTITY_CACHE_SIZE, ttl=IDENTITY_CACHE_TTL)

    async def perform(
        self, discord_user_id: int, action_name: str, target: str, fields: Mapping[str, str] | None = None
    ) -> Outcome:
        """Act as the account linked to ``discord_user_id``. ``target`` is already validated."""
        action = ACTIONS[action_name]
        if action.subject is None:
            # Answered by the bot alone: it only shows the next form or button,
            # and that is where the account is checked.
            return Outcome("ok")
        try:
            request = action.request(target, fields or {})
        except ValueError:
            # A form value the bot never minted: refused here, so a mangled
            # submit costs neither an identity lookup nor a platform call.
            return Outcome("failed", code="bad_values")
        outcome = await self._call(discord_user_id, action.subject, request, timeout=action.timeout)
        if action_name == "notifications.mute_workspace" and outcome.code == "workspace_not_found":
            # The community was deleted since the card was sent: it writes to nobody, which is what was asked for.
            return Outcome("ok")
        if action_name == "registration.view" and isinstance(outcome.data, Mapping):
            # The registration names its roles by code; whose codes they are is the tournament's to say.
            return replace(outcome, discipline=await self._tournament_discipline(outcome.data.get("tournament_id")))
        return outcome

    async def _tournament_discipline(self, tournament_id: Any) -> str:
        """The tournament's game; ``""`` when it cannot be read -- the card then leaves the roles out."""
        if not isinstance(tournament_id, int) or self._session_maker is None:
            return ""
        try:
            async with self._session_maker() as session:
                owner = await self._tournaments.get_owner(session, tournament_id)
        except Exception:
            logger.exception(f"Discord registration card could not read the game of tournament {tournament_id}")
            return ""
        return owner[1] if owner is not None else ""

    async def _call(
        self, discord_user_id: int, subject: str, request: Mapping[str, Any], *, timeout: float | None = None
    ) -> Outcome:
        """The two RPCs every entry point shares: who is this, then do the thing.

        ``timeout`` is the ACTION's own (the identity lookup is always quick);
        moving a lobby through Discord is the one call that needs more than the
        dispatcher's default.
        """
        broker = self._broker()
        if broker is None:
            return Outcome("unavailable")

        identity = self._identities.get(discord_user_id)
        if identity is None:
            try:
                who = await request_rpc(
                    broker, {"discord_user_id": str(discord_user_id)}, IDENTITY_SUBJECT, timeout=self._timeout
                )
            except Exception as exc:  # transport failure or timeout: nothing was done
                logger.warning(f"Discord identity lookup failed: {exc!r}")
                return Outcome("unavailable")
            if who is None:
                return Outcome("unavailable")
            if not who.ok:
                # Only a "yes" is remembered: a not-yet-linked account must be
                # able to link and click again, and a refusal is cheap to re-ask.
                if who.code == "not_found":
                    return Outcome("not_linked")
                if who.code == "forbidden":
                    return Outcome("inactive")
                return Outcome("unavailable", code=who.code, message=who.message)
            identity = who.data
            self._identities[discord_user_id] = identity

        try:
            reply = await request_rpc(
                broker, {"identity": identity, **request}, subject, timeout=timeout or self._timeout
            )
        except Exception as exc:
            # A timeout does not prove the call did nothing; the reply says only
            # that the platform did not answer, and the card keeps its buttons.
            logger.warning(f"Discord call {subject} did not answer: {exc!r}")
            return Outcome("unavailable")
        if reply is None:
            return Outcome("unavailable")
        if not reply.ok:
            status: Status = "unavailable" if reply.code in _TRANSIENT else "failed"
            return Outcome(status, code=_refusal_code(reply.error), message=reply.message)
        return Outcome("ok", data=reply.data)

    def reply(self, outcome: Outcome, action_name: str, locale: copy.Locale) -> discord.ui.LayoutView:
        """What the clicker alone sees."""
        if outcome.status == "ok":
            if action_name == "notifications.menu":
                mute_all = DiscordActionButton(
                    label=copy.text(locale, "mute_all"),
                    action="notifications.mute",
                    target="all",
                    style="danger",
                    emoji="bell_off",
                )
                return self._card(AMBER, copy.text(locale, "mute_prompt"), mute_all, self._settings_link(locale))
            if action_name in ("notifications.mute", "notifications.mute_workspace"):
                text = _say("ok", copy.success_text(locale, action_name))
                return self._card(GREEN, text, self._settings_link(locale))
            if action_name == "registration.view":
                if not isinstance(outcome.data, Mapping):
                    return self._card(AMBER, _say("info", copy.text(locale, "not_registered")))
                look = DisciplineLook.of(outcome.discipline)
                return self._card(BLUE, copy.registration_text(locale, outcome.data, look))
            if action_name in _VOICE_ACTIONS:
                return self._voice_card(outcome.data, locale)
            if action_name.startswith(_MIX_PREFIX):
                return self._mix_card(outcome.data, locale)
            return self._card(GREEN, _say("ok", copy.success_text(locale, action_name)))
        if outcome.status == "not_linked":
            # Two steps and the button that opens the first one: the heading
            # carries the state, so no status emoji is prefixed here.
            link = DiscordLinkButton(
                label=copy.text(locale, "link_discord"), url=f"{self._site}/?settings=profile", emoji="link"
            )
            return self._card(AMBER, copy.text(locale, "not_linked"), link)
        if outcome.status == "inactive":
            return self._card(RED, _say("error", copy.text(locale, "inactive")))
        if outcome.status == "unavailable":
            return self._card(AMBER, _say("offline", copy.text(locale, "unavailable")))
        for code in _refusal_codes(outcome):
            if action_name in _VOICE_ACTIONS and code in copy.VOICE_REFUSALS:
                # The mix or the workspace is missing a voice: a setting to fix, not a failure.
                return self._card(AMBER, _say("lock", copy.error_text(locale, code, "")))
            uses_profile = action_name == "session" and code == "player_not_linked"
            blocker = (
                copy.mix_blocker_text(locale, code) if uses_profile or action_name.startswith(_MIX_PREFIX) else None
            )
            if blocker is not None:
                fix = (
                    [
                        DiscordLinkButton(
                            label=copy.text(locale, "open_profile"), url=f"{self._site}/?settings=profile", emoji="link"
                        )
                    ]
                    if copy.profile_fixes(code)
                    else []
                )
                return self._card(AMBER, _say("lock", blocker), *fix)
        # Both self-service tournament reads answer a plain 404 when the caller
        # has no registration there; that is the one "no" worth rewording.
        if outcome.code == "not_found" and action_name in ("check_in", "registration.view"):
            return self._card(AMBER, _say("info", copy.text(locale, "not_registered")))
        return self._card(RED, _say("error", copy.error_text(locale, outcome.code, outcome.message)))

    def _settings_link(self, locale: copy.Locale) -> DiscordLinkButton:
        return DiscordLinkButton(
            label=copy.text(locale, "notification_settings"),
            url=f"{self._site}/?settings=notifications",
            emoji="link",
        )

    @staticmethod
    def _card(color: int, text: str, *buttons: DiscordButton) -> discord.ui.LayoutView:
        return card_view(DiscordCard(accent_color=color, text=text, rows=[list(buttons)] if buttons else []))

    def _mix_card(self, state: Any, locale: copy.Locale) -> discord.ui.LayoutView:
        """The clicker's seat in a mix, with exactly the controls the policy allows.

        Every ``mix.*`` call answers with the same self-state, so one renderer
        serves the card button, the seat form and ``/mix`` alike -- and the
        reply a click produces is the reply the next click is made from.
        """
        if not isinstance(state, Mapping):
            return self._card(AMBER, _say("offline", copy.text(locale, "unavailable")))
        raw_policy = state.get("policy")
        policy: Mapping[str, Any] = raw_policy if isinstance(raw_policy, Mapping) else {}
        raw_seat = state.get("seat")
        seat: Mapping[str, Any] | None = raw_seat if isinstance(raw_seat, Mapping) else None
        target = str(state.get("custom_game_id"))

        buttons: list[DiscordButton] = []
        discipline = str(state.get("discipline") or "")
        # A one-role game has no role form at all (spec §12.1 R3-1).
        if policy.get("can_edit_roles") and form_roles(discipline):
            roles = seat.get("roles") if seat else None
            buttons.append(
                DiscordActionButton(
                    label=copy.text(locale, "mix_setup"),
                    action=_SEAT_SETUP,
                    # The form opens from the target alone, so the click that
                    # opens it needs no lookup -- Discord takes no other answer.
                    target=setup_target(
                        target,
                        discipline,
                        [role["role"] for role in roles] if isinstance(roles, list) else None,
                        bool(seat and seat.get("is_flex")),
                    ),
                    emoji="edit",
                )
            )
        if policy.get("can_join"):
            buttons.append(
                DiscordActionButton(
                    label=copy.text(locale, "mix_join"),
                    action="mix.join",
                    target=target,
                    style="success",
                    emoji="join",
                )
            )
        if policy.get("can_leave"):
            buttons.append(
                DiscordActionButton(
                    label=copy.text(locale, "mix_leave"),
                    action="mix.leave",
                    target=target,
                    style="danger",
                    emoji="leave",
                )
            )
        text, details = copy.mix_text(locale, state)
        card = DiscordCard(
            accent_color=GREEN if seat else BLUE,
            text=text,
            details=details,
            rows=[buttons] if buttons else [],
        )
        return card_view(card)

    def _voice_card(self, report: Any, locale: copy.Locale) -> discord.ui.LayoutView:
        """What a move or return did, person by person -- for the host alone."""
        if not isinstance(report, Mapping):
            return self._card(AMBER, _say("offline", copy.text(locale, "unavailable")))
        text, details = copy.voice_text(locale, report)
        results = report.get("results") if isinstance(report.get("results"), list) else []
        everyone = all(isinstance(row, Mapping) and row.get("status") == "moved" for row in results)
        return card_view(DiscordCard(accent_color=GREEN if everyone else AMBER, text=text, details=details))

    async def _voice_prompt(
        self, guild_id: int | None, action_name: str, target: str, locale: copy.Locale
    ) -> discord.ui.LayoutView:
        """What a voice control is about to do, with the one button that does it."""
        game_id, lobby_index = parse_voice_target(target)
        question, label = copy.voice_prompt_text(
            locale, action_name, await self._mix_name(guild_id, game_id), lobby_index
        )
        confirm = DiscordActionButton(label=label, action=_VOICE_PROMPTS[action_name], target=target, style="primary")
        return self._card(AMBER, question, confirm)

    async def _mix_name(self, guild_id: int | None, game_id: int) -> str | None:
        """The mix's name, only if a workspace wired to this guild owns it: a prompt never names another's mix."""
        if guild_id is None or self._session_maker is None:
            return None
        try:
            async with self._session_maker() as session:
                workspace_ids = await self._workspaces.list_ids_by_discord_guild(session, str(guild_id))
                game = await self._games.get(session, game_id)
        except Exception:
            # The name is a courtesy; the prompt still asks without it.
            logger.exception(f"Discord voice prompt could not read mix {game_id}")
            return None
        return game.name if game is not None and game.workspace_id in workspace_ids else None

    async def handle(
        self, interaction: discord.Interaction, action_name: str, target: str, fields: Mapping[str, str] | None = None
    ) -> None:
        locale = copy.locale_of(interaction.locale)
        if action_name == _SEAT_SETUP:
            # A modal is only ever the first answer to a click: no defer, no
            # lookup, nothing between the press and the form.
            game_id, discipline, roles, is_flex = parse_setup_target(target)
            await interaction.response.send_modal(seat_modal(locale, game_id, discipline, roles, is_flex))
            return
        # Acknowledge first: Discord fails a click left unanswered for three
        # seconds, and two RPCs can take longer. For a button this is a silent
        # "update the message later", so nothing flashes in the channel.
        await interaction.response.defer()
        if action_name in _VOICE_PROMPTS:
            view = await self._voice_prompt(interaction.guild_id, action_name, target, locale)
            await interaction.followup.send(view=view, ephemeral=True, allowed_mentions=discord.AllowedMentions.none())
            return
        try:
            outcome = await self.perform(interaction.user.id, action_name, target, fields)
        except Exception:
            logger.exception(f"Discord action {action_name} crashed")
            outcome = Outcome("unavailable")
        logger.bind(
            action=action_name,
            target=target,
            status=outcome.status,
            code=outcome.code,
            discord_user_id=interaction.user.id,
        ).info(f"Discord action {action_name}: {outcome.status}")

        view = self.reply(outcome, action_name, locale)
        if _is_ephemeral(interaction.message):
            # A button on a reply only the clicker sees (the seat panel, the
            # mute prompt): answer by replacing that reply rather than stacking
            # another under it. A modal submitted from one lands here too --
            # its deferral is an update of the very message the form opened from.
            await interaction.edit_original_response(view=view, allowed_mentions=discord.AllowedMentions.none())
            return
        await interaction.followup.send(view=view, ephemeral=True, allowed_mentions=discord.AllowedMentions.none())
        if outcome.status == "ok":
            await self._settle_dm(interaction, action_name, locale)

    async def _session_query(self, guild_id: int | None, day: str | None = None) -> dict[str, list[str]]:
        query = {"day": [day]} if day is not None else {}
        if guild_id is not None and self._session_maker is not None:
            async with self._session_maker() as session:
                ids = await self._workspaces.list_ids_by_discord_guild(session, str(guild_id))
                workspace = await self._workspaces.get(session, ids[0]) if ids else None
                if workspace and workspace.timezone:
                    query["tz"] = [workspace.timezone]
        return query

    async def session_choices(self, interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
        locale = copy.locale_of(interaction.locale)
        needle = current.strip().casefold()
        choices = []
        try:
            # One deadline for the DB, uncached identity, and all calendar reads together.
            async with asyncio.timeout(_AUTOCOMPLETE_TIMEOUT):
                query = await self._session_query(interaction.guild_id)
                while True:
                    outcome = await self._call(interaction.user.id, _PLAY_DAYS, {"query": query})
                    if outcome.status != "ok":
                        return []
                    for mark in reversed(outcome.data["days"]):
                        value = mark["day"]
                        score = (
                            f"{mark['won']}–{mark['lost']}"
                            if any(mark[k] for k in ("won", "lost", "tied"))
                            else copy.text(locale, "session_rank_only")
                        )
                        label = f"{day_label(date.fromisoformat(value), locale)} · {score}"
                        if mark["spread"]:
                            label += f" · {copy.text(locale, 'session_spread')}"
                        if needle in value or needle in label.casefold():
                            choices.append(app_commands.Choice(name=label, value=value))
                            if len(choices) == 25:
                                return choices
                    earlier = outcome.data.get("earlier")
                    if choices or not earlier or (query.get("day") and earlier >= query["day"][0]):
                        return choices
                    query = {**query, "day": [earlier]}
        except TimeoutError:
            return []
        except Exception:
            logger.exception("Discord /session autocomplete could not read the calendar")
            return []

    async def _refreshed_session(self, user_id: int, request: dict, first: PlayDaysResponse) -> PlayDaysResponse:
        """The day once every account being read again has been, or as far as that got in ten seconds. A failed refresh
        never costs the player their original read."""
        refresh = await self._call(user_id, _PLAY_REFRESH, request)
        enqueued = PlayRefreshResponse.model_validate(refresh.data).enqueued if refresh.status == "ok" else 0
        read_at = {account.social_account_id: account.fetched_at for account in first.accounts}
        latest = first
        for _ in range(5 if enqueued else 0):
            await asyncio.sleep(2)
            reply = await self._call(user_id, _PLAY_DAYS, request)
            if reply.status != "ok":
                break
            fresh = PlayDaysResponse.model_validate(reply.data)
            arrived = sum(account.fetched_at != read_at.get(account.social_account_id) for account in fresh.accounts)
            if arrived:
                latest = fresh
            if arrived >= enqueued:
                break
        return latest

    async def show_session(self, interaction: discord.Interaction, day: str | None, share: bool) -> None:
        await interaction.response.defer(ephemeral=not share, thinking=True)
        locale = copy.locale_of(interaction.locale)
        if day is not None:
            try:
                day = date.fromisoformat(day.strip()).isoformat()
            except ValueError:  # typed past the suggestions
                view = self._card(AMBER, _say("info", copy.text(locale, "session_bad_day")))
                await interaction.followup.send(view=view, ephemeral=True)
                return
        file = None
        try:
            request = {"query": await self._session_query(interaction.guild_id, day)}
            outcome = await self._call(interaction.user.id, _PLAY_DAYS, request)
            if outcome.status != "ok":
                view = self.reply(outcome, "session", locale)
            else:
                answer = PlayDaysResponse.model_validate(outcome.data)
                if day is None or day == answer.today.isoformat():
                    try:
                        answer = await self._refreshed_session(interaction.user.id, request, answer)
                    except ValidationError:
                        logger.exception(
                            "Discord /session refresh returned an invalid answer; keeping the initial read"
                        )
                selected = day or (answer.day.isoformat() if answer.day else None)
                picture = day_picture(answer, locale, self._site) if selected == str(answer.day) else None
                # frontend/src/lib/player.ts:getPlayerSlug replaces only the first '#'.
                slug = quote(answer.user_name.replace("#", "-", 1), safe="")
                url = f"{self._site}/users/{slug}?tab=sessions" + (f"&day={quote(selected)}" if selected else "")
                link = DiscordLinkButton(label=copy.text(locale, "session_open"), url=url)
                if picture:
                    file = await draw_picture(picture)
                    card = DiscordCard(text=picture.alt, image_url=f"attachment://{file.filename}", rows=[[link]])
                    view = card_view(card)
                else:
                    last = max((a.fetched_at for a in answer.accounts if a.fetched_at), default=None)
                    read = copy.text(locale, "session_unread")
                    if last:
                        local = last.astimezone(ZoneInfo(answer.timezone))
                        when = f"{day_label(local.date(), locale, year=True)}, {local:%H:%M}"
                        read = copy.text(locale, "session_read", when=when)
                    label = f"{day_label(date.fromisoformat(selected), locale)} · " if selected else ""
                    view = self._card(BLUE, f"{label}{copy.text(locale, 'session_empty')} {read}", link)
        except Exception:
            logger.exception("Discord /session could not read or draw the day")
            view = self.reply(Outcome("unavailable"), "session", locale)
        await interaction.followup.send(
            view=view,
            ephemeral=not share,
            allowed_mentions=discord.AllowedMentions.none(),
            **({"file": file} if file else {}),
        )

    async def show_mix_seat(self, interaction: discord.Interaction, custom_game_id: int | None = None) -> None:
        """``/mix seat``: the caller's seat in the mix they named, or in the one they mean, for the caller alone."""
        locale = copy.locale_of(interaction.locale)
        await interaction.response.defer(ephemeral=True, thinking=True)
        outcome = await self._mix_seat(interaction, custom_game_id)
        logger.bind(
            guild_id=interaction.guild_id, status=outcome.status, code=outcome.code, discord_user_id=interaction.user.id
        ).info(f"Discord /mix seat: {outcome.status}")
        if outcome.status == "failed" and outcome.code == "not_found":
            view = self._card(AMBER, _say("info", copy.text(locale, "mix_none")))
        else:
            view = self.reply(outcome, _MIX_CURRENT_ACTION, locale)
        await interaction.followup.send(view=view, ephemeral=True, allowed_mentions=discord.AllowedMentions.none())

    async def _mix_seat(self, interaction: discord.Interaction, custom_game_id: int | None) -> Outcome:
        try:
            workspace_id = await self._workspace_id(interaction.guild_id)
        except Exception:
            logger.exception("Discord /mix seat could not resolve the guild's workspace")
            return Outcome("unavailable")
        if workspace_id is None:
            # A guild nobody wired to a workspace has no mix to show, which
            # reads to the caller exactly like a workspace without one.
            return Outcome("failed", code="not_found")
        # The workspace rides along with a named mix too: another guild's mix is a "not found", not a seat.
        subject, request = MIX_CURRENT_SUBJECT, {"workspace_id": workspace_id}
        if custom_game_id is not None:
            subject, request = MIX_SEAT_SUBJECT, {**request, "custom_game_id": custom_game_id}
        try:
            return await self._call(interaction.user.id, subject, request)
        except Exception:
            logger.exception("Discord /mix seat crashed")
            return Outcome("unavailable")

    async def run_voice(
        self, interaction: discord.Interaction, action_name: str, custom_game_id: int, lobby: str
    ) -> None:
        """``/mix move`` and ``/mix return``: the card button's prompt, for the caller alone."""
        locale = copy.locale_of(interaction.locale)
        await interaction.response.defer(ephemeral=True, thinking=True)
        target = voice_target(custom_game_id, None if lobby == "all" else int(lobby))
        view = await self._voice_prompt(interaction.guild_id, action_name, target, locale)
        await interaction.followup.send(view=view, ephemeral=True, allowed_mentions=discord.AllowedMentions.none())

    async def mix_choices(
        self, interaction: discord.Interaction, current: str, subject: str
    ) -> list[app_commands.Choice[int]]:
        """This guild's open mixes as ``subject`` lists them, filtered by what was typed; each says its game when
        there are several to tell apart (``LoL · Friday mix``)."""
        try:
            workspace_id = await self._workspace_id(interaction.guild_id)
            if workspace_id is None:
                return []
            outcome = await self._call(
                interaction.user.id, subject, {"workspace_id": workspace_id}, timeout=_AUTOCOMPLETE_TIMEOUT
            )
        except Exception:
            logger.exception("Discord /mix autocomplete crashed")
            return []
        if outcome.status != "ok" or not isinstance(outcome.data, list):
            return []
        rows = [row for row in outcome.data if isinstance(row, Mapping)]
        several = len({row.get("discipline") for row in rows}) > 1
        needle = current.casefold()
        choices = [
            (
                f"{DisciplineLook.of(str(row['discipline'])).short_name} · {row['name']}"
                if several
                else str(row["name"]),
                row,
            )
            for row in rows
        ]
        return [
            app_commands.Choice(name=name[:100], value=int(row["id"]))
            for name, row in choices
            if needle in name.casefold()
        ][:25]

    async def _workspace_id(self, guild_id: int | None) -> int | None:
        if guild_id is None or self._session_maker is None:
            return None
        async with self._session_maker() as session:
            workspace_ids = await self._workspaces.list_ids_by_discord_guild(session, str(guild_id))
        # ponytail: the first of the (in practice, one) workspaces wired to this
        # guild. Give the command a workspace option if a guild ever runs two.
        return int(workspace_ids[0]) if workspace_ids else None

    async def _settle_dm(self, interaction: discord.Interaction, action_name: str, locale: copy.Locale) -> None:
        """Take the spent buttons off a DM card. A channel post is everyone's, so it is never edited."""
        retire = ACTIONS[action_name].settles
        if not retire or interaction.guild_id is not None or interaction.message is None:
            return
        layout = discord.ui.LayoutView.from_message(interaction.message, timeout=None)
        if not isinstance(layout, discord.ui.LayoutView):
            return
        settled = settle(layout, retire=retire, note=copy.settle_note(locale, action_name))
        if settled is None:
            return
        try:
            await interaction.edit_original_response(view=settled)
        except discord.HTTPException as exc:
            # The action happened and the clicker was told; a stale card is cosmetic.
            logger.warning(f"Could not update the card after {action_name}: {exc!r}")


def _is_ephemeral(message: discord.Message | None) -> bool:
    return message is not None and message.flags.ephemeral is True
