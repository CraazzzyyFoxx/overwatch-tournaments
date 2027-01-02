"""One notification -> the Discord card that carries it. No session.

Pure text assembly, kept apart from the lookups :mod:`src.render` does
(workspace locale, branding) so the wording of every kind in two languages
can be pinned by a test that needs neither a database nor a broker.
:mod:`src.interactions.cards` owns the layout; this module decides what the
card says, its colour, its picture and its buttons -- links, and the one-click
actions the bot answers itself (:mod:`src.interactions.actions`).

Rules every card obeys:

* **Times are Discord timestamps**, ``<t:UNIX:F> (<t:UNIX:R>)``: Discord renders
  them in the *reader's* timezone, which is the only way a DM to a player in
  another country states the right hour without the platform storing one.
* **Every interpolated value is escaped.** A Components V2 card is markdown end
  to end, and team, tournament and workspace names and a rejection reason are
  typed by people: ``[claim](https://evil.example)`` would otherwise be a
  clickable link inside the platform's own DM, ``# name`` a headline and
  ``<@id>`` a mention. Pings are off at the bot as well (a notification is
  sent with ``AllowedMentions.none()``), so a ``<@id>`` that survived escaping still pings nobody.
* **Emoji are named, never pasted.** A heading and a button carry the bot's own
  emoji as a ``:owt_<name>:`` shortcode (:mod:`src.ui`), which the bot swaps
  for the uploaded application emoji -- or for a Unicode
  fallback until one is. Nothing here depends on the picture arriving: every
  heading reads as a sentence with the emoji stripped out.
* **User text is clipped before it is escaped**, so no name or reason, however
  long, pushes a card past Discord's 4000-character limit (a 400 there parks
  the command in the DLQ instead of sending it).
* **A detail line whose field is absent is dropped**, not rendered with a hole:
  ``closes_at`` is optional and ``model_dump(exclude_none=True)`` leaves it out
  of the snapshot entirely; an empty ``reason`` means none was given.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from datetime import UTC, date, datetime
from typing import Any
from urllib.parse import quote

from shared.domain.mix_lobby import LOBBY_LETTERS
from shared.services.notifications import NOTIFICATION_KINDS
from src.discipline_look import DisciplineLook
from src.interactions.actions import registration_target
from src.render.card import DiscordActionButton, DiscordButton, DiscordCard, DiscordLinkButton
from src.render.session import day_label
from src.ui import AMBER, BLUE, GREEN, RED, TEAL, emoji

__all__ = ("DELIVERABLE_KINDS", "TEMPLATES", "deep_link_path", "render_discord")

# The inbox's status palette (``KIND_VISUAL`` in the frontend's
# ``components/notifications/notification-kinds.ts``) by way of the
# shared one, so the DM reads the same as the bell *and* the same as the mix
# posts: green is good news, red is bad, amber wants action, blue is
# information, teal is the platform accent.
_COLORS: dict[str, int] = {
    "team_invite.received": BLUE,
    "team_invite.answered": BLUE,
    "registration.approved": GREEN,
    "registration.rejected": RED,
    "registration.incomplete": AMBER,
    "tournament.reserve": BLUE,
    "encounter.report_disputed": AMBER,
    "encounter.dispute_review": AMBER,
    "team.kicked": RED,
    "team.rejected": RED,
    "team.disbanded": RED,
    "registration.opened": TEAL,
    "registration.invite": TEAL,
    "workspace.created": BLUE,
    "profile.duplicate": AMBER,
    "profile.merge_confirm": AMBER,
    "profile.merge_requested": AMBER,
    "check_in.opened": AMBER,
    "encounter.scheduled": BLUE,
    "encounter.on_air": AMBER,
    "predictions.opened": TEAL,
    "tournament.finished": GREEN,
    "mix.ban_room_opened": AMBER,
    "mix.draft_started": AMBER,
    "mix.soon": AMBER,
    "tournament.tomorrow": TEAL,
    "check_in.closing": AMBER,
    "encounter.soon": AMBER,
    "encounter.logs_missing": AMBER,
    "favorite.registered": BLUE,
    "favorite.playing": BLUE,
    "favorite.live": TEAL,
    "favorite.placed": GREEN,
}
_ANSWER_COLORS = {"accepted": GREEN, "declined": RED}

#: Payload keys whose value is an ISO timestamp rather than plain text.
_DATE_KEYS = frozenset({"closes_at", "scheduled_at"})

#: Everything Discord markdown gives a meaning to. A backslash before ASCII
#: punctuation is always consumed, so over-escaping is invisible to the reader.
_MARKDOWN = re.compile(r"([\\*_~`|>\[\]<#-])")

#: A ``{field}`` in a template line.
_PLACEHOLDER = re.compile(r"\{(\w+)\}")

#: Per-value caps. Three names and a reason stay far below the card limit even
#: after escaping doubles every character.
_NAME_LIMIT = 200
_REASON_LIMIT = 1000
#: A favourites card names up to ten players.
_PLAYER_LIMIT = 40


def _escape(text: str) -> str:
    return _MARKDOWN.sub(r"\\\1", text)


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else f"{text[: limit - 1].rstrip()}…"


def _timestamp(value: str) -> str:
    """``<t:UNIX:F> (<t:UNIX:R>)`` for an ISO string out of a payload snapshot.

    A snapshot written by ``model_dump(mode="json")`` carries the offset, but a
    producer that stamped a naive datetime would otherwise be read in the
    *worker's* local zone -- so a missing offset is read as UTC, the zone every
    other timestamp in the platform is stored in.
    """
    moment = datetime.fromisoformat(value)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    unix = int(moment.timestamp())
    return f"<t:{unix}:F> (<t:{unix}:R>)"


# ``answer`` is a Literal in the payload schema, so the fallback is only
# reached by a row written before a future value existed.
_ANSWER_WORDS: dict[str, dict[str, str]] = {
    "ru": {"accepted": "принял", "declined": "отклонил"},
    "en": {"accepted": "accepted", "declined": "declined"},
}
_ANSWER_FALLBACK = {"ru": "ответил на", "en": "answered"}

_SUBSTITUTE = {"ru": "замена", "en": "substitute"}

#: How the seats of an encounter read as a list, per kind: a dispute names the
#: captains of every seat, a notice reads as the fixture.
_TEAM_SEPARATORS: dict[str, dict[str, str]] = {
    "encounter.dispute_review": {"ru": " и ", "en": " and "},
    "encounter.scheduled": {"ru": " — ", "en": " vs "},
    "encounter.soon": {"ru": " — ", "en": " vs "},
    "encounter.logs_missing": {"ru": " — ", "en": " vs "},
    "encounter.on_air": {"ru": " — ", "en": " vs "},
}

#: ``encounter.dispute_review`` carries ``position=0`` for a series-level
#: dispute and the 1-based map position otherwise -- the same sentinel the
#: inbox's ICU ``plural`` selects on.
_SERIES_SCOPE = {"ru": "итоговый счёт серии", "en": "the final series score"}
_MAP_SCOPE = {"ru": "карта {position}", "en": "map {position}"}

#: What starred players did, after one name and after a number of them.
_FAVORITE_VERBS: dict[str, dict[str, tuple[str, str]]] = {
    "ru": {
        "favorite.registered": ("участвует", "участвуют"),
        "favorite.playing": ("играет", "играют"),
        "favorite.live": ("в эфире", "в эфире"),
        "favorite.placed": ("в призах", "в призах"),
    },
    "en": {
        "favorite.registered": ("is entered", "are entered"),
        "favorite.playing": ("is playing", "are playing"),
        "favorite.live": ("is live", "are live"),
        "favorite.placed": ("is on the podium", "are on the podium"),
    },
}
_PLACES: dict[str, dict[int, str]] = {
    "ru": {1: "1 место", 2: "2 место", 3: "3 место"},
    "en": {1: "1st place", 2: "2nd place", 3: "3rd place"},
}
_AND_MORE = {"ru": " и ещё {count}", "en": " and {count} more"}

#: ``encounter.logs_missing``: which maps, by name or by number, and where their logs go.
_MISSING_NAMED = {"ru": "Нет логов карт: {maps}.", "en": "No logs for: {maps}."}
_MISSING_COUNT = {"ru": "Карт без лога: **{count}**.", "en": "Maps without a log: **{count}**."}
_SEND_LOGS = {
    "ru": "Отправьте файлы в канал {channel} или загрузите в комнате матча. Хватит одного файла на карту.",
    "en": "Send the files to {channel} or upload them in the match room. One file per map is enough.",
}
_UPLOAD_LOGS = {
    "ru": "Загрузите файлы в комнате матча. Хватит одного файла на карту.",
    "en": "Upload the files in the match room. One file per map is enough.",
}

#: ``profile.merge_requested``: who agreed, by ``confirmed_by_both``.
_MERGE_CONFIRMATION = {
    "ru": {True: "Подтверждено с обоих входов", False: "У второго профиля нет своего входа"},
    "en": {True: "Confirmed from both sign-ins", False: "The other profile has no sign-in of its own"},
}

#: ``kind -> (heading, sentence, detail lines)`` per locale. The heading is the
#: kind's label from the workspace admin screen, or for a favourites kind who
#: did what (its sentence then names the players, or their place); every kind in
#: ``NOTIFICATION_KINDS`` except ``announcement.published`` (operator text that
#: already carries its own copy, and never leaves the app), ``recap.ready`` and
#: ``predictions.settled`` (bell only) appears in both locales -- the parity test is what keeps that true.
TEMPLATES: dict[str, dict[str, tuple[str, str, tuple[str, ...]]]] = {
    "ru": {
        "team_invite.received": (
            "Приглашение в команду",
            "**{team_name}** приглашает вас в состав на **{tournament_name}**.",
            ("**Слот:** {slot}",),
        ),
        "team_invite.answered": (
            "Ответ на приглашение",
            "**{responder_name}** {answer_word} приглашение в команду **{team_name}**.",
            (),
        ),
        "registration.approved": ("Заявка принята", "Ваша заявка на **{tournament_name}** одобрена.", ()),
        "registration.rejected": (
            "Заявка отклонена",
            "Ваша заявка на **{tournament_name}** отклонена.",
            ("**Причина:** {reason}",),
        ),
        "registration.incomplete": (
            "Заявка неполная",
            "В вашей заявке на **{tournament_name}** не хватает данных.",
            ("**Причина:** {reason}",),
        ),
        "tournament.reserve": (
            "Команды собраны, вы в запасе",
            "Команды на **{tournament_name}** собраны. Вас могут позвать на замену.",
            ("**Набор:** {node_name}",),
        ),
        "encounter.report_disputed": ("Отчёт оспорен", "Отчёт по карте {position} вашего матча оспорен.", ()),
        "encounter.dispute_review": (
            "Нужно решение организатора",
            "Капитаны {teams} разошлись в счёте.",
            ("**Что оспорено:** {disputed_scope}",),
        ),
        "team.kicked": (
            "Исключение из команды",
            "Вас исключили из команды **{team_name}** на **{tournament_name}**.",
            (),
        ),
        "team.rejected": (
            "Команда отклонена",
            "Команда **{team_name}** отклонена на **{tournament_name}**.",
            ("**Причина:** {reason}",),
        ),
        "team.disbanded": ("Команда распущена", "Команда **{team_name}** на **{tournament_name}** распущена.", ()),
        "registration.opened": (
            "Регистрация открыта",
            "Открыта регистрация на **{tournament_name}**.",
            ("**Набор:** {node_name}", "**Закрытие:** {closes_at}"),
        ),
        "registration.invite": (
            "Регистрация открыта",
            "Открыта регистрация на **{tournament_name}**.",
            (
                "**Набор:** {node_name}",
                "**Закрытие:** {closes_at}",
                "-# Пишем вам, потому что в последний год вы играли в сообществе {workspace_name}.",
            ),
        ),
        "workspace.created": (
            "Новое сообщество",
            "Создано сообщество **{workspace_name}**. Проверьте его, чтобы оно появилось в каталоге.",
            ("**Адрес:** {workspace_slug}", "**Владелец:** {owner_name}"),
        ),
        "profile.duplicate": (
            "Это тоже вы?",
            "**{battle_tag}** уже есть в другом профиле. Отвечайте «да», только если профиль ваш: вход станет общим. "
            "Вопрос ждёт на сайте, в колокольчике.",
            ("**Профиль:** {player_name}", "**Турниров там:** {tournaments}", "**Последний:** {last_played}"),
        ),
        "profile.merge_confirm": (
            "{player_name} просит объединить ваши профили",
            "Там вошли через Battle.net как **{battle_tag}**, этот ник указан и у вас. Отвечайте «да», только если оба "
            "профиля ваши: вход станет общим. Вопрос ждёт на сайте, в колокольчике.",
            (),
        ),
        "profile.merge_requested": (
            "Просьба объединить профили",
            "**{player_name}** просит объединить свой профиль с профилем **{other_player_name}**. "
            "Проверьте, что это один человек.",
            ("**BattleTag в обоих:** {battle_tag}", "{confirmation}"),
        ),
        "check_in.opened": (
            "Чек-ин открыт",
            "Открыт чек-ин на **{tournament_name}** — подтвердите участие.",
            ("**Набор:** {node_name}", "**Закрытие:** {closes_at}"),
        ),
        "encounter.scheduled": (
            "Матч назначен",
            "{teams} на **{tournament_name}**.",
            ("**Начало:** {scheduled_at}",),
        ),
        "tournament.tomorrow": ("Завтра турнир", "**{tournament_name}** начинается завтра.", ()),
        "check_in.closing": (
            "Чек-ин скоро закроется",
            "Вы ещё не прошли чек-ин на **{tournament_name}**.",
            ("**Набор:** {node_name}", "**Закрытие:** {closes_at}"),
        ),
        "encounter.soon": (
            "Матч через 15 минут",
            "{teams} на **{tournament_name}**.",
            ("**Начало:** {scheduled_at}",),
        ),
        "encounter.logs_missing": (
            "Не хватает логов матча",
            "{teams} на **{tournament_name}**. {missing_logs}",
            ("{where_to_send}", "Лог лежит на компьютере того, кто создал лобби. Без него статистики карты не будет."),
        ),
        "favorite.registered": ("{favorites} в {tournament_name}", "{players}", ()),
        "favorite.playing": ("{favorites} на {tournament_name}", "{players}", ()),
        "favorite.live": ("{favorites} с {tournament_name}", "{players}", ()),
        "favorite.placed": ("{favorites} на {tournament_name}", "{players}", ()),
        "encounter.on_air": (
            "Ваш матч покажут в эфире",
            "{teams} на **{tournament_name}**. Дождитесь кастера в лобби, потом начинайте карту.",
            (),
        ),
        "predictions.opened": (
            "Прогнозы открыты",
            "Угадайте призёров **{tournament_name}**, пока не начался первый матч.",
            ("**Команд:** {teams}",),
        ),
        "tournament.finished": (
            "Турнир завершён",
            "**{tournament_name}**\nЧемпион — **{champion}**.",
            (
                "В финале {score} против **{runner_up}**.",
                "Турнир переломил матч **{turning_team}** {turning_score} **{turning_opponent}**: "
                "шанс **{turning_team}** на титул вырос с {turning_before} до {turning_after}.",
                "MVP — **{mvp}**, среднее место по импакту {mvp_place}",
            ),
        ),
        "mix.ban_room_opened": (
            "Пик-бан в миксе",
            "Вы капитан в лобби {lobby} микса **{mix_name}**: открыта комната пик-бана.",
            (),
        ),
        "mix.draft_started": (
            "Драфт начался",
            "Вы капитан в лобби {lobby} микса **{mix_name}**: драфт начался, выбирайте в свой ход.",
            (),
        ),
        "mix.soon": (
            "Микс скоро начнётся",
            "Микс **{mix_name}** скоро начнётся, вы в составе.",
            ("**Начало:** {scheduled_at}",),
        ),
    },
    "en": {
        "team_invite.received": (
            "Team invite",
            "**{team_name}** invited you to their roster for **{tournament_name}**.",
            ("**Slot:** {slot}",),
        ),
        "team_invite.answered": (
            "Invite answered",
            "**{responder_name}** {answer_word} your invite to **{team_name}**.",
            (),
        ),
        "registration.approved": (
            "Registration approved",
            "Your registration for **{tournament_name}** was approved.",
            (),
        ),
        "registration.rejected": (
            "Registration rejected",
            "Your registration for **{tournament_name}** was rejected.",
            ("**Reason:** {reason}",),
        ),
        "registration.incomplete": (
            "Registration incomplete",
            "Your registration for **{tournament_name}** is missing something.",
            ("**Reason:** {reason}",),
        ),
        "tournament.reserve": (
            "Teams are formed, you are in reserve",
            "The teams of **{tournament_name}** are formed. You may be called in as a substitute.",
            ("**Intake:** {node_name}",),
        ),
        "encounter.report_disputed": (
            "Report disputed",
            "The report for map {position} of your match is disputed.",
            (),
        ),
        "encounter.dispute_review": (
            "Organizer decision needed",
            "{teams} reported different scores.",
            ("**Disputed:** {disputed_scope}",),
        ),
        "team.kicked": ("Removed from team", "You were removed from **{team_name}** in **{tournament_name}**.", ()),
        "team.rejected": (
            "Team rejected",
            "Team **{team_name}** was rejected from **{tournament_name}**.",
            ("**Reason:** {reason}",),
        ),
        "team.disbanded": ("Team disbanded", "**{team_name}** in **{tournament_name}** was disbanded.", ()),
        "registration.opened": (
            "Registration opened",
            "Registration for **{tournament_name}** is open.",
            ("**Intake:** {node_name}", "**Closes:** {closes_at}"),
        ),
        "registration.invite": (
            "Registration opened",
            "Registration for **{tournament_name}** is open.",
            (
                "**Intake:** {node_name}",
                "**Closes:** {closes_at}",
                "-# You got this because you played in {workspace_name} in the last year.",
            ),
        ),
        "workspace.created": (
            "New community",
            "**{workspace_name}** was created. Review it so it can appear in the directory.",
            ("**Address:** {workspace_slug}", "**Owner:** {owner_name}"),
        ),
        "profile.duplicate": (
            "Is this you too?",
            "**{battle_tag}** is already in another profile. Say yes only if that profile is yours: you will share one "
            "sign-in. The question is on the site, in the bell.",
            ("**Profile:** {player_name}", "**Tournaments there:** {tournaments}", "**Last one:** {last_played}"),
        ),
        "profile.merge_confirm": (
            "{player_name} asks to merge your profiles",
            "They signed in with Battle.net as **{battle_tag}**, and your profile lists the same BattleTag. Say yes "
            "only if both profiles are yours: they will share one sign-in. The question is on the site, in the bell.",
            (),
        ),
        "profile.merge_requested": (
            "Profile merge requested",
            "**{player_name}** asks to merge their profile with **{other_player_name}**. "
            "Check that they are the same person.",
            ("**BattleTag in both:** {battle_tag}", "{confirmation}"),
        ),
        "check_in.opened": (
            "Check-in opened",
            "Check-in for **{tournament_name}** is open — confirm you are playing.",
            ("**Intake:** {node_name}", "**Closes:** {closes_at}"),
        ),
        "encounter.scheduled": (
            "Match scheduled",
            "{teams} in **{tournament_name}**.",
            ("**Starts:** {scheduled_at}",),
        ),
        "tournament.tomorrow": ("Tournament tomorrow", "**{tournament_name}** starts tomorrow.", ()),
        "check_in.closing": (
            "Check-in closes soon",
            "You have not checked in for **{tournament_name}** yet.",
            ("**Intake:** {node_name}", "**Closes:** {closes_at}"),
        ),
        "encounter.soon": (
            "Match in 15 minutes",
            "{teams} in **{tournament_name}**.",
            ("**Starts:** {scheduled_at}",),
        ),
        "encounter.logs_missing": (
            "Match logs are missing",
            "{teams} in **{tournament_name}**. {missing_logs}",
            (
                "{where_to_send}",
                "The log is on the PC of whoever created the lobby. Without it a map has no statistics.",
            ),
        ),
        "favorite.registered": ("{favorites} in {tournament_name}", "{players}", ()),
        "favorite.playing": ("{favorites} at {tournament_name}", "{players}", ()),
        "favorite.live": ("{favorites} from {tournament_name}", "{players}", ()),
        "favorite.placed": ("{favorites} at {tournament_name}", "{players}", ()),
        "encounter.on_air": (
            "Your match will be on stream",
            "{teams} in **{tournament_name}**. Wait for the caster in the lobby, then start the map.",
            (),
        ),
        "predictions.opened": (
            "Predictions opened",
            "Predict the top teams of **{tournament_name}** before the first match starts.",
            ("**Teams:** {teams}",),
        ),
        "tournament.finished": (
            "Tournament finished",
            "**{tournament_name}**\nChampion — **{champion}**.",
            (
                "Won the final {score} against **{runner_up}**.",
                "The turning point was **{turning_team}** {turning_score} **{turning_opponent}**: "
                "it raised the title chance of **{turning_team}** from {turning_before} to {turning_after}.",
                "MVP — **{mvp}**, average impact place {mvp_place}",
            ),
        ),
        "mix.ban_room_opened": (
            "Mix pick-ban",
            "You captain lobby {lobby} of **{mix_name}**: the pick-ban room is open.",
            (),
        ),
        "mix.draft_started": (
            "Draft started",
            "You captain lobby {lobby} of **{mix_name}**: the draft has started — pick on your turn.",
            (),
        ),
        "mix.soon": (
            "Mix starts soon",
            "**{mix_name}** starts soon, and you are in it.",
            ("**Starts:** {scheduled_at}",),
        ),
    },
}

#: ``kind -> emoji name`` for the heading (:func:`src.ui.emoji`).
#: Locale-independent on purpose: a picture is the one part of a card that does
#: not need translating, and one map is one place to keep it honest. The names
#: are checked against ``EMOJI`` by the test, because a typo would reach a
#: reader as the literal text ``:owt_vs:``.
_HEADING_EMOJI: dict[str, str] = {
    "team_invite.received": "players",
    "team_invite.answered": "info",
    "registration.approved": "ok",
    "registration.rejected": "error",
    "registration.incomplete": "warn",
    "tournament.reserve": "info",
    "encounter.report_disputed": "warn",
    "encounter.dispute_review": "warn",
    "team.kicked": "error",
    "team.rejected": "error",
    "team.disbanded": "error",
    "registration.opened": "join",
    "registration.invite": "join",
    "workspace.created": "info",
    "profile.duplicate": "warn",
    "profile.merge_confirm": "warn",
    "profile.merge_requested": "warn",
    "check_in.opened": "clock",
    "encounter.scheduled": "vs",
    "encounter.on_air": "live",
    "predictions.opened": "trophy",
    "tournament.finished": "trophy",
    "mix.ban_room_opened": "lock",
    "mix.draft_started": "players",
    "mix.soon": "clock",
    "tournament.tomorrow": "clock",
    "check_in.closing": "clock",
    "encounter.soon": "vs",
    "encounter.logs_missing": "warn",
    "favorite.registered": "join",
    "favorite.playing": "vs",
    "favorite.live": "live",
    "favorite.placed": "trophy",
}

#: ``team_invite.answered`` is the one kind whose news is only known from the
#: payload, so its heading follows the answer the way its colour already does.
_ANSWER_EMOJI = {"accepted": "ok", "declined": "error"}

#: ``encounter.scheduled`` fires as soon as both teams are known, so the hour
#: may still be missing: then the card announces the match itself (its detail
#: line drops itself for want of ``scheduled_at``), not a time. A delayed
#: ``encounter.soon`` has no 15 minutes to promise either.
_NEXT_MATCH_HEADINGS = {"ru": "Следующий матч", "en": "Next match"}

#: ``predictions.opened`` for the second prediction, made between the group and the playoff.
_PLAYOFF_PREDICTIONS = {
    "ru": (
        "Второй прогноз открыт",
        "Участники плей-офф **{tournament_name}** известны. Угадайте призёров ещё раз, пока не начался первый матч "
        "плей-офф.",
    ),
    "en": (
        "Second prediction opened",
        "The playoff teams of **{tournament_name}** are known. Predict the top teams once more before the first "
        "playoff match starts.",
    ),
}

#: ``registration.invite`` for somebody who asked to hear of tournaments and never played in that community.
_ASKED_FOR_NEWS = {
    "ru": "-# Пишем вам, потому что вы просили сообщать о турнирах. Отключить можно в настройках уведомлений.",
    "en": "-# You asked us to tell you about tournaments. You can turn this off in the notification settings.",
}

#: Link captions, one per destination. ``encounter.scheduled`` names its own
#: three: the room the readers play in, and the public match page.
_LINK_LABELS: dict[str, dict[str, str]] = {
    "ru": {
        "participants": "Перейти к участникам",
        "pregame": "Открыть матч",
        "tournament": "Открыть турнир",
        "sign_up": "Записаться",
        "workspace": "Открыть сообщество",
        "answer": "Ответить на сайте",
        "merge": "Открыть объединение",
        "match_room": "Комната матча",
        "pick_ban": "Бан-пик",
        "match": "Матч",
        "mix_room": "Комната лобби",
        "mix": "Открыть микс",
        "calendar": "В календарь",
        "profile": "Профиль",
    },
    "en": {
        "participants": "View participants",
        "pregame": "Open match",
        "tournament": "Open tournament",
        "sign_up": "Sign up",
        "workspace": "Open community",
        "answer": "Answer on the site",
        "merge": "Open the merge",
        "match_room": "Match room",
        "pick_ban": "Pick-ban",
        "match": "Match",
        "mix_room": "Lobby room",
        "mix": "Open the mix",
        "calendar": "Add to calendar",
        "profile": "Profile",
    },
}

#: Captions of the buttons the bot answers itself (:data:`src.interactions.actions.ACTIONS`),
#: and the emoji each wears.
_ACTION_LABELS: dict[str, dict[str, str]] = {
    "ru": {
        "invite.accept": "Принять",
        "invite.decline": "Отклонить",
        "check_in": "Пройти чек-ин",
        "registration.view": "Моя заявка",
        # The DM's way out, deliberately small: it opens a reply only the reader
        # sees, and the switch-everything-off button lives there, not on the card.
        "notifications.menu": "Уведомления",
        "notifications.mute_workspace": "Не писать об этом сообществе",
    },
    "en": {
        "invite.accept": "Accept",
        "invite.decline": "Decline",
        "check_in": "Check in",
        "registration.view": "My registration",
        "notifications.menu": "Notifications",
        "notifications.mute_workspace": "Don't write about this community",
    },
}
_ACTION_EMOJI = {
    "invite.accept": "ok",
    "invite.decline": "error",
    "check_in": "ok",
    "registration.view": "info",
    "notifications.menu": "bell_off",
    "notifications.mute_workspace": "bell_off",
}

#: The kinds a Discord message exists for at all.
DELIVERABLE_KINDS: frozenset[str] = frozenset(NOTIFICATION_KINDS) - {
    "announcement.published",
    "recap.ready",
    "predictions.settled",
}

_PARTICIPANTS_KINDS = frozenset(
    {
        "team_invite.received",
        "registration.approved",
        "registration.rejected",
        "registration.incomplete",
        "team.kicked",
        "team.rejected",
        "team.disbanded",
    }
)
_PREGAME_KINDS = frozenset(
    {
        "encounter.report_disputed",
        "encounter.dispute_review",
        "encounter.scheduled",
        "encounter.soon",
        "encounter.logs_missing",
        "encounter.on_air",
    }
)
_FAVORITE_KINDS = frozenset({"favorite.registered", "favorite.playing", "favorite.live", "favorite.placed"})
_TOURNAMENT_KINDS = _FAVORITE_KINDS | {
    "registration.opened",
    "registration.invite",
    "check_in.opened",
    "check_in.closing",
    "predictions.opened",
    "tournament.reserve",
    "tournament.tomorrow",
    "tournament.finished",
}
#: The two cards about one match: its room, its page and its picture.
_MATCH_KINDS = frozenset({"encounter.scheduled", "encounter.soon"})
#: A mix captain's room: the lobby's own page, not a tournament's.
_MIX_ROOM_KINDS = frozenset({"mix.ban_room_opened", "mix.draft_started"})


def deep_link_path(kind: str, payload: Mapping[str, Any], *, notification_id: int | None = None) -> str | None:
    """Where the message points, or ``None`` when the kind has no destination.

    ``ponytail:`` these paths are duplicated by hand from
    ``frontend/src/lib/notifications/href.ts`` -- the inbox and the DM must land
    on the same screen, and there is no shared route manifest to read them
    from. Upgrade path is that manifest, when a third consumer appears.
    A favourites card is the exception: the inbox row has one link, to the match
    or the player, and the card has a button for each (:func:`_favorite_links`).
    """
    if kind in _MIX_ROOM_KINDS:
        custom_game_id, lobby = payload.get("custom_game_id"), payload.get("lobby")
        if isinstance(custom_game_id, int) and isinstance(lobby, str) and lobby in tuple(LOBBY_LETTERS):
            return f"/balancer/mix/{custom_game_id}/lobby/{lobby}"
        return None
    if kind == "mix.soon":
        custom_game_id = payload.get("custom_game_id")
        return f"/balancer/mix/{custom_game_id}" if isinstance(custom_game_id, int) else None
    if kind == "workspace.created":
        return f"/admin/workspaces/{payload['workspace_id']}"
    if kind in ("profile.duplicate", "profile.merge_confirm"):
        # The bell, where the answer is given, has no address of its own; this one also asks a guest to sign in.
        return "/?settings=profile"
    if kind == "profile.merge_requested":
        person = f"/admin/people/{payload['player_id']}"
        # The merge checks the request itself, so without its id there is only the person to show.
        if notification_id is None:
            return person
        return f"{person}?merge={payload['other_player_id']}&request={notification_id}"
    tournament_id = payload.get("tournament_id")
    if not isinstance(tournament_id, int):
        return None
    if kind in _PARTICIPANTS_KINDS:
        return f"/tournaments/{tournament_id}/participants"
    if kind in _PREGAME_KINDS:
        encounter_id = payload.get("encounter_id")
        return f"/tournaments/{tournament_id}/pregame/{encounter_id}" if isinstance(encounter_id, int) else None
    if kind in _TOURNAMENT_KINDS:
        return f"/tournaments/{tournament_id}"
    # team_invite.answered names a pre-formation team, which has no page.
    return None


def _destination(kind: str) -> str:
    if kind == "registration.invite":
        return "sign_up"
    if kind == "workspace.created":
        return "workspace"
    if kind in ("profile.duplicate", "profile.merge_confirm"):
        return "answer"
    if kind == "profile.merge_requested":
        return "merge"
    if kind in _MIX_ROOM_KINDS:
        return "mix_room"
    if kind == "mix.soon":
        return "mix"
    if kind in _PARTICIPANTS_KINDS:
        return "participants"
    return "pregame" if kind in _PREGAME_KINDS else "tournament"


def _team_list(kind: str, names: object, locale: str) -> str:
    """The payload's ``team_names`` (every participation, in slot order) as markdown."""
    bold = (
        [f"**{_escape(_clip(str(name).strip(), _NAME_LIMIT))}**" for name in names] if isinstance(names, list) else []
    )
    separator = _TEAM_SEPARATORS[kind][locale]
    if kind == "encounter.dispute_review" and len(bold) > 2:
        return ", ".join(bold[:-1]) + separator + bold[-1]
    return separator.join(bold)


