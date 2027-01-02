"""What ``rpc.balancer.custom.*`` puts on the wire, byte for byte, for a few representative mixes.

``fixtures/custom-payloads.json`` holds each answer as the site and the bot read it: the handlers run over the real mix
services and canned repository rows, and the answers must match it down to key order, null against absent and ``1``
against ``1.0``. Each must also be exactly what the subject's OpenAPI response model describes. Changed a payload on
purpose? ``uv run python -m tests.test_custom_payloads`` writes the file anew.
"""

from __future__ import annotations

import asyncio
import json
import sys
from contextlib import ExitStack
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace as Row
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
for candidate in (str(REPO_BACKEND_ROOT), str(REPO_BACKEND_ROOT / "balancer-service")):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from shared.testing import apply_test_env_defaults  # noqa: E402

apply_test_env_defaults()

from shared.disciplines import DISCIPLINES  # noqa: E402
from shared.domain.member_rank import ResolvedRank  # noqa: E402
from shared.schemas.identity import PersonDisplayRead, PlayerIdentityRead  # noqa: E402
from shared.schemas.roster_slots import RosterShapeRead  # noqa: E402
from shared.services import discord_messages  # noqa: E402
from src.openapi_schemas import OPERATIONS  # noqa: E402
from src.rpc import custom  # noqa: E402
from src.services.custom_game import CustomGameService  # noqa: E402
from src.services.mix_discord import MixDiscordService  # noqa: E402
from src.services.mix_voice import MixVoiceService  # noqa: E402
from src.services.workspace_roster import RosterMember  # noqa: E402

FIXTURE = Path(__file__).parent / "fixtures" / "custom-payloads.json"
WORKSPACE, GAME, HOST = 7, 3, 5
AT = datetime(2026, 10, 2, 20, 0, 0, 250000, tzinfo=UTC)
IDENTITY = {
    "user_id": HOST,
    "is_superuser": True,
    "is_active": True,
    "roles": [],
    "permissions": [],
    "workspaces": [{"workspace_id": WORKSPACE, "role": "owner", "rbac_roles": [], "rbac_permissions": []}],
}


def _reads(**answers: Any) -> Row:
    """A repository whose every named read answers with a fresh copy of its canned rows."""
    return Row(
        **{name: AsyncMock(side_effect=lambda *_a, _v=value, **_k: deepcopy(_v)) for name, value in answers.items()}
    )


def _game(**fields: Any) -> Row:
    return Row(
        **{
            "id": GAME,
            "workspace_id": WORKSPACE,
            "discipline": "overwatch",
            "host_user_id": HOST,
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
            "starts_at": None,
            "team_formation": "balance",
            "draft_pick_seconds": 30,
            "general_voice_channel_id": None,
            "created_at": AT - timedelta(hours=3),
            "updated_at": None,
            **fields,
        }
    )


def _lobby(index: int = 0, **fields: Any) -> Row:
    return Row(
        **{
            "custom_game_id": GAME,
            "lobby_index": index,
            "selected_variant_index": 0,
            "balance_result_json": None,
            "next_map_id": None,
            "lobby_code": None,
            "balanced_at": None,
            "live_encounter_id": None,
            "live_ban_preset": None,
            "team1_voice_channel_id": None,
            "team2_voice_channel_id": None,
            **fields,
        }
    )


def _player(member: int, **fields: Any) -> Row:
    return Row(
        **{
            "id": member + 100,
            "workspace_member_id": member,
            "sort_order": member,
            "participation": "pool",
            "role_selection_mode": "all_ranked",
            "is_flex": False,
            "away": False,
            "lobby_pin": None,
            "created_at": None,
            "updated_at": None,
            **fields,
        }
    )


def _message(row_id: int, slot: str, status: str, **fields: Any) -> Row:
    return Row(
        **{
            "id": row_id,
            "channel": "discord_channel",
            "slot": slot,
            "kind": f"mix.{slot.partition(':')[0]}",
            "status": status,
            "discord_channel_id": None,
            "message_id": None,
            "error": None,
            "payload_json": None,
            "card_json": None,
            "created_at": AT,
            "updated_at": None,
            **fields,
        }
    )


