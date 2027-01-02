"""Notification cards: what a template says, and how :func:`src.render.render` dresses a notification row.

Two halves. The template half needs no database at all -- ``render_discord`` is
a pure function over a payload snapshot -- and pins the three things a
template can silently get wrong: a kind with no translation, a team name that
italicises the rest of the line, and a link that points somewhere the inbox
does not. The row half runs against an in-memory SQLite engine behind a
sync-``Session`` shim, because what it adds is read from tables: the
workspace's locale, its name and icon, the tournament's logo.
"""

from __future__ import annotations

import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest import IsolatedAsyncioTestCase, TestCase

import sqlalchemy as sa
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

# See test_member_roles_rpc.py: importing `src.*` pulls in the service Settings,
# which needs the env block conftest.py installs.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shared import models  # noqa: E402
from shared.models.platform.notification import NotificationWorkspaceConfig  # noqa: E402
from shared.services.notifications import NOTIFICATION_KINDS  # noqa: E402
from shared.testing import install_postgres_type_shims  # noqa: E402
from src.discipline_look import DisciplineLook  # noqa: E402
from src.render import Rendered, render  # noqa: E402
from src.render.card import DiscordCard  # noqa: E402
from src.render.notifications import DELIVERABLE_KINDS, TEMPLATES, deep_link_path, render_discord  # noqa: E402
from src.ui import EMOJI, SHORTCODE, emoji  # noqa: E402

install_postgres_type_shims()

SITE = "https://owt.example"
WORKSPACE = 7

DEADLINE = "2026-09-25T18:00:00+00:00"
# 2026-09-25T18:00:00Z as Discord reads it.
DEADLINE_UNIX = int(datetime(2026, 9, 25, 18, 0, tzinfo=UTC).timestamp())

#: Both teams known; the hour is a separate question (``exclude_none`` leaves
#: ``scheduled_at`` out entirely when there is none).
SCHEDULED = {
    "encounter_id": 5,
    "tournament_id": 3,
    "tournament_name": "Cup",
    "team_names": ["A", "B"],
}


def _targets(card: DiscordCard) -> list[str]:
    """What the buttons under the card open or do, in order."""
    return [
        button.url if button.type == "link" else f"{button.action}:{button.target}"
        for row in card.rows
        for button in row
    ]