def _shown_name(canonical: str) -> str:
    """A canonical ``Name#1234`` without its tag, as the site shows it (``splitHandle``)."""
    head, tag, _ = canonical.rpartition("#")
    return _escape(_clip(head if tag and head else canonical, _PLAYER_LIMIT))


def _favorites(kind: str, payload: Mapping[str, Any], locale: str) -> tuple[str, str]:
    """``(who does it, the players)``: one player by name, several by their number and then by their names."""
    names = [_shown_name(name) for name in payload["player_names"]]
    places = [_PLACES[locale].get(place, "") for place in payload.get("places") or ()]
    count = payload["count"]
    one, many = _FAVORITE_VERBS[locale][kind]
    if count == 1:
        return f"{names[0]} {one}", places[0] if places else ""
    if locale == "ru":
        single = count % 10 == 1 and count % 100 != 11
        who = f"{count} {'избранный' if single else 'избранных'} {one if single else many}"
    else:
        who = f"{count} favourites {many}"
    listed = [f"**{name}**" for name in names]
    if places:
        listed = [f"{name} ({place})" for name, place in zip(listed, places, strict=True)]
    rest = _AND_MORE[locale].format(count=count - len(names)) if count > len(names) else ""
    return who, ", ".join(listed) + rest


def _missing_logs(payload: Mapping[str, Any], locale: str) -> tuple[str, str]:
    """``(which maps have no log, where to send them)``."""
    names, count = payload["maps"], payload["missing"]
    if names:
        maps = ", ".join(f"**{_escape(_clip(name, _PLAYER_LIMIT))}**" for name in names)
        rest = _AND_MORE[locale].format(count=count - len(names)) if count > len(names) else ""
        what = _MISSING_NAMED[locale].format(maps=maps + rest)
    else:
        what = _MISSING_COUNT[locale].format(count=count)
    channel = payload.get("log_channel_id")
    return what, _SEND_LOGS[locale].format(channel=f"<#{channel}>") if channel else _UPLOAD_LOGS[locale]


