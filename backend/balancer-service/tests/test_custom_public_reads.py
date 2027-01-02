from __future__ import annotations

import sys
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import ANY, AsyncMock, MagicMock, patch

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


from shared.core.errors import BaseAPIException as HTTPException  # noqa: E402
from shared.schemas.roster_slots import RosterShapeRead  # noqa: E402
from shared.services import discord_messages  # noqa: E402
from src.rpc import custom  # noqa: E402
from src.services.custom_game import CustomGameService  # noqa: E402

SHAPE = RosterShapeRead(slots={"tank": 1}, team_size=1, flex_slots=0, has_role_slots=True, draft_rounds=0)


def _message(**fields) -> SimpleNamespace:
    """One ``discord_message`` row of a mix, as the detail read finds it."""
    return SimpleNamespace(
        **{
            "id": 30,
            "channel": "discord_channel",
            "subject": "mix:3",
            "slot": "signup",
            "kind": "mix.signup",
            "status": "posted",
            "discord_channel_id": 555,
            "message_id": 777,
            "error": None,
            "created_at": datetime(2026, 1, 1, tzinfo=UTC),
            "updated_at": None,
            **fields,
        }
    )


def _no_messages():
    """No mix in these tests has posted anything to Discord."""
    return patch.object(discord_messages.repository, "for_subject", AsyncMock(return_value=[]))


def _list_row(**fields) -> SimpleNamespace:
    """One ``custom_game`` row as the list reads it."""
    return SimpleNamespace(
        **{
            "id": 3,
            "workspace_id": 7,
            "discipline": "lol",
            "host_user_id": 5,
            "name": "Friday mix",
            "status": "balanced",
            "lobby_count": 1,
            "self_signup": "pool",
            "self_role_edit": True,
            "hero_ban_preset": None,
            "hero_fearless": False,
            "hero_ban_seconds": None,
            "hero_pick_seconds": None,
            "hero_free_order": False,
            "hero_captains_only": False,
            "starts_at": datetime(2026, 1, 2, 16, tzinfo=UTC),
            "remind_at": datetime(2026, 1, 2, 15, 30, tzinfo=UTC),
            "team_formation": "balance",
            "draft_pick_seconds": 30,
            "general_voice_channel_id": None,
            "created_at": datetime(2026, 1, 1, tzinfo=UTC),
            **fields,
        }
    )


def _list_service(rows: list[Any], *, next_before_id: int | None = None) -> MagicMock:
    """A service whose list returns ``rows`` and whose every grouped per-row read is empty."""
    service = MagicMock()
    service.list = AsyncMock(return_value=(rows, next_before_id))
    service.hosts = AsyncMock(return_value={})
    service.workspace_configs.get_by_workspace = AsyncMock(return_value=None)
    for owner, read in (
        (service.mix_rounds, "activity_for_games"),
        (service.mix_rounds, "lobby_activity_for_games"),
        (service.mix_rounds, "player_counts_for_games"),
        (service.mix_rounds, "maps_for_games"),
        (service.roster, "counts_for_games"),
        (service.team_names, "mapping_for_games"),
        (service.lobbies, "list_for_games"),
        (service.host_prefs, "by_users"),
    ):
        setattr(owner, read, AsyncMock(return_value={}))
    return service


class _Broker:
    """Collects the handlers ``custom.register`` decorates, keyed by subject."""

    def __init__(self) -> None:
        self.ops: dict[str, Any] = {}

    def subscriber(self, subject: str):
        def decorate(fn):
            self.ops[subject] = fn
            return fn

        return decorate


class _Session:
    async def __aenter__(self) -> Any:
        # The one thing the handlers themselves ask the database: is the community hidden?
        return SimpleNamespace(scalar=AsyncMock(return_value=False))

    async def __aexit__(self, *_: Any) -> bool:
        return False


