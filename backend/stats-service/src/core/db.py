from shared.core.db import create_database_from_settings
from src.core import config

__all__ = ("async_engine", "async_session_maker", "get_async_session", "olap_engine", "olap_session_maker")

# The statistics reads are a few large ad-hoc aggregates over facts. jit=off: their plan cost crosses jit_above_cost and
# compiling costs 140-700ms against 13-20ms of execution. force_custom_plan: pgBouncer reuses server-side prepared
# statements across clients, and the generic plans Postgres switches to after five runs estimate these aggregates at
# one row (nested loops re-running whole subtrees, past the 30s statement timeout).
_SESSION_SETTINGS = {"jit": "off", "plan_cache_mode": "force_custom_plan"}
_db = create_database_from_settings(config.settings, name="stats", session_settings=_SESSION_SETTINGS)
# The reads that spill to disk at the oltp work_mem (compare, hero compare, hero stats, the tournament card, the
# character boards, records, achievements) and the admin recomputations run here: olap work_mem, and a pool without
# overflow that caps how many of them this process runs at once. ``src.rpc._common.olap`` hands a read one session.
_olap = create_database_from_settings(
    config.settings,
    name="stats",
    workload="olap",
    pool_size=config.settings.db_olap_pool_size,
    max_overflow=0,
    session_settings=_SESSION_SETTINGS,
)

async_engine = _db.async_engine
async_session_maker = _db.async_session_maker
get_async_session = _db.get_async_session
olap_engine = _olap.async_engine
olap_session_maker = _olap.async_session_maker