def _slot(payload: Mapping[str, Any], locale: str, look: DisciplineLook) -> str:
    """The roster slot of an invite in the game's own words; a one-role game names none, only that it is a
    substitute's. ``""`` drops the line."""
    code = str(payload.get("slot_code") or "")
    slot = _escape(_clip(look.role_name(locale, code), _NAME_LIMIT)) if look.picks_roles else ""
    if payload.get("is_substitute") is not True:
        return slot
    return f"{slot} ({_SUBSTITUTE[locale]})" if slot else _SUBSTITUTE[locale]


def _chance(value: float, locale: str) -> str:
    """A title chance in whole percents, as the site's ``OddsCard`` says it: only 1 itself is certain."""
    sign = "\u00a0%" if locale == "ru" else "%"
    if value < 0.01:
        return f"<1{sign}"
    if 0.99 < value < 1:
        return f">99{sign}"
    # Half up, like the site: the chances are thousandths.
    return f"{(round(value * 1000) + 5) // 10}{sign}"


def _fields(kind: str, payload: Mapping[str, Any], locale: str, look: DisciplineLook) -> dict[str, str]:
    """The payload as interpolation-ready markdown: rendered times, and user
    text clipped and escaped."""
    fields: dict[str, str] = {}
    for key, value in payload.items():
        if isinstance(value, str):
            if key in _DATE_KEYS:
                fields[key] = _timestamp(value)
            elif key == "last_played":
                # A calendar day, so text: Discord would move a timestamp to the reader's timezone.
                fields[key] = day_label(date.fromisoformat(value), locale, year=True)
            else:
                fields[key] = _escape(_clip(value.strip(), _REASON_LIMIT if key == "reason" else _NAME_LIMIT))
        else:
            fields[key] = str(value)
    if kind in _TEAM_SEPARATORS:
        fields["teams"] = _team_list(kind, payload.get("team_names"), locale)
    if kind in _FAVORITE_KINDS:
        fields["favorites"], fields["players"] = _favorites(kind, payload, locale)
    if kind == "encounter.logs_missing":
        fields["missing_logs"], fields["where_to_send"] = _missing_logs(payload, locale)
    if kind == "team_invite.answered":
        answer = str(payload.get("answer", ""))
        fields["answer_word"] = _ANSWER_WORDS[locale].get(answer, _ANSWER_FALLBACK[locale])
    if kind == "profile.merge_requested":
        fields["confirmation"] = _MERGE_CONFIRMATION[locale][payload["confirmed_by_both"]]
    if kind == "team_invite.received":
        fields["slot"] = _slot(payload, locale, look)
    if "mvp_place" in payload:
        place = f"{payload['mvp_place']:.2f}"
        fields["mvp_place"] = place.replace(".", ",") if locale == "ru" else place
    for key in ("turning_before", "turning_after"):
        if key in payload:
            fields[key] = _chance(payload[key], locale)
    if kind == "encounter.dispute_review":
        position = payload.get("position") or 0
        fields["disputed_scope"] = (
            _SERIES_SCOPE[locale] if position == 0 else _MAP_SCOPE[locale].format(position=position)
        )
    return fields