def _seat(encounter: int, slot: int, member: int, role: str | None, score: tuple[float, float], **fields: Any) -> Row:
    """One ``seat_rows_select`` row."""
    when = AT + timedelta(minutes=encounter)
    return Row(
        **{
            "encounter_id": encounter,
            "custom_game_id": GAME,
            "slot": slot,
            "workspace_member_id": member,
            "role": role,
            "rank_before": 2500,
            "rank_delta_applied": None,
            "points_per_win_applied": None,
            "own_score": score[0],
            "other_score": score[1],
            "created_at": when,
            "recorded_at": when + timedelta(minutes=15),
            **fields,
        }
    )


def _round(encounter: int, scores: tuple[float, float], members: tuple[int, ...], **fields: Any) -> Row:
    return Row(
        lobby_index=fields.pop("lobby_index", 0),
        points_per_win_applied=fields.pop("points", None),
        encounter=Row(
            **{
                "id": encounter,
                "created_at": AT,
                "confirmed_at": AT + timedelta(minutes=encounter),
                "teams": [Row(slot=2, name="Ravens", score=scores[1]), Row(slot=1, name="Wolves", score=scores[0])],
                "games": [],
                "result_audit": [],
                **fields,
            }
        ),
        members=[Row(workspace_member_id=member, busy=False) for member in members],
    )


#: A lineup of the solver with a hand-set lane rule: whole and fractional numbers, a cleared metric, a sub-role.
BALANCED = {
    "players": {
        "11": {
            "name": "Old name",
            "is_captain": False,
            "is_flex": False,
            "role_preferences": ["tank", "damage"],
            "ratings": {"tank": 2500, "damage": 2300},
            "sub_roles": {"tank": "main_tank"},
            "open_ratings": {"tank": 2600},
        },
        "12": {"name": "B", "is_captain": True, "is_flex": True, "role_preferences": [], "ratings": {"tank": 2450.5}},
        "ghost": {"name": None, "is_captain": False, "is_flex": False, "role_preferences": [], "ratings": {}},
    },
    "feasibility": {
        "total_slots": 2,
        "structural_min_off_role": 0,
        "flex_player_count": 1,
        "roles": [{"role": "tank", "supply": 2, "demand": 2, "flex_supply": 1}],
    },
    "variants": [
        {
            "teams": [
                {
                    "id": 1,
                    "average_mmr": 2500.0,
                    "total_rating": 2500,
                    "format_violations": [],
                    "format_advisories": ["no_sub_role"],
                    "roster": {"tank": ["11"]},
                },
                {
                    "id": 2,
                    "average_mmr": 2450.5,
                    "total_rating": 2450.5,
                    "format_violations": ["too_many:main_tank"],
                    "format_advisories": [],
                    "roster": {"tank": ["12"]},
                    "captain_member_id": 12,
                },
            ],
            "statistics": {
                "mmr_std_dev": 35.0,
                "total_teams": 2,
                "off_role_rate": 0.0,
                "composite_score": None,
                "mix_balancer_rules": {"lane_matchup": 12.25},
            },
            "benched": ["ghost"],
            "annotations": {
                "lane_matchup": {
                    "rule": {"kind": "lane_matchup", "layout": [1], "weight": 0.5, "cohesion_weight": 0},
                    "teams": [[["11"]], [["12"]]],
                    "manual": True,
                }
            },
        }
    ],
}
#: What a finished draft leaves, and a document older than the lobby form.
DRAFTED = {
    "source": "draft",
    "players": {
        str(member): {
            "name": f"P{member}",
            "is_captain": True,
            "is_flex": False,
            "role_preferences": ["damage"],
            "ratings": {"flex": 3000 + member},
        }
        for member in (11, 12)
    },
    "feasibility": None,
    "variants": [
        {
            "teams": [
                {
                    "id": position,
                    "average_mmr": None,
                    "total_rating": None,
                    "format_violations": [],
                    "format_advisories": [],
                    "roster": {"flex": [str(member)]},
                    "captain_member_id": member,
                }
                for position, member in ((1, 11), (2, 12))
            ],
            "statistics": {"mmr_std_dev": 0.0, "max_total_rating_gap": 1.0, "off_role_count": 0},
            "benched": [],
        }
    ],
}
LEGACY = {
    "variants": [
        {
            "teams": [
                {"id": 1, "roster": {"tank": [{"uuid": "11", "name": "A", "assigned_rating": 2400}]}},
                {"id": 2, "roster": {"tank": [{"uuid": "12", "name": "B", "assigned_rating": 2300}]}},
            ],
            "statistics": {"average_mmr": 2350},
        }
    ]
}