class RenderDiscordTests(TestCase):
    """The templates themselves -- no session, no broker."""

    def test_every_deliverable_kind_is_translated_in_both_locales(self) -> None:
        """A kind without a template is a notification that silently never sends.

        ``announcement.published`` (operator text already carries its own copy)
        and ``recap.ready`` / ``predictions.settled`` (bell only) never leave the app.
        """
        deliverable = set(NOTIFICATION_KINDS) - {"announcement.published", "recap.ready", "predictions.settled"}

        for locale in ("ru", "en"):
            self.assertEqual(set(TEMPLATES[locale]), deliverable, locale)

    def test_encounter_cards_name_every_seat_in_slot_order(self) -> None:
        """The payload's ``team_names`` is the list of every participation; a card
        reads it whole, however many seats the encounter has."""
        fixture = {**SCHEDULED, "team_names": ["A", "B", "C"], "scheduled_at": DEADLINE}

        scheduled = render_discord("encounter.scheduled", fixture, locale="en", site_url=SITE)
        self.assertIn("**A** vs **B** vs **C** in **Cup**.", scheduled.text)
        ru = render_discord("encounter.scheduled", fixture, locale="ru", site_url=SITE)
        self.assertIn("**A** — **B** — **C** на **Cup**.", ru.text)

        dispute = render_discord("encounter.dispute_review", {**fixture, "position": 0}, locale="en", site_url=SITE)
        self.assertIn("**A**, **B** and **C** reported different scores.", dispute.text)
        pair = render_discord(
            "encounter.dispute_review",
            {**fixture, "team_names": ["A*", "B"], "position": 0},
            locale="ru",
            site_url=SITE,
        )
        # Names are user text: escaped, never able to open markdown of their own.
        self.assertIn("Капитаны **A\\*** и **B** разошлись в счёте.", pair.text)

    def test_every_card_names_emoji_the_bot_knows(self) -> None:
        """A heading and every button name an emoji out of ``EMOJI``.

        discord-service swaps a ``:owt_<name>:`` shortcode for the uploaded
        application emoji; a name that is not in the set reaches the reader as
        that literal text, inside a message nobody can edit afterwards. The
        words have to stand on their own too -- a button needs a label even when
        the emoji resolves, and a heading stripped of its badge is still the
        sentence the inbox shows.
        """
        payload = {
            "tournament_id": 3,
            "tournament_name": "Cup",
            "team_id": 1,
            "team_name": "T",
            "invite_id": 42,
            "responder_name": "R",
            "answer": "accepted",
            "slot_code": "tank",
            "is_substitute": False,
            "encounter_id": 5,
            "position": 1,
            "reason": "no show",
            "closes_at": DEADLINE,
            "scheduled_at": DEADLINE,
            "team_names": ["A", "B"],
            "custom_game_id": 12,
            "mix_name": "Friday",
            "lobby": "B",
            "player_ids": [11],
            "player_names": ["Ana#1234"],
            "count": 1,
            "channel": "ana",
            "champion": "T",
            "missing": 1,
            "maps": ["Ilios"],
            "workspace_id": 7,
            "workspace_name": "Org",
            "workspace_slug": "org",
            "owner_name": "R",
            "player_id": 11,
            "player_name": "Nova",
            "other_player_id": 12,
            "other_player_name": "Nova#2145",
            "battle_tag": "Nova#2145",
            "tournaments": 24,
            "confirmed_by_both": True,
            "auth_user_id": 21,
            "other_auth_user_id": 22,
        }

        for locale in ("ru", "en"):
            for kind in sorted(DELIVERABLE_KINDS):
                # ``personal`` is the widest card: every button this kind has.
                card = render_discord(kind, payload, locale=locale, site_url=SITE, personal=True)
                badge, *rest = [match[1] for match in SHORTCODE.finditer(card.text)]
                heading = card.text.splitlines()[0]

                self.assertEqual(rest, [], (kind, locale))
                self.assertIn(badge, EMOJI, (kind, locale))
                self.assertTrue(heading.startswith(f"### {emoji(badge)} "), (kind, locale))
                self.assertTrue(heading.removeprefix(f"### {emoji(badge)} ").strip(), (kind, locale))
                for button in [*card.answers, *(b for row in card.rows for b in row)]:
                    self.assertIn(button.emoji, EMOJI, (kind, locale, button.label))
                    self.assertTrue(button.label.strip(), (kind, locale, button.emoji))

    def test_user_written_text_cannot_style_the_message(self) -> None:
        """Team, tournament and workspace names and rejection reasons are typed
        by people, and a card is markdown end to end.

        A masked link is the dangerous one: unescaped, it becomes a clickable
        ``Claim prize`` inside the platform's own DM. ``#`` would make a
        headline, ``<@id>`` a mention, ``*`` italicise the rest of the line.
        """
        card = render_discord(
            "team.rejected",
            {
                "team_id": 1,
                "team_name": "[Claim prize](https://evil.example)",
                "tournament_id": 3,
                "tournament_name": "# Cup <@1>",
                "reason": "_no show_",
            },
            locale="ru",
            site_url=SITE,
            workspace_name="*Org*",
        )

        self.assertIn(r"\[Claim prize\](https://evil.example)", card.text)
        self.assertIn(r"\# Cup \<@1\>", card.text)
        self.assertIn(r"-# \*Org\*", card.text)
        self.assertIn(r"\_no show\_", card.details)

    def test_no_reason_is_too_long_for_one_message(self) -> None:
        # Discord answers 400 past 4000 characters of card text, which would
        # park the command in the DLQ instead of sending it.
        card = render_discord(
            "team.rejected",
            {
                "team_id": 1,
                "team_name": "*" * 400,
                "tournament_id": 3,
                "tournament_name": "_" * 400,
                "reason": "*" * 5000,
            },
            locale="en",
            site_url=SITE,
            workspace_name="#" * 400,
        )

        self.assertLessEqual(len(card.text) + len(card.details or ""), 4000)
        self.assertTrue(card.details.endswith("…"))

    def test_the_card_wears_the_colour_of_its_news(self) -> None:
        """Same palette as the inbox: an approval must not look like a rejection."""
        payload = {"tournament_id": 3, "tournament_name": "Cup", "registration_id": 1}
        approved = render_discord("registration.approved", payload, locale="ru", site_url=SITE)
        rejected = render_discord("registration.rejected", payload, locale="ru", site_url=SITE)
        answer = {"team_id": 1, "team_name": "T", "invite_id": 1, "responder_name": "R"}
        accepted = render_discord("team_invite.answered", {**answer, "answer": "accepted"}, locale="ru", site_url=SITE)
        declined = render_discord("team_invite.answered", {**answer, "answer": "declined"}, locale="ru", site_url=SITE)

        self.assertEqual(approved.accent_color, accepted.accent_color)
        self.assertEqual(rejected.accent_color, declined.accent_color)
        self.assertNotEqual(approved.accent_color, rejected.accent_color)

    def test_times_are_rendered_in_the_readers_timezone(self) -> None:
        """``<t:UNIX:F> (<t:UNIX:R>)`` -- Discord localises it per reader."""
        card = render_discord(
            "encounter.scheduled",
            {
                "encounter_id": 5,
                "tournament_id": 3,
                "tournament_name": "Cup",
                "team_names": ["A", "B"],
                "scheduled_at": DEADLINE,
            },
            locale="en",
            site_url=SITE,
        )

        self.assertIn(f"<t:{DEADLINE_UNIX}:F> (<t:{DEADLINE_UNIX}:R>)", card.details)

    def test_a_missing_optional_field_drops_its_line(self) -> None:
        """``closes_at`` is absent from the snapshot when the phase has no end,
        and an organizer may reject a team without writing a reason."""
        payload = {"tournament_id": 3, "tournament_name": "Cup"}
        team = {"team_id": 1, "team_name": "T", **payload}

        open_ended = render_discord("check_in.opened", payload, locale="ru", site_url=SITE)
        with_deadline = render_discord(
            "check_in.opened", {**payload, "closes_at": DEADLINE}, locale="ru", site_url=SITE
        )
        no_reason = render_discord("team.rejected", {**team, "reason": ""}, locale="ru", site_url=SITE)

        self.assertIsNone(open_ended.details)
        self.assertIn(f"<t:{DEADLINE_UNIX}:F>", with_deadline.details)
        self.assertIsNone(no_reason.details)

    def test_an_entry_sent_back_says_why_when_the_organizer_did(self) -> None:
        payload = {"tournament_id": 3, "tournament_name": "Cup", "registration_id": 1}
        for kind in ("registration.rejected", "registration.incomplete"):
            for locale, line in (("ru", "**Причина:** No \\*rank\\*"), ("en", "**Reason:** No \\*rank\\*")):
                given = render_discord(kind, {**payload, "reason": "No *rank*"}, locale=locale, site_url=SITE)
                self.assertEqual(line, given.details)
                self.assertIsNone(render_discord(kind, payload, locale=locale, site_url=SITE).details)

    def test_an_announcement_names_the_registration_node_when_it_has_one(self) -> None:
        """Several intakes can run in one tournament ("Day 3"); the card says which one opened."""
        payload = {"tournament_id": 3, "tournament_name": "Cup"}

        for kind in ("registration.opened", "check_in.opened"):
            named = render_discord(kind, {**payload, "node_name": "Day 3"}, locale="en", site_url=SITE)
            self.assertIn("**Intake:** Day 3", named.details, kind)
            self.assertIsNone(render_discord(kind, payload, locale="en", site_url=SITE).details, kind)

    def test_an_invite_names_its_slot_in_the_games_words_and_no_slot_where_there_is_one_role(self) -> None:
        """A LoL captain invites a jungler, not a ``jungle``; Deadlock has one role, so all an invite can add is that
        the seat is a substitute's."""
        invite = {"team_id": 1, "team_name": "T", "tournament_id": 3, "tournament_name": "Cup", "invite_id": 42}

        def details(game: str, slot_code: str, locale: str = "ru", *, substitute: bool = False) -> str | None:
            payload = {**invite, "slot_code": slot_code, "is_substitute": substitute}
            look = DisciplineLook.of(game)
            return render_discord("team_invite.received", payload, locale=locale, site_url=SITE, look=look).details

        self.assertEqual(details("overwatch", "tank"), "**Слот:** Танк")
        self.assertEqual(details("lol", "jungle", substitute=True), "**Слот:** Лес (замена)")
        self.assertEqual(details("marvel_rivals", "vanguard", "en"), "**Slot:** Vanguard")
        self.assertEqual(details("lol", "flex"), "**Слот:** Флекс")
        self.assertIsNone(details("deadlock", "agent"))
        self.assertEqual(details("deadlock", "agent", substitute=True), "**Слот:** замена")

    def test_the_predictions_post_names_the_tournament_and_its_teams(self) -> None:
        payload = {"tournament_id": 3, "tournament_name": "Cup", "teams": 8}
        for locale, line in (("ru", "**Команд:** 8"), ("en", "**Teams:** 8")):
            card = render_discord("predictions.opened", payload, locale=locale, site_url=SITE)
            self.assertIn("**Cup**", card.text)
            self.assertEqual(line, card.details)
            playoff = render_discord("predictions.opened", {**payload, "playoff": True}, locale=locale, site_url=SITE)
            self.assertIn(
                {"ru": "Участники плей-офф **Cup** известны", "en": "playoff teams of **Cup**"}[locale], playoff.text
            )
            self.assertEqual(line, playoff.details)

    def test_the_finish_post_names_the_champion_and_what_it_knows(self) -> None:
        bare = {"tournament_id": 3, "tournament_name": "Cup", "champion": "A*"}
        full = {**bare, "runner_up": "[B](https://evil)", "score": "3:2", "mvp": "Zed_", "mvp_place": 2.5}

        ru = render_discord("tournament.finished", full, locale="ru", site_url=SITE)
        self.assertIn("Турнир завершён\n**Cup**\nЧемпион — **A\\***.", ru.text)
        self.assertEqual(
            "В финале 3:2 против **\\[B\\](https://evil)**.\nMVP — **Zed\\_**, среднее место по импакту 2,50",
            ru.details,
        )
        self.assertRegex(ru.image_url, rf"^{SITE}/tournaments/3/og\?v=[0-9a-f]{{12}}$")
        en = render_discord("tournament.finished", full, locale="en", site_url=SITE)
        self.assertIn("average impact place 2.50", en.details)

        self.assertIsNone(render_discord("tournament.finished", bare, locale="ru", site_url=SITE).details)

    def test_the_finish_post_names_the_series_that_turned_the_tournament(self) -> None:
        payload = {
            "tournament_id": 3,
            "tournament_name": "Cup",
            "champion": "A",
            "turning_team": "B_",
            "turning_opponent": "C",
            "turning_score": "2:1",
        }

        def details(locale: str, before: float, after: float) -> str | None:
            chances = {"turning_before": before, "turning_after": after}
            return render_discord("tournament.finished", payload | chances, locale=locale, site_url=SITE).details

        self.assertEqual(
            "Турнир переломил матч **B\\_** 2:1 **C**: шанс **B\\_** на титул вырос с 13\u00a0% до 51\u00a0%.",
            details("ru", 0.125, 0.507),
        )
        self.assertEqual(
            "The turning point was **B\\_** 2:1 **C**: it raised the title chance of **B\\_** from <1% to >99%.",
            details("en", 0.0, 0.998),
        )
        self.assertIn("from 29% to 100%.", details("en", 0.285, 1.0) or "")

    def test_links_land_where_the_inbox_lands(self) -> None:
        """The paths are duplicated from ``lib/notifications/href.ts`` by hand.

        Pinned here so a drift is a failing test rather than a DM that opens
        a different screen than the bell did.
        """
        cases = {
            "team_invite.received": "/tournaments/3/participants",
            "registration.approved": "/tournaments/3/participants",
            "registration.rejected": "/tournaments/3/participants",
            "registration.incomplete": "/tournaments/3/participants",
            "tournament.reserve": "/tournaments/3",
            "team.kicked": "/tournaments/3/participants",
            "team.rejected": "/tournaments/3/participants",
            "team.disbanded": "/tournaments/3/participants",
            "encounter.report_disputed": "/tournaments/3/pregame/5",
            "encounter.dispute_review": "/tournaments/3/pregame/5",
            "encounter.scheduled": "/tournaments/3/pregame/5",
            "encounter.soon": "/tournaments/3/pregame/5",
            "encounter.logs_missing": "/tournaments/3/pregame/5",
            "tournament.tomorrow": "/tournaments/3",
            "check_in.closing": "/tournaments/3",
            "encounter.on_air": "/tournaments/3/pregame/5",
            "registration.opened": "/tournaments/3",
            "registration.invite": "/tournaments/3",
            "check_in.opened": "/tournaments/3",
            "predictions.opened": "/tournaments/3",
            "tournament.finished": "/tournaments/3",
            "team_invite.answered": None,
            "workspace.created": "/admin/workspaces/7",
            "profile.merge_requested": "/admin/people/11",
        }
        payload = {
            "tournament_id": 3,
            "encounter_id": 5,
            "workspace_id": 7,
            "player_id": 11,
            "other_player_id": 12,
        }

        for kind, expected in cases.items():
            self.assertEqual(deep_link_path(kind, payload), expected, kind)
        # The merge dialog needs the request itself, which only its inbox row's id names.
        self.assertEqual(
            deep_link_path("profile.merge_requested", payload, notification_id=77),
            "/admin/people/11?merge=12&request=77",
        )

    def test_an_invite_names_the_community_and_offers_the_sign_up_and_the_way_out(self) -> None:
        """The names come from the payload, so the card reads the same once the community is deleted."""
        payload = {"tournament_id": 3, "tournament_name": "Cup_1", "workspace_id": 7, "workspace_name": "*Org*"}
        for locale in ("ru", "en"):
            with self.subTest(locale):

                def card(kind: str = "registration.invite", locale: str = locale, **values: object) -> DiscordCard:
                    return render_discord(kind, values, locale=locale, site_url=SITE, personal=True)

                full = card(**payload, node_name="Day 3", closes_at=DEADLINE)
                self.assertIn("**Cup\\_1**", full.text)
                for fact in ("Day 3", f"<t:{DEADLINE_UNIX}:F>", "\\*Org\\*"):
                    self.assertIn(fact, full.details)
                self.assertEqual(
                    [f"{SITE}/tournaments/3", "notifications.mute_workspace:7", "notifications.menu:all"],
                    _targets(full),
                )

                # One intake that never closes: only why it came is left under the news.
                bare = card(**payload)
                self.assertNotIn("<t:", bare.details)
                self.assertEqual(1, len(bare.details.splitlines()))

                # Somebody who asked never played there, and has one switch for every community.
                asked = card(**payload, asked=True, node_name="Day 3")
                self.assertIn("Day 3", asked.details)
                self.assertIn({"ru": "вы просили сообщать", "en": "You asked us"}[locale], asked.details)
                self.assertNotRegex(asked.details, r"вы играли|you played|Org")
                self.assertEqual([f"{SITE}/tournaments/3", "notifications.menu:all"], _targets(asked))

                # The kind next to it, as the channel posts and old rows carry it: no community, so nothing to mute.
                old = card("registration.opened", tournament_id=3, tournament_name="Cup")
                self.assertIsNone(old.details)
                self.assertEqual([f"{SITE}/tournaments/3", "notifications.menu:all"], _targets(old))

    def test_a_new_community_is_named_with_its_owner_and_opens_in_the_admin(self) -> None:
        payload = {"workspace_id": 7, "workspace_name": "*Org*", "workspace_slug": "org-1", "owner_name": "kate_"}
        for locale in ("ru", "en"):
            card = render_discord("workspace.created", payload, locale=locale, site_url=SITE, personal=True)

            self.assertIn("\\*Org\\*", card.text)
            self.assertIn("org\\-1", card.details)
            self.assertIn("kate\\_", card.details)
            self.assertEqual([f"{SITE}/admin/workspaces/7", "notifications.menu:all"], _targets(card))

    def test_a_duplicate_profile_is_asked_about_on_the_site(self) -> None:
        payload = {"player_id": 12, "player_name": "Nova_", "battle_tag": "Nova_#2145", "tournaments": 24}
        for locale in ("ru", "en"):
            card = render_discord(
                "profile.duplicate",
                {**payload, "last_played": "2025-03-01"},
                locale=locale,
                site_url=SITE,
                personal=True,
            )

            self.assertIn("**Nova\\_\\#2145**", card.text)
            self.assertIn("24", card.details)
            self.assertIn({"ru": "только если профиль ваш", "en": "only if that profile is yours"}[locale], card.text)
            self.assertIn("Nova\\_", card.details)
            self.assertIn({"ru": "1 марта 2025", "en": "March 1, 2025"}[locale], card.details)
            self.assertEqual([], card.answers)
            self.assertEqual([f"{SITE}/?settings=profile", "notifications.menu:all"], _targets(card))

            undated = render_discord("profile.duplicate", payload, locale=locale, site_url=SITE, personal=True)
            self.assertEqual(2, len(undated.details.splitlines()))

    def test_a_merge_is_confirmed_on_the_site_and_the_superuser_reads_by_whom(self) -> None:
        asker = {"player_id": 11, "player_name": "Nova_", "battle_tag": "Nova#2145"}
        confirm = render_discord("profile.merge_confirm", asker, locale="ru", site_url=SITE, personal=True)
        self.assertIn("Nova\\_ просит объединить ваши профили", confirm.text)
        self.assertIn("**Nova\\#2145**", confirm.text)
        self.assertEqual([], confirm.answers)
        self.assertEqual([f"{SITE}/?settings=profile", "notifications.menu:all"], _targets(confirm))

        request = {**asker, "other_player_id": 12, "other_player_name": "Old", "auth_user_id": 21}
        for locale, both, one in (
            ("ru", "Подтверждено с обоих входов", "У второго профиля нет своего входа"),
            ("en", "Confirmed from both sign-ins", "The other profile has no sign-in of its own"),
        ):
            for confirmed, expected in ((True, both), (False, one)):
                card = render_discord(
                    "profile.merge_requested",
                    {**request, "confirmed_by_both": confirmed},
                    locale=locale,
                    site_url=SITE,
                )
                self.assertEqual(expected, card.details.splitlines()[-1])

    def test_a_mix_captains_dm_links_the_lobby_room(self) -> None:
        """R3-3: one sentence for the captain and one button, the lobby's own room -- the inbox's href."""
        payload = {"custom_game_id": 12, "mix_name": "Friday *mix*", "lobby": "B"}

        ban_ru = render_discord("mix.ban_room_opened", payload, locale="ru", site_url=SITE, personal=True)
        draft_en = render_discord("mix.draft_started", payload, locale="en", site_url=SITE)

        self.assertIn("Вы капитан в лобби B микса **Friday \\*mix\\***: открыта комната пик-бана.", ban_ru.text)
        self.assertIn(
            "You captain lobby B of **Friday \\*mix\\***: the draft has started — pick on your turn.", draft_en.text
        )
        self.assertEqual(
            [("Комната лобби", f"{SITE}/balancer/mix/12/lobby/B")],
            [(button.label, button.url) for button in ban_ru.rows[-1] if button.type == "link"],
        )
        self.assertEqual("/balancer/mix/12/lobby/B", deep_link_path("mix.draft_started", payload))
        for broken in ({"custom_game_id": 12, "lobby": "AB"}, {"lobby": "B"}, {"custom_game_id": 12}):
            self.assertIsNone(deep_link_path("mix.ban_room_opened", broken), broken)

    def test_a_mix_reminder_shows_the_readers_own_time_and_opens_the_mix(self) -> None:
        payload = {"custom_game_id": 12, "mix_name": "Friday *mix*", "scheduled_at": DEADLINE}

        ru = render_discord("mix.soon", payload, locale="ru", site_url=SITE, personal=True)
        en = render_discord("mix.soon", payload, locale="en", site_url=SITE)

        self.assertIn("Микс **Friday \\*mix\\*** скоро начнётся, вы в составе.", ru.text)
        self.assertIn("**Friday \\*mix\\*** starts soon, and you are in it.", en.text)
        self.assertEqual(f"**Начало:** <t:{DEADLINE_UNIX}:F> (<t:{DEADLINE_UNIX}:R>)", ru.details)
        self.assertEqual(
            [("Открыть микс", f"{SITE}/balancer/mix/12")],
            [(button.label, button.url) for button in ru.rows[-1] if button.type == "link"],
        )
        for broken in ({}, {"custom_game_id": "12"}):
            self.assertIsNone(deep_link_path("mix.soon", broken), broken)

    def test_links_are_absolute_and_only_a_dm_offers_the_way_out(self) -> None:
        """A channel post has no single reader whose DMs could be switched off."""
        payload = {"tournament_id": 3, "tournament_name": "Cup"}

        post = render_discord("check_in.opened", payload, locale="en", site_url=f"{SITE}/")
        dm = render_discord("check_in.opened", payload, locale="en", site_url=SITE, personal=True)

        post_onward, dm_onward = post.rows[-1], dm.rows[-1]
        self.assertEqual([button.url for button in post_onward], [f"{SITE}/tournaments/3"])
        link, menu = dm_onward
        self.assertEqual(link.url, f"{SITE}/tournaments/3")
        # Only a trigger: the switch itself is shown to the reader alone, by the bot.
        self.assertEqual((menu.action, menu.target), ("notifications.menu", "all"))

    def test_one_click_answers_name_the_object_they_act_on(self) -> None:
        """The bot answers a button with ``owt:<action>:<target>``; a wrong target
        is an invite accepted on the wrong team or a check-in to another event."""
        invite = render_discord(
            "team_invite.received",
            {
                "team_id": 1,
                "team_name": "T",
                "tournament_id": 3,
                "tournament_name": "Cup",
                "slot_code": "tank",
                "is_substitute": False,
                "invite_id": 42,
            },
            locale="ru",
            site_url=SITE,
        )
        check_in = render_discord(
            "check_in.opened",
            {"tournament_id": 3, "tournament_name": "Cup", "registration_node_id": 7},
            locale="ru",
            site_url=SITE,
        )
        no_node = render_discord(
            "check_in.opened", {"tournament_id": 3, "tournament_name": "Cup"}, locale="ru", site_url=SITE
        )
        opened = render_discord(
            "registration.opened", {"tournament_id": 3, "tournament_name": "Cup"}, locale="ru", site_url=SITE
        )

        self.assertEqual(
            [(b.action, b.target) for b in invite.answers], [("invite.accept", "42"), ("invite.decline", "42")]
        )
        # The entry routes need the registration node too: ``<tournament>-<node>``.
        self.assertEqual(
            [(b.action, b.target) for b in check_in.answers], [("check_in", "3-7"), ("registration.view", "3-7")]
        )
        # A button that cannot name its node would only fail on click.
        self.assertEqual(no_node.answers, [])
        # Registering needs the form: that card only links to it.
        self.assertEqual(opened.answers, [])
        self.assertEqual([b.type for row in opened.rows for b in row], ["link"])

    def test_only_an_absolute_image_becomes_the_thumbnail(self) -> None:
        """Discord fetches the thumbnail itself; a site-relative path is a 400."""
        payload = {"tournament_id": 3, "tournament_name": "Cup"}

        remote = render_discord("check_in.opened", payload, locale="en", site_url=SITE, image_url="https://cdn/x.png")
        relative = render_discord("check_in.opened", payload, locale="en", site_url=SITE, image_url="/x.png")

        self.assertEqual(remote.thumbnail_url, "https://cdn/x.png")
        self.assertIsNone(relative.thumbnail_url)

    def test_a_match_with_no_time_yet_is_still_worth_a_card(self) -> None:
        """Both teams are known the moment the bracket advances; the hour often
        is not. The card announces the match, and drops the empty time line."""
        tbd = render_discord("encounter.scheduled", SCHEDULED, locale="ru", site_url=SITE)
        timed = render_discord(
            "encounter.scheduled", {**SCHEDULED, "scheduled_at": DEADLINE}, locale="ru", site_url=SITE
        )

        self.assertIn(f"### {emoji('vs')} Следующий матч", tbd.text)
        self.assertIsNone(tbd.details)
        self.assertIn(f"### {emoji('vs')} Матч назначен", timed.text)
        self.assertIn(f"<t:{DEADLINE_UNIX}:F>", timed.details)

    def test_the_match_card_leads_with_what_its_reader_can_do(self) -> None:
        """A DM's reader plays the match: the room comes first, named after what
        waits there. A channel post is read by everyone, so it leads with the
        public page and only shows the room when there is a pick-ban to enter."""
        pick_ban = {**SCHEDULED, "pick_ban": True}
        room, match = f"{SITE}/tournaments/3/pregame/5", f"{SITE}/encounters/5"

        dm = render_discord("encounter.scheduled", SCHEDULED, locale="ru", site_url=SITE, personal=True)
        dm_pick_ban = render_discord("encounter.scheduled", pick_ban, locale="en", site_url=SITE, personal=True)
        post = render_discord("encounter.scheduled", SCHEDULED, locale="ru", site_url=SITE)
        post_pick_ban = render_discord("encounter.scheduled", pick_ban, locale="en", site_url=SITE)

        self.assertEqual(
            [(b.label, getattr(b, "url", b.type)) for b in dm.rows[-1]],
            [("Комната матча", room), ("Матч", match), ("Уведомления", "action")],
        )
        self.assertEqual(
            [(b.label, getattr(b, "url", b.type)) for b in dm_pick_ban.rows[-1]],
            [("Pick-ban", room), ("Match", match), ("Notifications", "action")],
        )
        self.assertEqual([(b.label, b.url) for b in post.rows[-1]], [("Матч", match)])
        self.assertEqual([(b.label, b.url) for b in post_pick_ban.rows[-1]], [("Match", match), ("Pick-ban", room)])

    def test_an_on_air_dm_asks_the_teams_to_wait_and_links_the_room(self) -> None:
        card = render_discord("encounter.on_air", SCHEDULED, locale="ru", site_url=SITE, personal=True)

        self.assertIn("**A** — **B** на **Cup**. Дождитесь кастера в лобби, потом начинайте карту.", card.text)
        self.assertEqual(card.rows[-1][0].url, f"{SITE}/tournaments/3/pregame/5")

    def test_the_match_card_carries_its_own_opengraph_image(self) -> None:
        """``?v=`` busts Discord's per-URL media cache: the same payload has to
        keep the same URL, a new opponent or a new time a different one."""
        card = render_discord("encounter.scheduled", SCHEDULED, locale="ru", site_url=f"{SITE}/")
        again = render_discord("encounter.scheduled", dict(reversed(SCHEDULED.items())), locale="en", site_url=SITE)
        timed = render_discord(
            "encounter.scheduled", {**SCHEDULED, "scheduled_at": DEADLINE}, locale="ru", site_url=SITE
        )
        other = render_discord(
            "check_in.opened", {"tournament_id": 3, "tournament_name": "Cup"}, locale="ru", site_url=SITE
        )

        self.assertRegex(card.image_url, rf"^{SITE}/encounters/5/og\?v=[0-9a-f]{{12}}$")
        self.assertEqual(card.image_url, again.image_url)
        self.assertNotEqual(card.image_url, timed.image_url)
        self.assertIsNone(other.image_url)

    def test_the_reminders_carry_what_their_reader_does_next(self) -> None:
        cup = {"tournament_id": 3, "tournament_name": "Cup"}
        tomorrow = render_discord("tournament.tomorrow", cup, locale="ru", site_url=SITE, personal=True)
        self.assertIn(f"### {emoji('clock')} Завтра турнир\n**Cup** начинается завтра.", tomorrow.text)
        self.assertEqual(
            [
                ("Открыть турнир", f"{SITE}/tournaments/3"),
                ("В календарь", f"{SITE}/tournaments/3/calendar.ics"),
                ("Уведомления", "action"),
            ],
            [(b.label, getattr(b, "url", b.type)) for b in tomorrow.rows[-1]],
        )
        self.assertRegex(tomorrow.image_url, rf"^{SITE}/tournaments/3/og\?v=[0-9a-f]{{12}}$")

        closing = render_discord(
            "check_in.closing",
            {**cup, "registration_node_id": 7, "closes_at": DEADLINE},
            locale="ru",
            site_url=SITE,
            personal=True,
        )
        self.assertIn("Чек-ин скоро закроется", closing.text)
        self.assertIn(f"<t:{DEADLINE_UNIX}:R>", closing.details)
        self.assertEqual(
            [("check_in", "3-7"), ("registration.view", "3-7")], [(b.action, b.target) for b in closing.answers]
        )

    def test_a_match_about_to_start_promises_fifteen_minutes_only_when_it_is_on_time(self) -> None:
        soon = {**SCHEDULED, "scheduled_at": DEADLINE, "pick_ban": True, "delayed": False}
        on_time = render_discord("encounter.soon", soon, locale="ru", site_url=SITE, personal=True)
        delayed = render_discord("encounter.soon", {**soon, "delayed": True}, locale="ru", site_url=SITE, personal=True)
        scheduled = render_discord("encounter.scheduled", soon, locale="ru", site_url=SITE, personal=True)

        self.assertIn("Матч через 15 минут\n**A** — **B** на **Cup**.", on_time.text)
        self.assertIn("Следующий матч\n", delayed.text)
        self.assertEqual(scheduled.rows, on_time.rows)
        self.assertRegex(on_time.image_url, rf"^{SITE}/encounters/5/og\?v=[0-9a-f]{{12}}$")

    def test_missing_logs_name_the_maps_and_the_channel_to_send_them_to(self) -> None:
        def card(locale: str = "ru", **payload: Any) -> DiscordCard:
            body = {**SCHEDULED, **payload}
            return render_discord("encounter.logs_missing", body, locale=locale, site_url=SITE, personal=True)

        named = card(missing=2, maps=["King's Row", "Ilios"], log_channel_id="987654321098765432")
        self.assertIn("**A** — **B** на **Cup**. Нет логов карт: **King's Row**, **Ilios**.", named.text)
        # A mention only works unescaped.
        self.assertIn("в канал <#987654321098765432> или", named.details)
        self.assertEqual(named.rows[-1][0].url, f"{SITE}/tournaments/3/pregame/5")

        self.assertIn("**Ilios** и ещё 2.", card(missing=3, maps=["Ilios"]).text)
        counted = card("en", missing=3, maps=[])
        self.assertIn("Maps without a log: **3**.", counted.text)
        self.assertNotIn("<#", counted.details)
        self.assertIn("Upload the files in the match room", counted.details)

    def test_a_favourites_card_counts_its_players_in_the_readers_language(self) -> None:
        def text(kind: str, names: list[str], locale: str = "ru", **payload: Any) -> str:
            body = {"tournament_id": 3, "tournament_name": "Cup", "player_ids": list(range(1, len(names) + 1))}
            body |= {"player_names": names, "count": len(names), **payload}
            return render_discord(f"favorite.{kind}", body, locale=locale, site_url=SITE).text.split(": ", 1)[1]

        ten = [f"P{index}" for index in range(10)]
        cases = {
            (1, "ru"): "Ana играет на Cup",
            (2, "ru"): "2 избранных играют на Cup",
            (5, "ru"): "5 избранных играют на Cup",
            (11, "ru"): "11 избранных играют на Cup",
            (21, "ru"): "21 избранный играет на Cup",
            (111, "ru"): "111 избранных играют на Cup",
            (1, "en"): "Ana is playing at Cup",
            (21, "en"): "21 favourites are playing at Cup",
        }
        for (count, locale), heading in cases.items():
            names = ["Ana#1234"] if count == 1 else ten[:count]
            self.assertEqual(heading, text("playing", names, locale, count=count).split("\n")[0], (count, locale))

        # One player needs no list; several are named, up to ten, and the rest counted. A name is user text.
        self.assertNotIn("\n", text("playing", ["Ana#1234"]))
        self.assertTrue(text("registered", ["*A*#1", "B"]).endswith("\n**\\*A\\***, **B**"))
        self.assertTrue(text("registered", ten, count=12).endswith("**P9** и ещё 2"))
        self.assertEqual("Ana в призах на Cup\n1 место", text("placed", ["Ana#1234"], places=[1]))
        self.assertTrue(
            text("placed", ["A", "B"], "en", places=[1, 3]).endswith("**A** (1st place), **B** (3rd place)")
        )

    def test_a_favourites_card_links_its_players_and_shows_them(self) -> None:
        one = {
            "tournament_id": 3,
            "tournament_name": "Cup",
            "player_ids": [11],
            "player_names": ["Имя#12/3"],
            "count": 1,
        }
        two = {**one, "player_ids": [11, 12], "player_names": ["A#1", "B#2"], "count": 2}

        def card(kind: str, payload: dict[str, Any]) -> Any:
            return render_discord(kind, payload, locale="ru", site_url=SITE, personal=True)

        live = card("favorite.live", {**one, "channel": "ana_tv"})
        profile = f"{SITE}/users/%D0%98%D0%BC%D1%8F-12%2F3"
        self.assertEqual(
            [f"{SITE}/tournaments/3", profile, "https://www.twitch.tv/ana_tv", "action"],
            [getattr(b, "url", b.type) for b in live.rows[-1]],
        )
        self.assertEqual(
            [f"{SITE}/tournaments/3", "action"],
            [getattr(b, "url", b.type) for b in card("favorite.registered", two).rows[-1]],
        )
        for kind, payload, picture in (
            ("favorite.playing", {**two, "encounter_id": 5}, r"/encounters/5/og\?star=11,12&"),
            ("favorite.playing", two, r"/tournaments/3/og/favorites\?players=11,12&event=playing&"),
            ("favorite.live", one, r"/tournaments/3/og/favorites\?players=11&event=live&"),
            ("favorite.placed", one, r"/tournaments/3/og/favorites\?players=11&event=placed&"),
        ):
            self.assertRegex(card(kind, payload).image_url, rf"^{SITE}{picture}v=[0-9a-f]{{12}}$")