def _action_row(kind: str, payload: Mapping[str, Any], labels: Mapping[str, str]) -> list[DiscordButton]:
    """The one-click answers a card offers: only where one call does the whole job.

    Registering, reporting a score or disputing one needs a form, so those
    cards link to the site instead. A missing id (the tournament's, or the payload's ``registration_node_id``
    that the entry routes require) leaves the card without the button rather than with one that cannot work.
    """
    tournament_id = payload.get("tournament_id")
    invite_id = payload.get("invite_id")
    if kind == "team_invite.received" and isinstance(invite_id, int):
        return [
            DiscordActionButton(
                label=labels["invite.accept"],
                action="invite.accept",
                target=str(invite_id),
                style="success",
                emoji=_ACTION_EMOJI["invite.accept"],
            ),
            DiscordActionButton(
                label=labels["invite.decline"],
                action="invite.decline",
                target=str(invite_id),
                style="danger",
                emoji=_ACTION_EMOJI["invite.decline"],
            ),
        ]
    registration_node_id = payload.get("registration_node_id")
    if not isinstance(tournament_id, int) or not isinstance(registration_node_id, int):
        return []
    target = registration_target(tournament_id, registration_node_id)
    view = DiscordActionButton(
        label=labels["registration.view"],
        action="registration.view",
        target=target,
        emoji=_ACTION_EMOJI["registration.view"],
    )
    if kind in ("check_in.opened", "check_in.closing"):
        check_in = DiscordActionButton(
            label=labels["check_in"],
            action="check_in",
            target=target,
            style="success",
            emoji=_ACTION_EMOJI["check_in"],
        )
        return [check_in, view]
    if kind in ("registration.approved", "registration.rejected", "registration.incomplete"):
        return [view]
    return []