#: Signed up and waiting: every seat flag, the whole Discord trail, no lineup.
OPEN = {
    "game": _game(status="draft", starts_at=AT + timedelta(days=1), general_voice_channel_id=900),
    "lobbies": [_lobby()],
    "roster": [
        _player(11, role_selection_mode="explicit", participation="must_play"),
        _player(12, is_flex=True, participation="benched", away=True),
        # Explicitly plays nothing.
        _player(13, role_selection_mode="explicit"),
    ],
    "co_hosts": [6, 8],
    "messages": [
        _message(1, "signup", "posted", discord_channel_id=555, message_id=777),
        _message(2, "lineup:0:1", "failed", error="Missing Access"),
        _message(3, "lineup:0:2", "pending", created_at=datetime(2020, 1, 1, tzinfo=UTC)),
        _message(4, "lineup:0:3", "pending", created_at=datetime(2999, 1, 1, tzinfo=UTC)),
        _message(5, "summary", "deleting", created_at=None),
    ],
}
#: Two lobbies with bans and points: one playing in a bot's lobby, the other about to.
LIVE = {
    "game": _game(
        lobby_count=2,
        hero_ban_preset="hero_classic",
        hero_fearless=True,
        hero_ban_seconds=40,
        hero_pick_seconds=90,
        general_voice_channel_id=900,
    ),
    "lobbies": [
        _lobby(
            0,
            balance_result_json=BALANCED,
            balanced_at=AT,
            live_encounter_id=900,
            live_ban_preset="hero_classic",
            next_map_id=40,
            lobby_code="ABC 123",
            team1_voice_channel_id=1201,
            team2_voice_channel_id=1202,
        ),
        _lobby(1, balance_result_json=LEGACY, balanced_at=AT, next_map_id=40),
    ],
    "roster": [_player(11), _player(12, lobby_pin=1)],
    "rating_mode": "points",
    "points": 25,
    "activity": {0: (2, AT + timedelta(minutes=5)), 1: (1, AT - timedelta(minutes=5))},
    "team_names": {0: "Wolves", 3: "Ravens"},
    "pregame": frozenset({900}),
    "live_seats": {900: [{"id": 51, "slot": 1, "name": "Wolves"}, {"id": 52, "slot": 2, "name": "Ravens"}]},
    "started": {900: AT + timedelta(minutes=6)},
    "bot_lobbies": {900: Row(party_code="PARTY", created_at=AT, match_id="42")},
    "region": "eu",
}
#: Drafting: a lineup a draft left behind, a draft not started and one on the clock.
DRAFT = {
    "game": _game(lobby_count=3, team_formation="draft", hero_free_order=True, hero_captains_only=True),
    "lobbies": [_lobby(0, balance_result_json=DRAFTED, balanced_at=AT), _lobby(1), _lobby(2)],
    "roster": [_player(11), _player(12), _player(13)],
    "drafts": {1: (31, "setup", frozenset()), 2: (32, "live", frozenset({13}))},
    "first_picks": {32: AT + timedelta(minutes=1)},
    "rating_mode": "ranker",
}
#: Over, in a game with one rated role and statistics: points moved ranks, one draw, one seat without a role.
RECORDED = {
    "game": _game(discipline="deadlock", status="completed"),
    "lobbies": [_lobby(balance_result_json=DRAFTED, balanced_at=AT)],
    "roster": [_player(11), _player(12)],
    "activity": {0: (2, AT + timedelta(minutes=17))},
    "points": 50,
    "rating_mode": "points",
    "seats": [
        _seat(1, 1, 11, "hero_labs", (1.0, 0.0), points_per_win_applied=50),
        _seat(1, 2, 12, None, (0.0, 1.0), points_per_win_applied=50),
        _seat(2, 1, 11, "hero_labs", (0.0, 0.0)),
        _seat(2, 2, 12, None, (0.0, 0.0)),
        _seat(2, 2, 99, "hero_labs", (0.0, 0.0)),
    ],
    "stat_totals": ({11: {"kills": 12.0, "player_damage": 41000.5}}, 1),
    "rounds": [
        _round(
            2,
            (0.0, 0.0),
            (11, 12, 99),
            lobby_index=0,
            result_audit=[Row(actor_user_id=70)],
        ),
        _round(1, (1.0, 0.0), (11, 12), points=50, games=[Row(map_id=40)], confirmed_at=None),
    ],
    "bans": {1: [{"slot": 1, "item_id": 8}, {"slot": 2, "item_id": 9}]},
    "picks": {1: [{"slot": 1, "member_id": 11, "name": "P11", "item_id": 10}]},
    "logs": {1: (77, None, None, None, None), 2: (None, "processing", "searching", "no_match_yet", AT)},
}
#: Another game, whose ranker moved ranks: nobody's amount is public. Its host is gone.
RANKER = {
    "game": _game(discipline="lol", status="completed", host_user_id=None),
    "lobbies": [_lobby(balance_result_json=BALANCED, balanced_at=AT)],
    "roster": [],
    "seats": [
        _seat(1, 1, 11, "top", (1.0, 0.0), rank_delta_applied=37),
        _seat(1, 2, 12, "jungle", (0.0, 1.0), rank_delta_applied=-41),
    ],
    "rounds": [_round(1, (0.0, 1.0), (11, 12))],
    "ranker_moved": {1},
}
MIXES = {"open": OPEN, "live": LIVE, "draft": DRAFT, "recorded": RECORDED, "ranker": RANKER}


