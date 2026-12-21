"""Client for unofficial marvelrivalsapi.com. A key is required; it goes only in a header.

ResilientHttpClient logs method, host and path, never the key.
"""

from __future__ import annotations

from functools import cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from shared.clients.http_client import ResilientHttpClient

__all__ = ("MARVEL_RIVALS_API", "MarvelRivalsSettings", "api_key", "marvel_rivals_client", "settings")

MARVEL_RIVALS_API = "https://marvelrivalsapi.com"


class MarvelRivalsSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", ".env.prod"), env_file_encoding="utf-8", extra="ignore")

    marvel_rivals_api_key: str | None = None
    marvel_rivals_requests_per_minute: int = Field(default=30, ge=2, le=6000)


@cache
def settings() -> MarvelRivalsSettings:
    return MarvelRivalsSettings()


def api_key() -> str | None:
    return settings().marvel_rivals_api_key


def marvel_rivals_client(*, timeout: float = 15.0, max_retries: int = 3) -> ResilientHttpClient:
    key = api_key()
    return ResilientHttpClient(
        MARVEL_RIVALS_API, timeout=timeout, max_retries=max_retries, headers={"x-api-key": key} if key else None
    )