def _scheduled_links(
    payload: Mapping[str, Any], base: str, labels: Mapping[str, str], *, personal: bool
) -> list[DiscordButton]:
    """Where a card about one match points.

    A DM leads with the room its reader acts in -- the pick-ban when the match
    has one, the captains' lobby-code chat otherwise -- and offers the public
    match page second. A channel post leads with that page, and shows the room
    only when there is a pick-ban to walk into.
    """
    room = deep_link_path("encounter.scheduled", payload)
    encounter_id = payload.get("encounter_id")
    match = f"{base}/encounters/{encounter_id}" if isinstance(encounter_id, int) else None
    pick_ban = payload.get("pick_ban") is True
    buttons: list[DiscordButton] = []
    if personal and room is not None:
        buttons.append(
            DiscordLinkButton(label=labels["pick_ban" if pick_ban else "match_room"], url=f"{base}{room}", emoji="link")
        )
    if match is not None:
        buttons.append(DiscordLinkButton(label=labels["match"], url=match, emoji="link"))
    if not personal and pick_ban and room is not None:
        buttons.append(DiscordLinkButton(label=labels["pick_ban"], url=f"{base}{room}", emoji="link"))
    return buttons


def _favorite_links(payload: Mapping[str, Any], base: str, labels: Mapping[str, str]) -> list[DiscordButton]:
    """The profile of the only player, and their broadcast. The slug is the site's own (``getPlayerSlug``)."""
    links: list[DiscordButton] = []
    if payload["count"] == 1:
        slug = quote(payload["player_names"][0].replace("#", "-", 1), safe="")
        links.append(DiscordLinkButton(label=labels["profile"], url=f"{base}/users/{slug}", emoji="link"))
    if channel := payload.get("channel"):
        links.append(DiscordLinkButton(label="Twitch", url=f"https://www.twitch.tv/{quote(channel)}", emoji="live"))
    return links


