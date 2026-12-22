from shared.core.db import create_database_from_settings
from src.core import config

__all__ = ("async_engine", "async_session_maker", "get_async_session")

_db = create_database_from_settings(config.settings, name="tournament")

async_engine = _db.async_engine
async_session_maker = _db.async_session_maker
get_async_session = _db.get_async_session
