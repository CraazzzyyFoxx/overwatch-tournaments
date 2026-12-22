"""Gate contract for ``rpc.balancer.admin.workspace_config_upsert``.

The workspace balancer config carries two unrelated things in one blob: the
pool's rank-delta knobs (a balancer-tool setting, ``team.update``) and the
Discord channel every mix announces in (the workspace's own server,
``workspace.update``). The write used to demand ``workspace.update`` for the
whole payload, so an organizer saving a threshold was rejected over a channel
they were not touching. The mix voice setup (category + general voices) joined
that blob later and shares the channel's ``workspace.update`` gate. A newly set
Discord id must also be a channel of the workspace's own guild.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"

for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


from sqlalchemy.ext.asyncio import async_sessionmaker  # noqa: E402

from shared.core.errors import BaseAPIException as HTTPException  # noqa: E402
from shared.services.discord_errors import DiscordUnavailable  # noqa: E402
from shared.testing import create_test_async_engine  # noqa: E402
from src.rpc import admin as admin_rpc  # noqa: E402
from src.services.admin.balancer import BalancerAdminService  # noqa: E402

SUBJECT = "rpc.balancer.admin.workspace_config_upsert"
WORKSPACE_ID = 9


class _CapturingBroker:
    def __init__(self) -> None:
        self.handlers: dict[str, object] = {}

    def subscriber(self, subject: str):
        def decorator(function):
            self.handlers[subject] = function
            return function

        return decorator


class _FakeLogger:
    def warning(self, *args, **kwargs) -> None:
        return None

    def exception(self, *args, **kwargs) -> None:
        return None


class _FakeSession:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc) -> bool:
        return False


def _handler(subject: str = SUBJECT):
    broker = _CapturingBroker()
    admin_rpc.register(broker, _FakeLogger())
    return broker.handlers[subject]


def _identity(*permissions: tuple[str, str]) -> dict:
    return {
        "user_id": 501,
        "is_superuser": False,
        "is_active": True,
        "roles": [],
        "permissions": [],
        "workspaces": [
            {
                "workspace_id": WORKSPACE_ID,
                "role": "organizer",
                "rbac_roles": ["organizer"],
                "rbac_permissions": [{"resource": resource, "action": action} for resource, action in permissions],
            }
        ],
    }


# Builds teams, does not administer the workspace.
ORGANIZER = _identity(("team", "read"), ("team", "update"))
ADMIN = _identity(("team", "update"), ("workspace", "update"))
# Admin-panel access (tournament.update) but no say over the balancer pool.
BYSTANDER = _identity(("team", "read"), ("tournament", "update"))


# The stored voice setup every request below echoes back unchanged.
_CATEGORY = "10"
_GENERALS = ["1", "2"]


def _stored(
    channel: str | None,
    category: str | None = _CATEGORY,
    generals: list[str] | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=1,
        workspace_id=WORKSPACE_ID,
        config_json={
            "rank_delta_threshold": 500,
            "rank_delta_hide_from_pool": True,
            "mix_discord_channel_id": channel,
            "mix_discord_channels": {"lol": "888"},
            "mix_voice_category_id": category,
            "mix_general_voice_channel_ids": list(_GENERALS if generals is None else generals),
        },
        updated_by=None,
    )


def _request(
    identity: dict,
    channel: str | None,
    threshold: int | None = 700,
    category: str | None = _CATEGORY,
    generals: list[str] | None = None,
    **extra,
) -> dict:
    return {
        "id": WORKSPACE_ID,
        "identity": identity,
        "payload": {
            "rank_delta_threshold": threshold,
            "rank_delta_hide_from_pool": True,
            "mix_discord_channel_id": channel,
            "mix_voice_category_id": category,
            "mix_general_voice_channel_ids": list(_GENERALS if generals is None else generals),
            **extra,
        },
    }


class WorkspaceConfigUpsertGateTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def _call(self, data: dict, *, stored_channel: str | None) -> dict:
        self.upsert = AsyncMock(return_value=_stored(stored_channel))
        with (
            patch.object(admin_rpc, "_SF", lambda: _FakeSession()),
            patch.object(admin_rpc, "_ensure_workspace_exists", AsyncMock()),
            patch.object(
                admin_rpc.balancer_admin_service,
                "get_workspace_balancer_config",
                AsyncMock(return_value=_stored(stored_channel)),
            ),
            patch.object(admin_rpc.balancer_admin_service, "upsert_workspace_balancer_config", self.upsert),
        ):
            return await _handler()(data, None)

    async def test_organizer_saves_the_pool_knobs_with_the_channel_unchanged(self) -> None:
        response = await self._call(_request(ORGANIZER, "555"), stored_channel="555")

        assert response["ok"] is True, response
        assert self.upsert.await_args.kwargs["rank_delta_threshold"] == 700
        # The unchanged channel still rides along: the upsert rewrites the blob.
        assert self.upsert.await_args.kwargs["mix_discord_channel_id"] == "555"

    async def test_organizer_may_not_repoint_the_mix_channel(self) -> None:
        response = await self._call(_request(ORGANIZER, "777"), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "forbidden"
        self.upsert.assert_not_awaited()

    async def test_organizer_may_not_clear_the_mix_channel(self) -> None:
        response = await self._call(_request(ORGANIZER, None), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "forbidden"
        self.upsert.assert_not_awaited()

    async def test_admin_repoints_the_mix_channel(self) -> None:
        response = await self._call(_request(ADMIN, "777"), stored_channel="555")

        assert response["ok"] is True, response
        assert self.upsert.await_args.kwargs["mix_discord_channel_id"] == "777"
        # The guild check asks discord-service, over the broker the handler holds.
        assert callable(self.upsert.await_args.kwargs["list_channels"])

    async def test_a_games_own_channel_is_the_admins_to_move_like_the_common_one(self) -> None:
        moved = _request(ORGANIZER, "555", mix_discord_channels={"lol": "777"})
        refused = await self._call(moved, stored_channel="555")
        self.assertEqual(refused["error"]["code"], "forbidden")
        self.upsert.assert_not_awaited()

        # The stored map echoed back, or not sent at all by a client that does not know it, moves nothing.
        for unchanged in ({"mix_discord_channels": {"lol": "888"}}, {}):
            response = await self._call(_request(ORGANIZER, "555", **unchanged), stored_channel="555")
            assert response["ok"] is True, response
            assert response["data"]["mix_discord_channels"] == {"lol": "888"}

        cleared = await self._call(
            _request(ADMIN, "555", mix_discord_channels={"lol": "", "deadlock": "777"}), stored_channel="555"
        )
        assert cleared["ok"] is True, cleared
        assert self.upsert.await_args.kwargs["mix_discord_channels"] == {"deadlock": "777"}

    async def test_a_channel_for_a_game_the_platform_does_not_have_is_rejected(self) -> None:
        response = await self._call(_request(ADMIN, "555", mix_discord_channels={"chess": "777"}), stored_channel="555")

        assert response["error"]["code"] == "unprocessable"
        self.upsert.assert_not_awaited()

    async def test_pool_knobs_still_need_team_update(self) -> None:
        response = await self._call(_request(BYSTANDER, "555"), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "forbidden"
        self.upsert.assert_not_awaited()

    # --- the mix voice setup rides the same blob and the same admin gate ----
    async def test_organizer_saves_with_the_voice_setup_unchanged(self) -> None:
        response = await self._call(_request(ORGANIZER, "555"), stored_channel="555")

        assert response["ok"] is True, response
        assert self.upsert.await_args.kwargs["mix_voice_category_id"] == "10"
        assert self.upsert.await_args.kwargs["mix_general_voice_channel_ids"] == ["1", "2"]
        # And the read echoes the stored setup back, so the UI can post it again.
        assert response["data"]["mix_voice_category_id"] == "10"
        assert response["data"]["mix_general_voice_channel_ids"] == ["1", "2"]

    async def test_organizer_may_not_move_the_voice_category(self) -> None:
        response = await self._call(_request(ORGANIZER, "555", category="20", generals=[]), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "forbidden"
        self.upsert.assert_not_awaited()

    async def test_organizer_may_not_change_the_general_voices(self) -> None:
        response = await self._call(_request(ORGANIZER, "555", generals=["1"]), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "forbidden"
        self.upsert.assert_not_awaited()

    async def test_admin_sets_the_voice_category_and_its_general_voices(self) -> None:
        response = await self._call(_request(ADMIN, "555", category="20", generals=["7", "8"]), stored_channel="555")

        assert response["ok"] is True, response
        assert self.upsert.await_args.kwargs["mix_voice_category_id"] == "20"
        assert self.upsert.await_args.kwargs["mix_general_voice_channel_ids"] == ["7", "8"]

    async def test_general_voices_without_a_category_are_rejected(self) -> None:
        # A general voice is "one of this category's voices"; with no category
        # there is nothing to tell a general voice from a team voice.
        response = await self._call(_request(ADMIN, "555", category=None, generals=["7"]), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "unprocessable"
        self.upsert.assert_not_awaited()

    async def test_a_general_voice_must_be_a_snowflake(self) -> None:
        response = await self._call(_request(ADMIN, "555", generals=["12x"]), stored_channel="555")

        assert response["ok"] is False
        assert response["error"]["code"] == "unprocessable"
        self.upsert.assert_not_awaited()

    async def test_duplicate_general_voices_collapse_in_order(self) -> None:
        response = await self._call(_request(ADMIN, "555", generals=["2", "1", "2"]), stored_channel="555")

        assert response["ok"] is True, response
        assert self.upsert.await_args.kwargs["mix_general_voice_channel_ids"] == ["2", "1"]


class MissingWorkspaceTests(IsolatedAsyncioTestCase):
    """A superuser passes the gate for any id, so a typo'd one used to reach the INSERT and 500."""

    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def test_workspace_reads_and_writes_404_for_a_missing_workspace(self) -> None:
        engine = create_test_async_engine()
        superuser = {"user_id": 1, "is_superuser": True, "is_active": True}
        try:
            for subject, payload in (
                (SUBJECT, {"rank_delta_threshold": 700, "rank_delta_hide_from_pool": False}),
                ("rpc.balancer.admin.workspace_ranker_upsert", {}),
                # Answered 200 with defaults / an empty rebuild for any id.
                ("rpc.balancer.admin.workspace_config_get", {}),
                ("rpc.balancer.admin.workspace_ranker_get", {}),
                ("rpc.balancer.admin.workspace_ranker_rebuild", {}),
            ):
                with self.subTest(subject=subject), patch.object(admin_rpc, "_SF", async_sessionmaker(engine)):
                    response = await _handler(subject)(
                        {"id": 999_999_999, "identity": superuser, "payload": payload}, None
                    )

                    assert response["ok"] is False, response
                    assert response["error"]["code"] == "not_found", response
        finally:
            await engine.dispose()