class _AsyncSessionShim:
    """Async facade over a synchronous ``Session`` -- no async SQLite driver."""

    def __init__(self, session: Session) -> None:
        self._session = session

    async def execute(self, statement: Any) -> Any:
        return self._session.execute(statement)


class RenderNotificationRowTests(IsolatedAsyncioTestCase):
    """The row half: locale and branding are read when the card is rendered, not snapshotted."""

    def setUp(self) -> None:
        engine = sa.create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        tables = (
            models.Workspace.__table__,
            models.Tournament.__table__,
            models.CustomGame.__table__,
            NotificationWorkspaceConfig.__table__,
        )
        with engine.begin() as conn:
            for schema in sorted({table.schema for table in tables if table.schema}):
                conn.exec_driver_sql(f"ATTACH DATABASE ':memory:' AS {schema}")
            for table in tables:
                table.create(conn)
        self.session = Session(engine)
        self.addCleanup(engine.dispose)
        self.addCleanup(self.session.close)
        self.session.execute(
            sa.insert(models.Workspace.__table__).values(
                id=WORKSPACE, slug="anak", name="Anak Series", icon_url="https://cdn.example/ws.png", is_hidden=False
            )
        )
        self.session.execute(
            sa.insert(models.Tournament.__table__).values(
                id=3, workspace_id=WORKSPACE, name="Cup", slug="cup", logo_url="https://cdn.example/cup.png"
            )
        )

    async def render(self, *, channel: str = "discord_dm", payload: Any = None, kind: str = "check_in.opened") -> Any:
        row = models.DiscordMessage(
            id=1,
            channel=channel,
            target="4242",
            subject="notification:1",
            slot="dm" if channel == "discord_dm" else "channel",
            kind=kind,
            status="pending",
            workspace_id=WORKSPACE,
            notification_id=77 if channel == "discord_dm" else None,
            payload_json={"tournament_id": 3, "tournament_name": "Cup"} if payload is None else payload,
        )
        return await render(_AsyncSessionShim(self.session), row, broker=None)

    async def test_a_dm_wears_the_organizers_current_branding_and_its_way_out(self) -> None:
        """The workspace name above the heading, the tournament logo beside it, and
        -- for its one reader -- the button that switches DMs off. Nothing pings."""
        rendered = await self.render()

        self.assertIsInstance(rendered, Rendered)
        self.assertTrue(rendered.card.text.startswith("-# Anak Series\n"))
        self.assertEqual(rendered.card.thumbnail_url, "https://cdn.example/cup.png")
        self.assertEqual(rendered.card.rows[-1][-1].action, "notifications.menu")
        self.assertIsNone(rendered.file)
        self.assertEqual(rendered.allowed_mentions.to_dict(), {"parse": []})

    async def test_a_channel_post_falls_back_to_the_workspace_icon_and_has_no_single_reader(self) -> None:
        self.session.execute(sa.update(models.Tournament.__table__).values(logo_url=None))

        rendered = await self.render(channel="discord_channel")

        self.assertEqual(rendered.card.thumbnail_url, "https://cdn.example/ws.png")
        self.assertNotIn("notifications.menu", [getattr(b, "action", None) for b in rendered.card.rows[-1]])

    async def test_the_card_speaks_the_workspace_locale_and_russian_without_one(self) -> None:
        russian = await self.render()
        self.session.add(NotificationWorkspaceConfig(workspace_id=WORKSPACE, locale="en", broadcast_kinds=[]))
        self.session.flush()
        english = await self.render()

        self.assertIn("Чек-ин открыт", russian.card.text)
        self.assertIn("Check-in opened", english.card.text)

    async def test_a_workspace_with_several_games_says_which_one_the_event_is_about(self) -> None:
        """Read off the tournament or the mix itself, so rows stored before this was said render the same way."""

        async def first_line(**row: Any) -> str:
            return (await self.render(**row)).card.text.splitlines()[0]

        mix = {"custom_game_id": 12, "mix_name": "Friday", "lobby": "A"}
        self.session.execute(sa.update(models.Tournament.__table__).values(discipline="lol"))
        self.session.execute(
            sa.insert(models.CustomGame.__table__).values(
                id=12, workspace_id=WORKSPACE, name="Friday", host_user_id=1, scoring_rule_id=1, discipline="deadlock"
            )
        )
        for enabled, tournament, lobby in (
            (["lol"], "-# Anak Series", "-# Anak Series · Deadlock"),
            (["overwatch", "lol"], "-# Anak Series · League of Legends", "-# Anak Series · Deadlock"),
        ):
            self.session.execute(sa.update(models.Workspace.__table__).values(disciplines_enabled=enabled))
            with self.subTest(enabled=enabled):
                self.assertEqual(await first_line(), tournament)
                self.assertEqual(await first_line(kind="mix.ban_room_opened", payload=mix), lobby)

    async def test_the_calendar_button_is_for_a_tournament_anybody_may_open(self) -> None:
        """A calendar app has no login, so a hidden tournament's feed is a 404 for its own players too."""

        async def labels() -> list[str]:
            return [button.label for button in (await self.render(kind="tournament.tomorrow")).card.rows[-1]]

        self.assertEqual(["Открыть турнир", "В календарь", "Уведомления"], await labels())
        for table in (models.Tournament.__table__, models.Workspace.__table__):
            with self.subTest(hidden=table.name):
                self.session.execute(sa.update(table).values(is_hidden=True))
                self.assertEqual(["Открыть турнир", "Уведомления"], await labels())
                self.session.execute(sa.update(table).values(is_hidden=False))

    async def test_a_merge_request_links_its_own_inbox_row(self) -> None:
        payload = {
            "player_id": 11,
            "player_name": "Nova",
            "other_player_id": 12,
            "other_player_name": "Old",
            "battle_tag": "Nova#2145",
            "confirmed_by_both": True,
        }
        link = (await self.render(kind="profile.merge_requested", payload=payload)).card.rows[-1][0]
        self.assertTrue(link.url.endswith("/admin/people/11?merge=12&request=77"), link.url)

    async def test_a_payload_that_fills_no_card_is_nothing_to_show(self) -> None:
        """A publisher bug fails the same way on every retry: not a requeue loop."""
        self.assertIsNone(await self.render(payload={}))
        self.assertIsNone(await self.render(payload=[]))


