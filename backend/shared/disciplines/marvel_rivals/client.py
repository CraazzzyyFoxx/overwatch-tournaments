"""Client for RivalsTracker: the API behind rivalstracker.com, undocumented and without a key."""

from __future__ import annotations

from functools import cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from shared.clients.http_client import ResilientHttpClient

__all__ = (
    "RIVALS_TRACKER",
    "RIVALS_TRACKER_API",
    "MarvelRivalsSettings",
    "marvel_rivals_client",
    "settings",
    "user_agent",
)

RIVALS_TRACKER = "https://rivalstracker.com"
RIVALS_TRACKER_API = "https://api.rivalstracker.com/api"


class MarvelRivalsSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", ".env.prod"), env_file_encoding="utf-8", extra="ignore")

    marvel_rivals_requests_per_minute: int = Field(default=30, ge=2, le=6000)
    public_site_url: str | None = None


@cache
def settings() -> MarvelRivalsSettings:
    return MarvelRivalsSettings()


def user_agent() -> str:
    """Nobody agreed to these requests in advance, so each one tells the source who to write to."""
    site = settings().public_site_url
    return f"OWT (+{site})" if site else "OWT"


def marvel_rivals_client() -> ResilientHttpClient:
    # One attempt: the shared window counts requests, and a failed fetch has a backoff of its own.
    return ResilientHttpClient(RIVALS_TRACKER_API, timeout=15.0, max_retries=1, headers={"User-Agent": user_agent()})