def _service(mix: dict[str, Any]) -> CustomGameService:
    game, lobbies, roster = mix["game"], mix["lobbies"], mix["roster"]
    activity, seats = mix.get("activity", {}), mix.get("seats", [])
    roles = {"overwatch": ("tank", "damage"), "lol": ("top",), "deadlock": ()}[game.discipline]
    config = {"mix_discord_channel_id": "555", "mix_voice_category_id": "1", "mix_general_voice_channel_ids": ["900"]}
    prefs = Row(
        rating_mode=mix.get("rating_mode", "points"), points_by_discipline={game.discipline: mix.get("points", 0)}
    )

    async def load_roster(_session: Any, *, workspace_id: int, provider: str, member_ids: list[int]) -> dict:
        return {
            member: RosterMember(
                member_id=member,
                player_id=member * 10,
                identity=PlayerIdentityRead.of(provider, f"P{member}#1") if member != 12 else None,
                display_name="Nick" if member == 12 else None,
                display=PersonDisplayRead(name=f"P{member}", tag="#1", canonical=f"player{member}"),
                player_name=f"player{member}",
            )
            for member in member_ids
            if member != 99  # left the workspace
        }

    service = CustomGameService(
        games=_reads(
            get=game,
            list_for_workspace=[game],
            list_open_runnable=[(GAME, "Friday mix", 2, "overwatch"), (4, "Rift", 1, "lol")],
        ),
        roster=_reads(list_for_game=roster, counts_for_games={GAME: len(roster)}),
        co_hosts=_reads(user_ids_for_game=mix.get("co_hosts", [])),
        lobbies=_reads(
            list_for_game=lobbies,
            list_for_games={GAME: lobbies},
            get=lobbies[0],
            live_started_at=mix.get("started", {}),
            pregame_ids=mix.get("pregame", frozenset()),
            live_seats=mix.get("live_seats", {}),
        ),
        player_roles=_reads(roles_for_players={111: ["damage", "tank"]}),
        team_names=_reads(
            mapping_for_game=mix.get("team_names", {}), mapping_for_games={GAME: mix.get("team_names", {})}
        ),
        mix_rounds=_reads(
            activity_for_games={GAME: (sum(count for count, _ in activity.values()), AT)} if activity else {},
            activity_for_lobbies=activity,
            lobby_activity_for_games={GAME: activity},
            player_counts_for_games={GAME: len(seats)},
            maps_for_games={GAME: [(f"Map {n}", f"maps/{n}.png" if n else None) for n in range(5)]} if seats else {},
            newest_id_for_lobby=None,
            seats=seats,
            stat_totals=mix.get("stat_totals", ({}, 0)),
            newest_seat=seats[0] if seats else None,
            list_for_custom_game=mix.get("rounds", []),
            hero_bans=mix.get("bans", {}),
            hero_picks=mix.get("picks", {}),
            match_logs=mix.get("logs", {}),
            ranker_moved=mix.get("ranker_moved", set()),
        ),
        maps=_reads(
            names_and_images=[Row(id=40, name="Busan", image_path=None)],
            sole_competitive_map=None,
            get_map_with_mode=Row(name="Busan", parent=Row(name="Control"), image_path="maps/busan.png"),
        ),
        host_prefs=_reads(get_by_user=prefs, by_users={HOST: prefs}),
        ranks=_reads(
            list_layer_rows=[
                Row(workspace_member_id=11, role="tank", rank_value=2600, author_user_id=HOST),
                Row(workspace_member_id=11, role="damage", rank_value=2000, author_user_id=None),
            ],
            resolve={
                **{(11, role): ResolvedRank(2600 - 100 * n, "author") for n, role in enumerate(roles)},
                **{(12, role): ResolvedRank(None, "none") for role in roles},
            },
        ),
        load_roster=load_roster,
        load_hosts=AsyncMock(return_value={HOST: "Host", 6: None}),
        players=_reads(get_by_auth_user_id=Row(id=110)),
        workspace_members=_reads(get_by_player=Row(id=11), discord_ids=[(11, 1011)]),
        workspace_configs=_reads(get_by_workspace=Row(config_json=config), config_with_guild=(config, "42")),
        load_missing_links=AsyncMock(return_value=frozenset()),
        drafts=_reads(active_lobby_pools=mix.get("drafts", {}), first_clock_starts=mix.get("first_picks", {})),
        rating=_reads(
            win_tallies=[Row(player_id=110, games=4, wins=3), Row(player_id=120, games=3, wins=3)],
            last_matches=[Row(own_score=1.0, other_score=0.0, custom_game_id=GAME, mix_name="Friday", played_at=AT)],
        ),
    )
    service.grid = AsyncMock(
        return_value=Row(resolve_division=lambda rank: Row(name="Gold", slug="gold") if rank > 2500 else None)
    )
    service.roster_shape = AsyncMock(
        return_value=RosterShapeRead(
            dimension=DISCIPLINES[game.discipline].rated_dimension.code,
            slots={"tank": 1},
            team_size=1,
            flex_slots=0,
            has_role_slots=True,
            draft_rounds=0,
            source="custom_game",
        )
    )
    service.cancel = AsyncMock(return_value=game)
    service.hard_delete = AsyncMock(return_value=[])
    return service