class WorkspaceConfigGuildCheckTests(IsolatedAsyncioTestCase):
    """Without the check an admin of workspace A could point the bot at a channel
    of guild B; same rule and codes as app-service's notification channel."""

    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    def setUp(self) -> None:
        self.configs = SimpleNamespace(
            get_by_workspace=AsyncMock(return_value=_stored("555")),
            config_with_guild=AsyncMock(return_value=({}, "42")),
            update_fields=AsyncMock(),
        )
        self.service = BalancerAdminService(workspace_configs=self.configs)
        self.session = SimpleNamespace(commit=AsyncMock())
        self.list_channels = AsyncMock(
            return_value=[
                {"id": "777", "type": "text"},
                {"id": "20", "type": "category"},
                {"id": "7", "type": "voice"},
                {"id": "8", "type": "voice"},
            ]
        )

    async def _save(
        self,
        channel: str | None,
        category: str | None = _CATEGORY,
        generals: list[str] | None = None,
        games: dict[str, str] | None = None,
    ):
        return await self.service.upsert_workspace_balancer_config(
            self.session,
            WORKSPACE_ID,
            700,
            True,
            channel,
            category,
            list(_GENERALS if generals is None else generals),
            1,
            mix_discord_channels=games,
            list_channels=self.list_channels,
        )

    async def _refused(self, *args, **kwargs) -> HTTPException:
        with self.assertRaises(HTTPException) as ctx:
            await self._save(*args, **kwargs)
        self.configs.update_fields.assert_not_awaited()
        return ctx.exception

    async def test_a_channel_category_and_voices_of_the_guild_are_stored(self) -> None:
        await self._save("777", category="20", generals=["7", "8"])

        self.list_channels.assert_awaited_once_with("42")
        payload = self.configs.update_fields.await_args.args[2]["config_json"]
        assert (payload["mix_discord_channel_id"], payload["mix_voice_category_id"]) == ("777", "20")
        assert payload["mix_general_voice_channel_ids"] == ["7", "8"]
        # Nobody mentioned the games' channels, so they are kept.
        assert payload["mix_discord_channels"] == {"lol": "888"}

    async def test_a_games_channel_is_checked_against_the_guild_like_the_common_one(self) -> None:
        await self._save("555", games={"lol": "888", "deadlock": "777"})

        self.list_channels.assert_awaited_once_with("42")
        payload = self.configs.update_fields.await_args.args[2]["config_json"]
        assert payload["mix_discord_channels"] == {"lol": "888", "deadlock": "777"}

        self.configs.update_fields.reset_mock()
        for foreign in ("999", "7"):  # another guild's channel, a voice
            refusal = await self._refused("555", games={"lol": foreign})
            assert (refusal.status_code, refusal.detail) == (422, "discord_channel_not_in_guild")

    async def test_an_id_outside_the_guild_or_of_the_wrong_kind_is_422(self) -> None:
        for channel, category, generals in (
            ("888", _CATEGORY, None),  # not in the guild
            ("7", _CATEGORY, None),  # a voice is no channel to post in
            ("555", "777", None),  # a text channel is no category
            ("555", _CATEGORY, ["7", "20"]),  # a category is no voice
        ):
            with self.subTest(channel=channel, category=category, generals=generals):
                refused = await self._refused(channel, category=category, generals=generals)
                assert (refused.status_code, refused.detail) == (422, "discord_channel_not_in_guild")

    async def test_a_workspace_without_a_guild_is_409(self) -> None:
        self.configs.config_with_guild.return_value = ({}, None)

        refused = await self._refused("777")

        assert (refused.status_code, refused.detail) == (409, "discord_guild_not_linked")
        self.list_channels.assert_not_awaited()

    async def test_an_unreachable_discord_is_503_never_a_silent_accept(self) -> None:
        self.list_channels.side_effect = DiscordUnavailable("down")

        refused = await self._refused("777")

        assert (refused.status_code, refused.detail) == (503, "discord_unavailable")

    async def test_an_unchanged_or_cleared_value_asks_discord_nothing(self) -> None:
        self.configs.config_with_guild.return_value = ({}, None)
        await self._save("555")
        await self._save(None, category=None, generals=[])

        self.list_channels.assert_not_awaited()
        assert self.configs.update_fields.await_count == 2