def _og_image_url(kind: str, payload: Mapping[str, Any], base: str) -> str | None:
    """The site's OpenGraph picture of what the card is about, shown inside the Discord message itself.

    ``v=`` is the payload's own digest: Discord caches a media URL for good,
    so a new opponent or a new time has to arrive as a new URL. The frontend
    routes ignore it -- it is a cache buster, not an argument.
    """
    encounter_id, tournament_id = payload.get("encounter_id"), payload.get("tournament_id")
    players = ",".join(str(player_id) for player_id in payload.get("player_ids") or ())
    if kind in _MATCH_KINDS and isinstance(encounter_id, int):
        url = f"{base}/encounters/{encounter_id}/og?"
    elif kind == "favorite.playing" and isinstance(encounter_id, int):
        url = f"{base}/encounters/{encounter_id}/og?star={players}&"
    elif kind in _FAVORITE_KINDS:
        url = f"{base}/tournaments/{tournament_id}/og/favorites?players={players}&event={kind.partition('.')[2]}&"
    elif kind in ("tournament.tomorrow", "tournament.finished"):
        url = f"{base}/tournaments/{tournament_id}/og?"
    else:
        return None
    snapshot = json.dumps(dict(payload), sort_keys=True, default=str)
    return f"{url}v={hashlib.sha1(snapshot.encode(), usedforsecurity=False).hexdigest()[:12]}"


