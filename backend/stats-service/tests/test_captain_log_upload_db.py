"""A captain uploads their own tournament match's logs without ``log.create`` (against migrated PostgreSQL): the live
captain of an active seat, or the snapshot captain of a teamless seat, and no one else. Same ``environment`` harness
as ``test_stats_ingest_db.py``."""

from __future__ import annotations

import asyncio

import sqlalchemy as sa

from shared import models
from shared.rpc.identity import rehydrate_user
from src.core import auth
from tests.test_stats_ingest_db import environment


async def _account(env, player_id: int, tag: str) -> int:
    async with env.sf() as session:
        account = models.AuthUser(email=f"{tag}@example.test", username=tag, is_active=True)
        session.add(account)
        await session.flush()
        await session.execute(sa.update(models.User).where(models.User.id == player_id).values(auth_user_id=account.id))
        await session.commit()
        return account.id


async def _captains(env, account_id: int, *, tournament_id: int | None = None) -> bool:
    user = rehydrate_user({"sub": account_id, "username": "captain", "is_superuser": False, "workspaces": []})
    async with env.sf() as session:
        return await auth.captains_tournament_encounter(
            session, user, tournament_id=tournament_id or env.tournament, encounter_id=env.encounter
        )


def test_only_a_seated_captain_of_this_tournament_encounter_qualifies(stats_parity_database, monkeypatch) -> None:
    async def scenario() -> None:
        async with environment(stats_parity_database, monkeypatch, with_game=False) as env:
            home, away = env.teams  # The harness seats Away active and Home inactive.
            async with env.sf() as session:
                await session.execute(
                    sa.update(models.Team).where(models.Team.id == away).values(captain_id=env.users["IngestA0"])
                )
                await session.execute(
                    sa.update(models.Team).where(models.Team.id == home).values(captain_id=env.users["IngestH0"])
                )
                await session.commit()
            captain = await _account(env, env.users["IngestA0"], "cap-away")
            benched = await _account(env, env.users["IngestH0"], "cap-home")
            player = await _account(env, env.users["IngestA1"], "player-away")

            ok = await _captains(env, captain)
            diag = None
            if not ok:
                async with env.sf() as session:
                    diag = {
                        "env": {k: getattr(env, k) for k in ("tournament", "encounter", "teams", "participants")},
                        "captain_auth": captain,
                        "users": (
                            await session.execute(
                                sa.text(
                                    'select id, auth_user_id from players."user" where auth_user_id is not null order by id'
                                )
                            )
                        ).all(),
                        "teams": (
                            await session.execute(
                                sa.text("select id, captain_id, tournament_id from tournament.team where id = any(:t)"),
                                {"t": list(env.teams)},
                            )
                        ).all(),
                        "seats": (
                            await session.execute(
                                sa.text(
                                    "select id, team_id, active, encounter_id from encounter.team where encounter_id=:e"
                                ),
                                {"e": env.encounter},
                            )
                        ).all(),
                        "enc": (
                            await session.execute(
                                sa.text("select id, tournament_id from encounter.encounter where id=:e"),
                                {"e": env.encounter},
                            )
                        ).all(),
                        "fn": repr(auth.captains_tournament_encounter),
                    }
            assert ok, diag
            assert not await _captains(env, benched)
            assert not await _captains(env, player)
            assert not await _captains(env, captain, tournament_id=env.tournament + 1_000_000)

            # A teamless seat (an individual-Swiss round team) is captained through its roster snapshot.
            async with env.sf() as session:
                await session.execute(
                    sa.update(models.EncounterTeam)
                    .where(models.EncounterTeam.encounter_id == env.encounter, models.EncounterTeam.active.is_(True))
                    .values(team_id=None)
                )
                await session.execute(
                    sa.update(models.EncounterTeamMember)
                    .where(models.EncounterTeamMember.workspace_member_id == env.members["IngestA1"])
                    .values(is_captain=True)
                )
                await session.commit()
            assert await _captains(env, player)
            assert not await _captains(env, captain)

    asyncio.run(scenario())
