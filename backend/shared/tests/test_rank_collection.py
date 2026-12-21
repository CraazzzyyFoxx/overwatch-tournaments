"""Per-account rank RPC contracts, including the SQL that decides which snapshots reach the wire."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy.dialects import postgresql

from shared.core.errors import BaseAPIException
from shared.core.social import SocialProvider
from shared.repository.ranks import RankAccountStateRepository, RankFetchLogRepository
from shared.schemas.settings import RankCollectionConfig

NOW = datetime(2026, 12, 1, tzinfo=UTC)


@pytest.fixture(
    params=[
        ("lol", SocialProvider.RIOT, "invalid riot id"),
        ("deadlock", SocialProvider.STEAM, "invalid steam account id"),
        ("marvel_rivals", SocialProvider.MARVEL_RIVALS, "invalid marvel rivals uid"),
    ],
    ids=["lol", "deadlock", "marvel_rivals"],
)
def game(request):
    code, provider, invalid = request.param
    module = import_module(f"shared.disciplines.{code}.handlers")
    return SimpleNamespace(
        code=code, provider=provider, invalid=invalid, handlers=module.HANDLERS, collector=module.collector
    )


def _rows(*rows):
    return SimpleNamespace(all=lambda: rows)


def _snapshot(row_id, queue, value, at=NOW):
    return SimpleNamespace(
        id=row_id,
        social_account_id=9,
        handle="player",
        queue=queue,
        captured_at=at,
        rank_value=value,
        division="gold",
        tier=2,
        is_ranked=True,
        season=4,
        lp=51,
        wins=18,
        losses=7,
    )


def _point(game, value, at=NOW):
    point = {"captured_at": at, "rank_value": value, "division": "gold", "tier": 2, "is_ranked": True, "season": 4}
    if game.code != "deadlock":
        point.update(lp=51, wins=18, losses=7)
    return point


def _assert_latest_pick(game, query, *, current=False):
    sql = str(query.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    keys = "rank.rank_snapshot.social_account_id"
    if game.code == "lol":
        keys += ", rank.rank_snapshot.queue"
    order = f"{keys}, rank.rank_snapshot.captured_at DESC"
    if game.code == "marvel_rivals" or (game.code == "deadlock" and current):
        order += ", rank.rank_snapshot.id DESC"
    assert f"DISTINCT ON ({keys})" in sql
    assert sql.endswith(f"ORDER BY {order}")
    assert f"discipline = '{game.code}'" in sql
    return sql


@pytest.mark.parametrize("method", ["rank.user_history", "rank.game_account_history"])
def test_history_opens_each_series_and_preserves_its_tie_break(game, method):
    before = NOW - timedelta(days=2)
    opening = _snapshot(1, "solo", 90, before)
    window = [_snapshot(3, "solo", 80), _snapshot(2, "solo", 70), _snapshot(4, "flex", 50, NOW - timedelta(hours=1))]
    session = SimpleNamespace(scalars=AsyncMock(side_effect=[_rows(*window), _rows(opening)]))
    data = {"id": 9, "query": {"date_from": [(NOW - timedelta(days=1)).isoformat()], "date_to": [NOW.isoformat()]}}
    result = asyncio.run(game.handlers[method](session, None, data))
    by_user = method == "rank.user_history"
    sql = _assert_latest_pick(game, session.scalars.await_args.args[0])
    assert (".user_id = 9" if by_user else ".social_account_id = 9") in sql
    assert "captured_at < '2026-11-30" in sql
    assert result.user_id == (9 if by_user else None)
    assert [s.queue for s in result.series] == (["flex", "solo"] if game.code == "lol" else [None])
    points = [_point(game, 90, before)]
    if game.code == "lol":
        assert result.series[0].current.rank_value == 50
    else:
        points.append(_point(game, 50, NOW - timedelta(hours=1)))
    points.extend(_point(game, v) for v in ((70, 80) if game.code == "marvel_rivals" else (80, 70)))
    assert result.series[-1].model_dump(exclude_unset=True) == {
        "social_account_id": 9,
        "handle": "player",
        "role": None,
        "platform": None,
        "queue": "solo" if game.code == "lol" else None,
        "points": points,
        "current": points[-1],
        "peak_rank_value": 90,
        "latest_captured_at": NOW,
    }


def test_current_rank_fields_and_distinct_order(game):
    session = SimpleNamespace(scalars=AsyncMock(return_value=_rows(_snapshot(3, "solo", 80))))
    result = asyncio.run(game.handlers["rank.user_current"](session, None, {"id": 7}))
    assert ".user_id = 7" in _assert_latest_pick(game, session.scalars.await_args.args[0], current=True)
    assert result.model_dump(exclude={"generated_at"}, exclude_unset=True) == {
        "user_id": 7,
        "ranks": [
            {
                "social_account_id": 9,
                "handle": "player",
                "role": None,
                "platform": None,
                "queue": "solo" if game.code == "lol" else None,
                **_point(game, 80),
            }
        ],
    }


def test_workspace_reads_and_updates_remain_provider_scoped(game, monkeypatch):
    user = SimpleNamespace(is_active=True, has_workspace_permission=Mock(return_value=True))
    data = {"id": 7, "query": {"workspace_id": ["42"]}, "payload": {"user_id": 7, "social_account_ids": [9]}}
    session = SimpleNamespace(commit=AsyncMock())
    config = RankCollectionConfig(enabled=True)
    monkeypatch.setattr(game.collector, "collection_config", AsyncMock(return_value=config))
    trigger = AsyncMock(return_value=1)
    monkeypatch.setattr(game.collector, "trigger_collection", trigger)
    counts = AsyncMock(
        return_value={
            "total": 12,
            "never_checked": 2,
            "by_status": {"ok": 8},
            "by_tier": {1: 4},
            "coverage_24h": 7,
            "coverage_7d": 8,
            "last_success_at": NOW,
            "fetch_24h": {"ok": 4, "error": 1, "rate_limited": 1},
            "invalid_handles_24h": 1,
        }
    )
    statuses = AsyncMock(return_value=[{"social_account_id": 9, "handle": "p", "status": "ok"}])
    logs = AsyncMock(
        return_value=[
            {
                "id": 4,
                "social_account_id": 9,
                "handle": "p",
                "status": "ok",
                "source": "manual",
                "error": None,
                "snapshots_written": 1,
                "created_at": NOW,
            }
        ]
    )
    reenable = AsyncMock(return_value=3)
    monkeypatch.setattr(RankAccountStateRepository, "collection_stats", counts)
    monkeypatch.setattr(RankAccountStateRepository, "user_collection", statuses)
    monkeypatch.setattr(RankAccountStateRepository, "reenable_disabled", reenable)
    monkeypatch.setattr(RankFetchLogRepository, "list_recent", logs)
    scope = {"provider": game.provider, "workspace_id": 42}
    stats = asyncio.run(game.handlers["rank.stats"](session, user, data))
    user.has_workspace_permission.assert_called_once_with(42, "rank", "read")
    counts.assert_awaited_once_with(session, discipline=game.code, invalid_error=game.invalid, **scope)
    assert (stats.tier0, stats.tier1, stats.tier2, stats.fetch_24h_total, stats.error_rate_24h) == (0, 4, 0, 6, 0.3333)
    assert (stats.invalid_handles_24h, stats.upstream_base_url) == (1, game.collector.rank_client.base_url)
    assert asyncio.run(game.handlers["rank.user_collection"](session, user, data))[0].status == "ok"
    statuses.assert_awaited_once_with(session, 7, **scope)
    assert asyncio.run(game.handlers["rank.fetch_log"](session, user, data))[0].snapshots_written == 1
    logs.assert_awaited_once_with(
        session, discipline=game.code, status=None, source=None, before_id=None, limit=50, **scope
    )
    assert asyncio.run(game.handlers["rank.collect"](session, user, data)).model_dump() == {"enqueued": 1}
    user.has_workspace_permission.assert_called_with(42, "rank", "update")
    trigger.assert_awaited_once_with(session, user_id=7, social_account_ids=[9], workspace_id=42)
    result = asyncio.run(game.handlers["rank.reenable_disabled"](session, user, data))
    assert result.model_dump() == {"reenabled": 3}
    reenable.assert_awaited_once_with(
        session,
        discipline=game.code,
        interval_seconds=config.interval_seconds,
        only_previously_succeeded=False,
        **scope,
    )
    session.commit.assert_awaited_once()
    user.has_workspace_permission.return_value = False
    with pytest.raises(BaseAPIException) as exc:
        asyncio.run(game.handlers["rank.collect"](session, user, data))
    assert exc.value.status_code == 403
    trigger.assert_awaited_once()


def test_invalid_handle_backoff_disables_and_success_recovers(game):
    config = RankCollectionConfig(max_consecutive_failures=2, jitter_fraction=0)
    state = SimpleNamespace(consecutive_failures=0)
    for _ in range(2):
        if game.code == "lol":
            game.collector.mark_failure(
                state, now=NOW, config=config, status="error", error=game.invalid, transient=False
            )
        else:
            game.collector.mark_invalid(state, now=NOW, config=config)
        if state.consecutive_failures == 1:
            assert state.next_eligible_at == NOW + timedelta(seconds=config.backoff_base_seconds)
    assert (state.status, state.last_error, state.next_eligible_at) == ("disabled", game.invalid, None)
    game.collector.mark_ok(state, now=NOW, config=config)
    assert (state.status, state.last_success_at, state.consecutive_failures, state.last_error) == ("ok", NOW, 0, None)
    assert state.next_eligible_at == NOW + timedelta(seconds=config.interval_seconds)


def test_tick_paces_per_request_or_batch_and_returns_dispatched_count(game, monkeypatch):
    collector = game.collector
    session = AsyncMock()
    session.scalar.return_value = 100_000
    session.__aenter__.return_value = session
    config = RankCollectionConfig(
        scope="all", enabled=True, interval_seconds=60, rate_limit_per_minute=50, batch_size=100
    )
    if game.code == "marvel_rivals":
        monkeypatch.setattr(collector, "api_key", lambda: "configured")
    monkeypatch.setattr(collector, "collection_config", AsyncMock(return_value=config))
    monkeypatch.setattr(collector, "acquire_distributed_lock", AsyncMock(return_value="leader"))
    release = AsyncMock()
    monkeypatch.setattr(collector, "release_distributed_lock", release)
    seed = AsyncMock(return_value=2)
    claim = AsyncMock(return_value=[SimpleNamespace(social_account_id=n) for n in (10, 11)])
    monkeypatch.setattr(collector._states, "bulk_seed_missing", seed)
    monkeypatch.setattr(collector._states, "claim_due", claim)
    enqueue = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(collector, "enqueue_fetch", enqueue)
    redis = object()
    count = asyncio.run(collector.run_collection_tick(redis=redis, session_factory=lambda: session))
    release.assert_awaited_once_with(redis, "leader")
    assert seed.await_args.kwargs["provider"] == game.provider
    assert seed.await_args.kwargs["tagged_only"] is False
    assert claim.await_args.kwargs["discipline"] == game.code
    session.commit.assert_awaited_once()
    if game.code == "deadlock":
        assert claim.await_args.kwargs["limit"] == 100
        enqueue.assert_awaited_once_with([10, 11], broker=None)
        assert count == 2
    else:
        assert claim.await_args.kwargs["limit"] == 25
        assert [call.args[0].social_account_id for call in enqueue.await_args_list] == [10, 11]
        assert count == 1