class CustomMixPublicReadTests(IsolatedAsyncioTestCase):
    """A mix board is readable with no identity at all; writing one is not.

    The gateway forwards an identity for the mix reads only when there is one
    (``AuthOptional`` in ``gateway/internal/balancer/routes.go``), so a handler
    that asks for an actor answers every signed-out visitor with
    ``unauthorized`` instead of the lobby board they came for. A hidden
    community's reads are ``test_hidden_community_mixes_db``'s.
    """

    def setUp(self) -> None:
        self.broker = _Broker()
        custom.register(self.broker, MagicMock())
        messages = _no_messages()
        messages.start()
        self.addCleanup(messages.stop)

    async def _call(self, subject: str, data: dict[str, Any]) -> dict[str, Any]:
        with patch.object(custom, "_SF", _Session):
            return await self.broker.ops[subject](data, None)

    async def test_listing_and_scoring_a_workspace_mixes_needs_no_identity(self) -> None:
        service = _list_service([])
        service.mix_stats = AsyncMock(return_value={"members": [], "mixes": 0, "matches": 0})

        with patch.object(custom, "custom_game_service", service):
            listed = await self._call("rpc.balancer.custom.list", {"workspace_id": 7})
            scored = await self._call("rpc.balancer.custom.stats", {"workspace_id": 7})

        self.assertTrue(listed["ok"], listed)
        self.assertEqual({"items": [], "next_before_id": None}, listed["data"])
        self.assertTrue(scored["ok"], scored)
        self.assertEqual({"since": None, "members": [], "mixes": 0, "matches": 0}, scored["data"])

    async def test_list_rows_leave_the_solver_document_out(self) -> None:
        """The list never touches a lobby's ``balance_result_json``: the column is
        deferred with ``raiseload`` there, and it is megabytes per balanced mix.
        The lobby row below has no such attribute, so any read of it fails the call."""
        row = _list_row()
        lobby = SimpleNamespace(
            custom_game_id=3,
            lobby_index=0,
            selected_variant_index=2,
            next_map_id=None,
            lobby_code=None,
            balanced_at=None,
            team1_voice_channel_id=None,
            team2_voice_channel_id=None,
            live_encounter_id=None,
        )
        service = _list_service([row])
        service.hosts = AsyncMock(return_value={5: "Host"})
        service.team_names.mapping_for_games = AsyncMock(return_value={3: {1: "Ravens"}})
        service.lobbies.list_for_games = AsyncMock(return_value={3: [lobby]})
        service.host_prefs.by_users = AsyncMock(
            return_value={
                5: SimpleNamespace(rating_mode="points", points_by_discipline={"lol": 25, "overwatch": 50}),
            }
        )

        with patch.object(custom, "custom_game_service", service):
            listed = await self._call("rpc.balancer.custom.list", {"workspace_id": 7})

        self.assertTrue(listed["ok"], listed)
        [item] = listed["data"]["items"]
        # The owner game travels with every row: the board loads that game's metadata, never another's.
        self.assertEqual("lol", item["discipline"])
        self.assertNotIn("balance_result", item)
        self.assertNotIn("selected_variant_index", item)
        self.assertEqual({"1": "Ravens"}, item["settings"]["team_names"])
        # The number of this mix's game, not of the host's other ones.
        self.assertEqual(25, item["settings"]["points_per_win"])
        self.assertEqual("points", item["settings"]["rating_mode"])
        # From plan A, unchanged by the lobby cutover.
        self.assertEqual("pool", item["self_signup"])
        self.assertIs(True, item["self_role_edit"])
        self.assertEqual(1, item["lobby_count"])
        self.assertEqual(
            [
                {
                    "lobby_index": 0,
                    "selected_variant_index": 2,
                    "next_map_id": None,
                    "lobby_code": None,
                    "balanced_at": None,
                    "team1_voice_channel_id": None,
                    "team2_voice_channel_id": None,
                    "live_encounter_id": None,
                    "bot_lobby": None,
                    # Counted by the list too, so a row can say what each lobby has played.
                    "matches_count": 0,
                }
            ],
            item["lobbies"],
        )

    async def test_a_list_row_says_when_the_mix_starts(self) -> None:
        with patch.object(custom, "custom_game_service", _list_service([_list_row(), _list_row(starts_at=None)])):
            listed = await self._call("rpc.balancer.custom.list", {"workspace_id": 7})

        self.assertTrue(listed["ok"], listed)
        scheduled, unscheduled = listed["data"]["items"]
        self.assertEqual("2026-01-02T16:00:00+00:00", scheduled["starts_at"])
        self.assertIsNone(unscheduled["starts_at"])
        # The tick's own bookkeeping, not the board's.
        self.assertNotIn("remind_at", scheduled)

    async def test_a_list_page_carries_the_cursor_counts_and_newest_maps(self) -> None:
        newer, older = _list_row(id=9), _list_row(id=8)
        lobbies = [
            SimpleNamespace(
                custom_game_id=9,
                lobby_index=index,
                selected_variant_index=0,
                next_map_id=None,
                lobby_code=None,
                balanced_at=None,
                team1_voice_channel_id=None,
                team2_voice_channel_id=None,
                live_encounter_id=None,
            )
            for index in (0, 1)
        ]
        played = [(f"Map {n}", f"maps/{n}.png") for n in range(6)]
        service = _list_service([newer, older], next_before_id=8)
        service.lobbies.list_for_games = AsyncMock(return_value={9: lobbies})
        service.mix_rounds.lobby_activity_for_games = AsyncMock(
            return_value={9: {1: (3, datetime(2026, 1, 1, 22, 0, tzinfo=UTC))}}
        )
        service.mix_rounds.player_counts_for_games = AsyncMock(return_value={9: 11})
        service.mix_rounds.maps_for_games = AsyncMock(return_value={9: played})
        service.roster.counts_for_games = AsyncMock(return_value={9: 14, 8: 2})

        with patch.object(custom, "custom_game_service", service):
            listed = await self._call(
                "rpc.balancer.custom.list",
                {
                    "workspace_id": 7,
                    "query": {"status": ["open"], "q": ["  fri  "], "limit": ["2"], "before_id": ["10"]},
                },
            )

        self.assertTrue(listed["ok"], listed)
        service.list.assert_awaited_once_with(
            ANY, workspace_id=7, discipline=None, status="open", search="fri", before_id=10, limit=2
        )
        self.assertEqual(8, listed["data"]["next_before_id"])
        first, second = listed["data"]["items"]
        self.assertEqual((11, 14), (first["players_count"], first["roster_count"]))
        # Newest first and capped at four; the count still says six were played.
        self.assertEqual([{"name": name, "image_path": path} for name, path in played[:4]], first["maps"])
        self.assertEqual(6, first["maps_count"])
        self.assertEqual([0, 3], [lobby["matches_count"] for lobby in first["lobbies"]])
        # A mix nothing was recorded in counts zeros, not missing keys.
        self.assertEqual(
            (0, 2, [], 0), (second["players_count"], second["roster_count"], second["maps"], second["maps_count"])
        )

    async def test_a_list_query_outside_the_contract_is_unprocessable(self) -> None:
        service = _list_service([])
        bad_queries = ({"status": ["closed"]}, {"limit": ["0"]}, {"limit": ["101"]}, {"discipline": ["starcraft"]})
        with patch.object(custom, "custom_game_service", service):
            for query in bad_queries:
                listed = await self._call("rpc.balancer.custom.list", {"workspace_id": 7, "query": query})
                self.assertFalse(listed["ok"], query)
                self.assertEqual("unprocessable", listed["error"]["code"], query)
        service.list.assert_not_awaited()

    async def test_detail_read_says_where_every_player_sits_and_what_each_lobby_shows(self) -> None:
        """The board never derives lobby membership itself: the server reads it
        off each lobby's selected option, and says whether that option's lineup
        has been recorded yet."""
        from src.domain.balancer.result_serializer import lobby_document

        def seat(uuid: str) -> dict[str, Any]:
            return {"uuid": uuid, "name": f"P{uuid}", "assigned_rating": 2500, "role_preferences": ["tank"]}

        game = SimpleNamespace(
            id=3,
            workspace_id=7,
            discipline="overwatch",
            host_user_id=5,
            name="Friday mix",
            status="balanced",
            lobby_count=2,
            self_signup="closed",
            self_role_edit=False,
            hero_ban_preset="hero_classic",
            hero_fearless=False,
            hero_ban_seconds=None,
            hero_pick_seconds=None,
            hero_free_order=False,
            hero_captains_only=False,
            starts_at=None,
            team_formation="draft",
            draft_pick_seconds=45,
            general_voice_channel_id=None,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        document = lobby_document([{"teams": [{"roster": {"tank": [seat("7")]}}, {"roster": {"tank": [seat("8")]}}]}])
        balanced_at = datetime(2026, 1, 1, 21, 0, tzinfo=UTC)
        lobbies = [
            SimpleNamespace(
                custom_game_id=3,
                lobby_index=0,
                selected_variant_index=0,
                next_map_id=None,
                lobby_code=None,
                balanced_at=balanced_at,
                team1_voice_channel_id=None,
                team2_voice_channel_id=None,
                live_encounter_id=900,
                live_ban_preset="hero_classic",
                balance_result_json=document,
            ),
            SimpleNamespace(
                custom_game_id=3,
                lobby_index=1,
                selected_variant_index=0,
                next_map_id=None,
                lobby_code=None,
                balanced_at=balanced_at,
                team1_voice_channel_id=None,
                team2_voice_channel_id=None,
                live_encounter_id=None,
                live_ban_preset=None,
                balance_result_json=None,
            ),
        ]
        rows = [
            SimpleNamespace(
                id=1,
                workspace_member_id=7,
                sort_order=0,
                participation="pool",
                role_selection_mode="explicit",
                is_flex=False,
                away=False,
                lobby_pin=None,
            ),
            SimpleNamespace(
                id=2,
                workspace_member_id=9,
                sort_order=1,
                participation="pool",
                role_selection_mode="all_ranked",
                is_flex=False,
                away=False,
                lobby_pin=1,
            ),
        ]

        service = MagicMock()
        service.get = AsyncMock(return_value=game)
        service.roster.list_for_game = AsyncMock(return_value=rows)
        service.lobbies.list_for_game = AsyncMock(return_value=lobbies)
        started_at = datetime(2026, 1, 1, 22, 30, tzinfo=UTC)
        service.lobbies.live_started_at = AsyncMock(return_value={900: started_at})
        service.lobbies.pregame_ids = AsyncMock(return_value=frozenset())
        service.draft_lobbies = AsyncMock(return_value={})
        service.lobbies.live_seats = AsyncMock(return_value={900: [{"id": 51, "slot": 1, "name": "A"}]})
        service.ban_opener = AsyncMock(return_value=None)
        service.team_names.mapping_for_game = AsyncMock(return_value={})
        service.discord_target = AsyncMock(return_value=(None, "42"))
        service.host_config = AsyncMock(return_value=None)
        service.roster_shape = AsyncMock(return_value=SHAPE)
        service.co_hosts.user_ids_for_game = AsyncMock(return_value=[])
        service.hosts = AsyncMock(return_value={5: "Host"})
        service.mix_rounds.activity_for_games = AsyncMock(return_value={})
        evening = {"matches": 2, "rank_by": None, "stat_codes": [], "stat_matches": 0, "players": []}
        service.evening = AsyncMock(return_value=evening)
        # Lobby 0 recorded a match after it was balanced; lobby 1 never did.
        service.mix_rounds.activity_for_lobbies = AsyncMock(
            return_value={0: (2, datetime(2026, 1, 1, 22, 0, tzinfo=UTC))}
        )
        service.members = AsyncMock(return_value={})
        service.player_roles.roles_for_players = AsyncMock(return_value={1: ["support", "tank"]})
        service.ranks.list_layer_rows = AsyncMock(return_value=[])
        service.ranks.resolve = AsyncMock(return_value={})
        service.grid = AsyncMock(return_value=object())

        bot_lobbies = MagicMock()
        bot_lobbies.bot_lobbies.for_encounters = AsyncMock(return_value={})
        bot_lobbies.region_for = AsyncMock(return_value=None)
        with (
            patch.object(custom, "custom_game_service", service),
            patch.object(custom, "bot_lobby_service", bot_lobbies),
        ):
            read = await self._call("rpc.balancer.custom.get", {"workspace_id": 7, "custom_game_id": 3})

        self.assertTrue(read["ok"], read)
        data = read["data"]
        self.assertEqual("overwatch", data["discipline"])
        # Public like the rest of the read: a viewer sees which bans the next Start opens.
        self.assertEqual("hero_classic", data["hero_ban_preset"])
        # ... and how the next lineup forms, with the draft's pick clock.
        self.assertEqual(("draft", 45), (data["team_formation"], data["draft_pick_seconds"]))
        self.assertEqual(evening, data["evening"])
        self.assertNotIn("balance_result", data)
        by_member = {row["workspace_member_id"]: row for row in data["players"]}
        self.assertEqual(
            by_member[7]["roles"],
            [{"dimension": "player_role", "role": code, "parent": None} for code in ("support", "tank")],
        )
        self.assertIsNone(by_member[9]["roles"])
        # 7 sits in lobby A's selected option; 9 is pinned to B but seated nowhere.
        self.assertEqual(0, by_member[7]["current_lobby"])
        self.assertIsNone(by_member[9]["current_lobby"])
        self.assertEqual(1, by_member[9]["lobby_pin"])
        self.assertEqual([0, 1], [lobby["lobby_index"] for lobby in data["lobbies"]])
        self.assertEqual(2, data["lobbies"][0]["matches_count"])
        self.assertTrue(data["lobbies"][0]["lineup_recorded"])
        self.assertEqual(0, data["lobbies"][1]["matches_count"])
        self.assertFalse(data["lobbies"][1]["lineup_recorded"])
        self.assertIsNotNone(data["lobbies"][0]["balance_result"])
        # Derived on read, never stored: A has a match on the floor (its clock, its seats and the preset it started on,
        # so a Live room still shows its bans), B shows nothing.
        self.assertEqual(
            [
                ("live", 900, started_at.isoformat(), [{"id": 51, "slot": 1, "name": "A"}], "hero_classic"),
                ("idle", None, None, [], None),
            ],
            [
                (
                    lobby["state"],
                    lobby["live_encounter_id"],
                    lobby["live_started_at"],
                    lobby["live_seats"],
                    lobby["live_ban_preset"],
                )
                for lobby in data["lobbies"]
            ],
        )

    async def test_detail_read_captains_every_team_of_a_lineup_stored_without_captains(self) -> None:
        """A lineup balanced before captains existed still reads back crowned, one captain per team, and the
        read writes nothing back into the stored document; a host's pick who still sits on the team keeps it."""
        from src.domain.balancer.result_serializer import lobby_document

        def team(*seats: tuple[str, str, int]) -> dict[str, Any]:
            return {"roster": {role: [{"uuid": uuid, "assigned_rating": rating}] for uuid, role, rating in seats}}

        stored = lobby_document(
            [
                {
                    "teams": [
                        team(("7", "tank", 2400), ("8", "damage", 3100)),
                        team(("9", "tank", 2900), ("10", "damage", 2800)),
                    ]
                }
            ]
        )
        stored["variants"][0]["teams"][1]["captain_member_id"] = 10  # the host's pick; 9 is stronger
        game = SimpleNamespace(
            id=3,
            workspace_id=7,
            discipline="overwatch",
            host_user_id=5,
            name="Friday mix",
            status="balanced",
            lobby_count=1,
            self_signup="closed",
            self_role_edit=False,
            hero_ban_preset=None,
            hero_fearless=False,
            hero_ban_seconds=None,
            hero_pick_seconds=None,
            hero_free_order=False,
            hero_captains_only=False,
            starts_at=None,
            team_formation="balance",
            draft_pick_seconds=30,
            general_voice_channel_id=None,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        lobby = SimpleNamespace(
            custom_game_id=3,
            lobby_index=0,
            selected_variant_index=0,
            next_map_id=None,
            lobby_code=None,
            balanced_at=datetime(2026, 1, 1, 21, 0, tzinfo=UTC),
            team1_voice_channel_id=None,
            team2_voice_channel_id=None,
            live_encounter_id=None,
            live_ban_preset=None,
            balance_result_json=stored,
        )
        service = MagicMock()
        service.get = AsyncMock(return_value=game)
        service.roster.list_for_game = AsyncMock(return_value=[])
        service.lobbies.list_for_game = AsyncMock(return_value=[lobby])
        service.lobbies.pregame_ids = AsyncMock(return_value=frozenset())
        service.draft_lobbies = AsyncMock(return_value={})
        service.lobbies.live_seats = AsyncMock(return_value={})
        service.ban_opener = AsyncMock(return_value=None)
        service.team_names.mapping_for_game = AsyncMock(return_value={})
        service.discord_target = AsyncMock(return_value=(None, None))
        service.host_config = AsyncMock(return_value=None)
        service.roster_shape = AsyncMock(return_value=SHAPE)
        service.co_hosts.user_ids_for_game = AsyncMock(return_value=[])
        service.hosts = AsyncMock(return_value={5: "Host"})
        service.mix_rounds.activity_for_games = AsyncMock(return_value={})
        service.evening = AsyncMock(return_value=None)
        service.mix_rounds.activity_for_lobbies = AsyncMock(return_value={})

        with patch.object(custom, "custom_game_service", service):
            read = await self._call("rpc.balancer.custom.get", {"workspace_id": 7, "custom_game_id": 3})

        self.assertTrue(read["ok"], read)
        teams = read["data"]["lobbies"][0]["balance_result"]["variants"][0]["teams"]
        self.assertEqual([8, 10], [team["captain_member_id"] for team in teams])
        self.assertNotIn("captain_member_id", stored["variants"][0]["teams"][0])

    async def test_canonical_read_keeps_the_optional_query_scope_boundary(self) -> None:
        game = SimpleNamespace(id=3, workspace_id=7)
        service = CustomGameService(games=SimpleNamespace(get=AsyncMock(return_value=game)))
        with (
            patch.object(custom, "custom_game_service", service),
            patch.object(custom, "_with_roster", AsyncMock(return_value={"id": game.id})),
        ):
            public = await self._call("rpc.balancer.custom.get", {"id": "3"})
            own = await self._call("rpc.balancer.custom.get", {"id": "3", "query": {"workspace_id": ["7"]}})
            foreign = await self._call("rpc.balancer.custom.get", {"id": "3", "query": {"workspace_id": ["8"]}})
            invalid = await self._call("rpc.balancer.custom.get", {"id": "3", "query": {"workspace_id": ["invalid"]}})
        self.assertTrue(public["ok"], public)
        self.assertTrue(own["ok"], own)
        self.assertFalse(foreign["ok"], foreign)
        self.assertEqual("not_found", foreign["error"]["code"])
        self.assertFalse(invalid["ok"], invalid)
        self.assertEqual("unprocessable", invalid["error"]["code"])

    async def test_a_hidden_communitys_record_is_not_found_for_an_outsider(self) -> None:
        async def members_only(_session, user, workspace_id):
            if user is None or workspace_id not in user.get_workspace_ids():
                raise HTTPException(status_code=404, detail="Workspace not found")

        service = MagicMock()
        nothing = {"games": 0, "wins": 0, "place": None, "ranked": 0, "min_games": 3, "last": []}
        service.player_record = AsyncMock(return_value=nothing)
        request = {"player_id": "70", "query": {"workspace_id": ["7"], "discipline": ["overwatch"]}}
        member = {"user_id": 5, "is_active": True, "workspaces": [{"workspace_id": 7, "rbac_roles": ["member"]}]}

        with (
            patch.object(custom, "custom_game_service", service),
            patch.object(custom, "ensure_workspace_viewable", members_only),
        ):
            outsider = await self._call("rpc.balancer.custom.player_record", request)
            service.player_record.assert_not_awaited()
            insider = await self._call("rpc.balancer.custom.player_record", {**request, "identity": member})
            # Every community at once has no single one to refuse: the read itself leaves the hidden ones out.
            everywhere = await self._call(
                "rpc.balancer.custom.player_record", {**request, "query": {"discipline": ["overwatch"]}}
            )

        self.assertEqual("not_found", outsider["error"]["code"])
        self.assertTrue(insider["ok"], insider)
        self.assertTrue(everywhere["ok"], everywhere)
        self.assertEqual([7, None], [call.kwargs["workspace_id"] for call in service.player_record.await_args_list])
        self.assertEqual(70, service.player_record.await_args.kwargs["player_id"])

    async def test_a_record_needs_one_installed_game(self) -> None:
        service = MagicMock()
        service.player_record = AsyncMock()
        with patch.object(custom, "custom_game_service", service):
            for query in ({}, {"discipline": ["starcraft"]}, {"discipline": ["lol"], "workspace_id": ["x"]}):
                answer = await self._call("rpc.balancer.custom.player_record", {"player_id": "70", "query": query})
                self.assertFalse(answer["ok"], query)
                self.assertEqual("unprocessable", answer["error"]["code"], query)
        service.player_record.assert_not_awaited()

    async def test_writing_one_still_requires_an_authenticated_actor(self) -> None:
        service = MagicMock()
        service.close = AsyncMock()

        with patch.object(custom, "custom_game_service", service):
            closed = await self._call("rpc.balancer.custom.close", {"workspace_id": 7, "custom_game_id": 3})

        self.assertFalse(closed["ok"], closed)
        self.assertEqual("unauthorized", closed["error"]["code"])
        service.close.assert_not_awaited()


class DiscordPostsPayloadTests(IsolatedAsyncioTestCase):
    """What the mix page learns about the Discord messages it has out there.

    Posting is asynchronous, so the page has to render four distinct things:
    waiting for the bot, a command the broker dropped, Discord's refusal, and a
    link to the message that exists. The link needs all three snowflakes, and
    the guild is the workspace's -- without a verified one there is no address
    to build, however live the post.
    """

    def setUp(self) -> None:
        self.broker = _Broker()
        custom.register(self.broker, MagicMock())

    async def _detail(self, rows: list[SimpleNamespace], *, guild_id: str | None = "42") -> dict:
        game = SimpleNamespace(
            id=3,
            workspace_id=7,
            discipline="overwatch",
            host_user_id=5,
            name="Friday mix",
            status="draft",
            lobby_count=1,
            self_signup="pool",
            self_role_edit=False,
            hero_ban_preset=None,
            hero_fearless=False,
            hero_ban_seconds=None,
            hero_pick_seconds=None,
            hero_free_order=False,
            hero_captains_only=False,
            starts_at=None,
            team_formation="balance",
            draft_pick_seconds=30,
            general_voice_channel_id=None,
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        service = MagicMock()
        service.get = AsyncMock(return_value=game)
        service.roster.list_for_game = AsyncMock(return_value=[])
        service.lobbies.list_for_game = AsyncMock(return_value=[])
        service.lobbies.pregame_ids = AsyncMock(return_value=frozenset())
        service.draft_lobbies = AsyncMock(return_value={})
        service.lobbies.live_seats = AsyncMock(return_value={})
        service.ban_opener = AsyncMock(return_value=None)
        service.team_names.mapping_for_game = AsyncMock(return_value={})
        service.discord_target = AsyncMock(return_value=(None, guild_id))
        service.host_config = AsyncMock(return_value=None)
        service.roster_shape = AsyncMock(return_value=SHAPE)
        service.co_hosts.user_ids_for_game = AsyncMock(return_value=[])
        service.hosts = AsyncMock(return_value={5: "Host"})
        service.mix_rounds.activity_for_games = AsyncMock(return_value={})
        service.evening = AsyncMock(return_value=None)
        service.mix_rounds.activity_for_lobbies = AsyncMock(return_value={})
        self.for_subject = AsyncMock(
            # The query filters ``deleted`` out in SQL; everything else comes back.
            return_value=[row for row in rows if row.status != "deleted"]
        )

        with (
            patch.object(custom, "custom_game_service", service),
            patch.object(custom, "_SF", _Session),
            patch.object(discord_messages.repository, "for_subject", self.for_subject),
        ):
            read = await self.broker.ops["rpc.balancer.custom.get"]({"workspace_id": 7, "custom_game_id": 3}, None)

        self.assertTrue(read["ok"], read)
        return read["data"]

    async def test_a_posted_message_in_a_known_guild_is_addressable(self) -> None:
        data = await self._detail([_message()])

        [post] = data["discord_posts"]
        self.assertEqual(30, post["id"])
        self.assertEqual(("signup", "mix.signup", "posted"), (post["slot"], post["kind"], post["status"]))
        self.assertEqual("https://discord.com/channels/42/555/777", post["url"])
        self.assertIsNone(post["error"])
        self.assertEqual("2026-01-01T00:00:00+00:00", post["created_at"])

    async def test_without_a_verified_guild_there_is_no_link_to_give(self) -> None:
        data = await self._detail([_message()], guild_id=None)

        [post] = data["discord_posts"]
        self.assertEqual("posted", post["status"])
        self.assertIsNone(post["url"])

    async def test_a_pending_post_has_nothing_to_link_to_yet(self) -> None:
        data = await self._detail(
            [_message(status="pending", discord_channel_id=None, message_id=None, created_at=datetime.now(UTC))]
        )

        [post] = data["discord_posts"]
        self.assertEqual("pending", post["status"])
        self.assertIsNone(post["url"])

    async def test_a_command_the_broker_dropped_reads_lost(self) -> None:
        """A ``pending`` older than the command queue's own TTL is never going
        to be posted, and saying "posting..." forever would be a lie."""
        stale = _message(
            status="pending",
            discord_channel_id=None,
            message_id=None,
            created_at=datetime(2020, 1, 1, tzinfo=UTC),
        )

        data = await self._detail([stale])

        [post] = data["discord_posts"]
        self.assertEqual("lost", post["status"])

    async def test_a_refusal_travels_as_text_and_not_as_a_link(self) -> None:
        data = await self._detail(
            [_message(status="failed", discord_channel_id=None, message_id=None, error="Missing Access")]
        )

        [post] = data["discord_posts"]
        self.assertEqual("failed", post["status"])
        self.assertEqual("Missing Access", post["error"])
        self.assertIsNone(post["url"])

    async def test_a_deleted_message_is_not_asked_for_at_all(self) -> None:
        """The message is gone from the channel: the row only survives as the
        bot's receipt, and the page has nothing to show for it."""
        data = await self._detail([_message(status="deleted")])

        self.assertEqual([], data["discord_posts"])
        self.assertEqual(("pending", "posted", "failed", "deleting"), self.for_subject.await_args.kwargs["statuses"])

    async def test_a_mix_nobody_announced_carries_an_empty_list(self) -> None:
        data = await self._detail([])

        self.assertEqual([], data["discord_posts"])