class _Broker:
    def __init__(self) -> None:
        self.handlers: dict[str, Any] = {}

    def subscriber(self, subject: str) -> Any:
        return lambda handler: self.handlers.setdefault(subject, handler)


class _Session:
    flush = commit = AsyncMock()
    #: The one thing the handlers themselves ask the database: is the community hidden?
    scalar = AsyncMock(return_value=False)

    async def __aenter__(self) -> _Session:
        return self

    async def __aexit__(self, *_: Any) -> bool:
        return False


_DISCORD = _reads(
    guild_channels=[
        {"id": "1", "name": "Mixes", "type": "category", "category_id": None, "missing_permissions": ["connect"]},
        {"id": "900", "name": "General", "type": "voice", "category_id": "1", "missing_permissions": []},
        {"id": "1201", "name": "Team 1", "type": "voice", "category_id": "1"},
    ],
    voice_move=[{"discord_user_id": "1011", "status": "moved", "channel_id": "1201", "name": "P11"}],
)
_QUERY = {"discipline": ["overwatch"]}
_VIEW = {"lineups": [{"lobby_index": 0, "match_number": 3}, {"lobby_index": 1, "match_number": 1}]}
#: Every subject with an answer, over the mixes that show what it can say: ``(subject, mix, request)``.
CASES: list[tuple[str, str, dict[str, Any]]] = [
    *((subject, mix, {}) for subject in ("get", "list", "delete", "discord_view") for mix in MIXES),
    ("discord_view", "live", _VIEW),
    *(("self_get", mix, {}) for mix in ("open", "live", "recorded")),
    *(("match_history", mix, {}) for mix in ("recorded", "ranker")),
    ("rotation", "recorded", {}),
    ("stats", "recorded", {"query": {"discipline": ["deadlock"], "since": ["2026-10-01T00:00:00Z"]}}),
    ("stats", "recorded", {"query": {"discipline": ["all"]}}),
    ("stats", "open", {}),
    ("player_record", "recorded", {"player_id": 110, "query": _QUERY}),
    ("player_record", "recorded", {"player_id": 1, "query": _QUERY}),
    ("open_active", "open", {}),
    ("hosted_active", "open", {}),
    ("voice_options", "live", {}),
    ("voice_move", "live", {"payload": {"lobby_index": 0}}),
    ("voice_return", "live", {"payload": {"lobby_index": 0}}),
    ("post_summary", "recorded", {}),
    ("ingest_status", "recorded", {}),
    ("hard_delete", "recorded", {}),
]