class RecapAnnouncementCardTests(TestCase):
    PAYLOAD = {
        "title": "Итоги 2026 года уже на сайте",
        "text": "Откройте свои итоги.",
        "url": f"{SITE}/recap/2026",
        "label": "Открыть итоги года",
    }

    def test_card_carries_the_text_and_one_link_to_our_site(self) -> None:
        from src.render.recap import render_recap

        card = render_recap(self.PAYLOAD, site_url=f"{SITE}/")

        self.assertIn("Итоги 2026 года", card.text)
        self.assertEqual([[f"{SITE}/recap/2026"]], [[button.url for button in row] for row in card.rows])

    def test_a_link_off_our_site_or_a_broken_payload_renders_nothing(self) -> None:
        from src.render.recap import render_recap

        for payload in (
            {**self.PAYLOAD, "url": "https://evil.example/recap/2026"},
            {**self.PAYLOAD, "url": f"{SITE}.evil.example/recap/2026"},
            {**self.PAYLOAD, "url": "javascript:alert(1)"},
            {**self.PAYLOAD, "title": ""},
            {k: v for k, v in self.PAYLOAD.items() if k != "url"},
            None,
        ):
            with self.subTest(payload=payload):
                self.assertIsNone(render_recap(payload, site_url=SITE))

    def test_text_cannot_style_the_message(self) -> None:
        from src.render.recap import render_recap

        card = render_recap({**self.PAYLOAD, "text": "[x](https://evil.example)"}, site_url=SITE)

        self.assertNotIn("[x](", card.text)