def render_discord(
    kind: str,
    payload: Mapping[str, Any],
    *,
    locale: str,
    site_url: str,
    workspace_name: str | None = None,
    look: DisciplineLook | None = None,
    name_game: bool = False,
    image_url: str | None = None,
    personal: bool = False,
    public: bool = True,
    notification_id: int | None = None,
) -> DiscordCard:
    """The card for one notification, in ``locale``.

    ``workspace_name`` is the organizer line above the heading, which also says
    the game with ``name_game`` (a workspace that runs several). ``look`` is
    that game: its words for a roster slot. ``image_url`` is the picture beside
    the heading (tournament logo, else workspace icon), and ``personal`` marks a
    DM: it adds the small button that opens its reader's way to switch Discord
    DMs off -- a channel post has no single reader. Without ``public`` (the
    tournament or its community is hidden) there is no calendar button: a
    calendar app has no login, so that feed answers it 404. ``notification_id``
    is the inbox row behind a DM, for a link that has to name it.

    An unknown locale falls back to ``ru`` (the platform default) rather than
    failing a delivery over a settings value; an unknown *kind* raises, because
    silently posting nothing would hide a missing template forever.
    """
    locale = locale if locale in TEMPLATES else "ru"
    template = TEMPLATES[locale].get(kind)
    if template is None:
        raise ValueError(f"no Discord template for notification kind {kind!r}")

    heading, sentence, detail_lines = template
    badge = _HEADING_EMOJI[kind]
    if (kind == "encounter.scheduled" and not payload.get("scheduled_at")) or (
        kind == "encounter.soon" and payload.get("delayed")
    ):
        heading = _NEXT_MATCH_HEADINGS[locale]
    if kind == "predictions.opened" and payload.get("playoff"):
        heading, sentence = _PLAYOFF_PREDICTIONS[locale]
    asked = kind == "registration.invite" and payload.get("asked")
    if asked:
        detail_lines = (*detail_lines[:-1], _ASKED_FOR_NEWS[locale])
    if kind == "team_invite.answered":
        answer = str(payload.get("answer"))
        badge = _ANSWER_EMOJI.get(answer, badge)
        color = _ANSWER_COLORS.get(answer, BLUE)
    else:
        color = _COLORS[kind]
    look = look or DisciplineLook.of("")
    fields = _fields(kind, payload, locale, look)

    text = f"### {emoji(badge)} {heading.format_map(fields)}\n{sentence.format_map(fields)}".rstrip()
    whose = [name.strip() for name in (workspace_name or "", look.name if name_game else "")]
    if any(whose):
        text = f"-# {' · '.join(_escape(_clip(name, _NAME_LIMIT)) for name in whose if name)}\n{text}"

    # A detail line needs every value it names: an absent ``closes_at`` or an
    # empty ``reason`` drops the line, and the sentence still stands on its own.
    # The sentence itself is strict -- a KeyError there is a template bug.
    details = [
        line.format_map(fields) for line in detail_lines if all(fields.get(name) for name in _PLACEHOLDER.findall(line))
    ]

    base = site_url.rstrip("/")
    labels = _LINK_LABELS[locale]
    actions = _ACTION_LABELS[locale]
    onward: list[DiscordButton]
    if kind in _MATCH_KINDS:
        onward = _scheduled_links(payload, base, labels, personal=personal)
    else:
        onward = []
        path = deep_link_path(kind, payload, notification_id=notification_id)
        if path is not None:
            onward.append(DiscordLinkButton(label=labels[_destination(kind)], url=f"{base}{path}", emoji="link"))
        if kind == "tournament.tomorrow" and public:
            onward.append(DiscordLinkButton(label=labels["calendar"], url=f"{base}{path}/calendar.ics", emoji="clock"))
        if kind in _FAVORITE_KINDS:
            onward += _favorite_links(payload, base, labels)
        if kind == "registration.invite" and not asked:
            onward.append(
                DiscordActionButton(
                    label=actions["notifications.mute_workspace"],
                    action="notifications.mute_workspace",
                    target=str(payload["workspace_id"]),
                    emoji=_ACTION_EMOJI["notifications.mute_workspace"],
                )
            )
    if personal:
        onward.append(
            DiscordActionButton(
                label=actions["notifications.menu"],
                action="notifications.menu",
                target="all",
                emoji=_ACTION_EMOJI["notifications.menu"],
            )
        )

    return DiscordCard(
        accent_color=color,
        text=text,
        details="\n".join(details) or None,
        # Discord only fetches absolute http(s) media; anything else is a 400.
        thumbnail_url=image_url if image_url and image_url.startswith(("https://", "http://")) else None,
        # The branding thumbnail is beside the text; this is the card's subject.
        image_url=_og_image_url(kind, payload, base),
        # Answers in the card; where to read more and how to stop hearing it under it.
        answers=_action_row(kind, payload, actions),
        rows=[onward] if onward else [],
    )