def _key(case: tuple[str, str, dict[str, Any]]) -> str:
    subject, mix, request = case
    return " ".join((subject, mix, *([json.dumps(request)] if request else [])))


async def _answer(subject: str, mix: str, request: dict[str, Any]) -> Any:
    rows = MIXES[mix]
    service = _service(rows)
    bot_lobby = _reads(
        region_for=rows.get("region"),
        ingest_status={
            "window_days": 14,
            "players": {"110": {"active": True, "last_upload_at": AT.isoformat()}, "120": None},
        },
    )
    bot_lobby.bot_lobbies = _reads(for_encounters=rows.get("bot_lobbies", {}))
    broker = _Broker()
    logger = MagicMock()
    custom.register(broker, logger)
    with ExitStack() as patches:
        for target, name, value in (
            (custom, "_SF", _Session),
            (custom, "config", Row(public_site_url="https://owt.example")),
            (custom, "custom_game_service", service),
            (custom, "mix_discord_service", MixDiscordService(mixes=service)),
            (custom, "mix_voice_service", MixVoiceService(mixes=service)),
            (custom, "bot_lobby_service", bot_lobby),
            (custom, "emit_pickup_mix_changed", AsyncMock()),
            (custom, "invalidate_after_commit", AsyncMock()),
            (custom, "DiscordClient", lambda **_kwargs: _DISCORD),
            (custom, "workspace_discipline", AsyncMock(side_effect=lambda *_a, requested, **_k: requested)),
            (discord_messages, "enqueue", AsyncMock()),
            (discord_messages, "send_command", AsyncMock(return_value=None)),
            (discord_messages.repository, "for_subject", AsyncMock(return_value=rows.get("messages", []))),
        ):
            patches.enter_context(patch.object(target, name, value))
        patches.enter_context(
            patch("src.services.custom_game.custom_game_slot_shape", AsyncMock(return_value=Row(slots={"flex": 1})))
        )
        # The bot's render read takes its body bare; everything else comes through the gateway.
        caller = {} if subject == "discord_view" else {"identity": IDENTITY, "workspace_id": WORKSPACE}
        envelope = await broker.handlers[f"rpc.balancer.custom.{subject}"](
            {**caller, "custom_game_id": GAME, **request}, None
        )
    assert envelope["ok"], (subject, mix, envelope, logger.exception.call_args)
    return envelope["data"]


# A value of another type than its model says would be a serializer warning in the service's log.
@pytest.mark.filterwarnings("error::UserWarning")
@pytest.mark.parametrize("case", CASES, ids=_key)
def test_a_payload_is_what_it_was_and_what_its_contract_says(case: tuple[str, str, dict[str, Any]]) -> None:
    data = asyncio.run(_answer(*case))

    expected = json.loads(FIXTURE.read_text(encoding="utf-8"))[_key(case)]
    assert data == expected
    assert json.dumps(data) == json.dumps(expected)

    operation = OPERATIONS[f"rpc.balancer.custom.{case[0]}"]
    for item in data if operation.response_array else [data]:
        # A stored lineup is not validated, so its names stay the dicts they are here: nothing to warn about.
        described = operation.response.model_validate(item).model_dump(mode="json", warnings=False)
        assert json.dumps(described) == json.dumps(item)


def test_every_mix_operation_with_an_answer_has_a_response_model() -> None:
    broker = _Broker()
    custom.register(broker, MagicMock())
    silent = {subject for subject in broker.handlers if (op := OPERATIONS.get(subject)) is None or op.response is None}
    assert silent == {"rpc.balancer.custom.bot_lobby_callback"}


if __name__ == "__main__":
    answers = {_key(case): asyncio.run(_answer(*case)) for case in CASES}
    lines = ",\n".join(f"{json.dumps(key)}: {json.dumps(value)}" for key, value in answers.items())
    FIXTURE.write_text(f"{{\n{lines}\n}}\n", encoding="utf-8")
