"""The Marvel Rivals module. Core reaches it only through ``shared.disciplines``."""

from __future__ import annotations

from collections.abc import Awaitable, Sequence
from typing import TYPE_CHECKING, Any

from shared.core.social import SocialProvider
from shared.disciplines.marvel_rivals.ladder import NATIVE_LADDER
from shared.disciplines.spec import (
    DimensionSpec,
    DisciplineSpec,
    FormatDimensionSpec,
    FormatRuleSpec,
    RoleSpec,
    TeamFormatPreset,
)

if TYPE_CHECKING:
    from datetime import datetime

    from pydantic import BaseModel
    from sqlalchemy.ext.asyncio import AsyncSession

    from shared.catalog_sync import CatalogImageMirror, CatalogSyncProgress
    from shared.disciplines.spec import CollectionHandler
    from shared.domain.pick_ban_rules.presets import Preset
    from shared.models.identity.auth_user import AuthUser

__all__ = ("SPEC",)


async def _catalog_sync(session: AsyncSession, images: CatalogImageMirror, progress: CatalogSyncProgress) -> None:
    # Imported on call: the registry is imported by the pure pick-ban domain, which must not load repositories and an
    # HTTP client to answer "does this game have sides".
    from shared.disciplines.marvel_rivals.catalog_sync import sync_catalog

    await sync_catalog(session, images, progress)


def _pick_ban_presets() -> tuple[Preset, ...]:
    # Imported on call: the preset parses its ruleset through the pick-ban domain, which imports this registry.
    from shared.disciplines.marvel_rivals.pick_ban import PRESETS

    return PRESETS


async def _native_ranks(
    session: AsyncSession, user_ids: Sequence[int], since: datetime | None = None
) -> dict[int, dict[str, int]]:
    from shared.disciplines.marvel_rivals.ranks import native_ranks

    return await native_ranks(session, user_ids, since)


def _native_rank_rows(members: Any, game: str) -> Any:
    from shared.disciplines.marvel_rivals.ranks import latest_rank_rows

    return latest_rank_rows(members, game)


_COLLECTION_HANDLERS = (
    "rank.user_history",
    "rank.game_account_history",
    "rank.user_current",
    "rank.fetch_log",
    "rank.stats",
    "rank.user_collection",
    "rank.collect",
    "rank.reenable_disabled",
)


def _configure_runtime(broker: Any, *, session_factory: Any, redis: Any) -> None:
    from shared.disciplines.marvel_rivals import collector

    collector.configure(session_factory=session_factory, redis=redis, broker=broker)


def _register_jobs(broker: Any, *, session_factory: Any, redis: Any, logger: Any) -> None:
    # Workers selecting another game must not load this collector's queues, HTTP client or scheduler.
    from shared.disciplines.marvel_rivals.jobs import register_jobs

    register_jobs(broker, session_factory=session_factory, redis=redis, logger=logger)


async def _start_jobs(*, session_factory: Any, redis: Any, logger: Any) -> None:
    from shared.disciplines.marvel_rivals.jobs import start_jobs

    await start_jobs(session_factory=session_factory, redis=redis, logger=logger)


def _stop_jobs() -> Awaitable[None]:
    from shared.disciplines.marvel_rivals.jobs import stop_jobs

    return stop_jobs()


def _collection_handler(name: str) -> CollectionHandler:
    async def handle(session: AsyncSession, user: AuthUser | None, data: dict[str, Any]) -> object:
        from shared.disciplines.marvel_rivals.handlers import HANDLERS

        return await HANDLERS[name](session, user, data)

    return handle


def _settings_schema(key: str) -> type[BaseModel] | None:
    from shared.disciplines.marvel_rivals import collector

    return collector.MarvelRivalsRankCollectionConfig if key == collector.SETTINGS_KEY else None


#: Reuse Overwatch's dimension code so the role vocabulary adds no new D99 token.
#: One collected rank stands for all three roles.
ROLE = DimensionSpec(
    "player_role",
    "Role",
    "single",
    True,
    (
        RoleSpec(
            "vanguard",
            "Vanguard",
            {"icon": "/disciplines/marvel_rivals/roles/vanguard.png"},
            names={"ru": "Авангард"},
        ),
        RoleSpec(
            "duelist",
            "Duelist",
            {"icon": "/disciplines/marvel_rivals/roles/duelist.png"},
            names={"ru": "Дуэлянт"},
        ),
        RoleSpec(
            "strategist",
            "Strategist",
            {"icon": "/disciplines/marvel_rivals/roles/strategist.png"},
            names={"ru": "Стратег"},
        ),
    ),
)
ROLE_QUEUE_6V6 = TeamFormatPreset(
    "role_queue_6v6",
    "6v6 role queue",
    6,
    6,
    dimensions=(FormatDimensionSpec("player_role", "enforced"),),
    rules=tuple(FormatRuleSpec("player_role", role.code, hard_min=2, hard_max=2) for role in ROLE.roles),
)
OPEN_6V6 = TeamFormatPreset(
    "open_6v6",
    "6v6 without roles",
    6,
    6,
    dimensions=(FormatDimensionSpec("player_role", "off"),),
)

SPEC = DisciplineSpec(
    "marvel_rivals",
    "Marvel Rivals",
    #: Sides swap within a map, as in Overwatch.
    sides=(),
    kinds={"character": "Hero", "map": "Map", "mode": "Mode"},
    character_classes=("vanguard", "duelist", "strategist"),
    #: A hero is unique within a team; both teams may field the same hero.
    character_uniqueness="team",
    native_ranks=_native_ranks,
    native_ladder=NATIVE_LADDER,
    native_rank_rows=_native_rank_rows,
    configure_runtime=_configure_runtime,
    register_jobs=_register_jobs,
    start_jobs=_start_jobs,
    stop_jobs=_stop_jobs,
    collection_handlers={name: _collection_handler(name) for name in _COLLECTION_HANDLERS},
    settings_schema=_settings_schema,
    dimensions=(ROLE,),
    team_format_presets=(ROLE_QUEUE_6V6, OPEN_6V6),
    flex=True,
    identity_provider=SocialProvider.MARVEL_RIVALS,
    short_name="MR",
    #: Official Steam client icon published from frontend/public/disciplines/marvel_rivals/icon.png.
    icon="assets/marvel_rivals/icon.png",
    catalog_sync=_catalog_sync,
    pick_ban_presets=_pick_ban_presets,
)
