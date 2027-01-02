"""A player merge must not strand ``encounter.team_member`` snapshots (D66).

The source player is deleted and its ``workspace_member`` rows cascade away; the
roster FK has no cascade, so the merge first hands the source's members (and the
seats on them) to the survivor. Real PostgreSQL; the case rolls back.
"""

import asyncio
from datetime import UTC, date, datetime, timedelta
from unittest import IsolatedAsyncioTestCase
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.errors import ApiHTTPException
from shared.models.encounter import Encounter, EncounterTeam, EncounterTeamMember, ScoringRule
from shared.models.mix import CustomGame, CustomGameLobby, CustomGameRound, CustomGameRoundMember
from shared.testing.db import create_test_async_engine, ensure_test_postgres
from src import schemas
from src.services.admin.user_merge import UserMergeService

_WINS_END = "games >= best_of or max_wins * 2 > best_of"


class UserMergeRosterTests(IsolatedAsyncioTestCase):
    loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self):
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.connection = await self.engine.connect()
        self.transaction = await self.connection.begin()
        self.session = AsyncSession(
            bind=self.connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
        )
        self.merges = UserMergeService()
        tag = uuid4().hex
        self.source = models.User(name=f"source-{tag}")
        self.target = models.User(name=f"target-{tag}")
        self.workspace = models.Workspace(name="Merge roster", slug=f"merge-roster-{tag}")
        self.session.add_all([self.source, self.target, self.workspace])
        await self.session.flush()
        tournament = models.Tournament(
            workspace_id=self.workspace.id,
            discipline="overwatch",
            name=tag,
            slug=tag,
            status=enums.TournamentStatus.LIVE,
        )
        rule = ScoringRule(workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula=_WINS_END)
        self.session.add_all([tournament, rule])
        await self.session.flush()
        self.tournament_id, self.rule_id = tournament.id, rule.id

    async def asyncTearDown(self):
        await self.session.close()
        await self.transaction.rollback()
        await self.connection.close()
        await self.engine.dispose()

    async def _seat(self, encounter_id, slot, member_id) -> EncounterTeamMember:
        team = EncounterTeam(encounter_id=encounter_id, tournament_id=self.tournament_id, slot=slot, name=f"T{slot}")
        self.session.add(team)
        await self.session.flush()
        seat = EncounterTeamMember(
            encounter_id=encounter_id,
            encounter_team_id=team.id,
            active=True,
            workspace_member_id=member_id,
            display_name_snapshot=f"m{member_id}",
        )
        self.session.add(seat)
        await self.session.flush()
        return seat

    async def _encounter(self, name) -> int:
        encounter = Encounter(
            workspace_id=self.workspace.id,
            discipline="overwatch",
            tournament_id=self.tournament_id,
            scoring_rule_id=self.rule_id,
            name=name,
            slot_count=2,
            status=enums.EncounterStatus.OPEN,
        )
        self.session.add(encounter)
        await self.session.flush()
        return encounter.id

    async def _merge(self) -> None:
        preview = await self.merges.preview_merge(
            self.session,
            schemas.UserMergePreviewRequest(source_user_id=self.source.id, target_user_id=self.target.id),
        )
        await self.merges.execute_merge(
            self.session,
            schemas.UserMergeExecuteRequest(
                source_user_id=self.source.id,
                target_user_id=self.target.id,
                preview_fingerprint=preview.preview_fingerprint,
                field_policy={},
                identity_selection={},
            ),
            operator_auth_user_id=None,
        )
        # The roster FK is DEFERRED: fire it now, as the outer commit would in production.
        await self.session.execute(sa.text("SET CONSTRAINTS ALL IMMEDIATE"))

    async def _owners(self) -> dict[str, int]:
        rows = await self.session.execute(
            sa.select(EncounterTeamMember.display_name_snapshot, models.WorkspaceMember.player_id)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == EncounterTeamMember.workspace_member_id)
            .where(EncounterTeamMember.encounter_id.in_(self._encounters))
        )
        return dict(rows.all())

    async def test_what_fans_were_told_about_the_source_is_not_told_again_about_the_survivor(self):
        event, day = models.FavoriteEvent, date(1970, 1, 1)

        def happened(player: models.User, kind: str, announced_at: datetime | None) -> models.FavoriteEvent:
            return event(
                tournament_id=self.tournament_id,
                player_id=player.id,
                kind=kind,
                day=day,
                occurred_at=datetime.now(UTC),
                announced_at=announced_at,
            )

        told = datetime.now(UTC)
        self.session.add_all(
            [
                happened(self.source, "favorite.registered", told),
                happened(self.source, "favorite.placed", None),
                happened(self.target, "favorite.placed", told),
                happened(self.source, "favorite.live", told),
                happened(self.target, "favorite.live", None),
                happened(self.source, "favorite.playing", None),
                happened(self.target, "favorite.playing", None),
            ]
        )
        await self.session.flush()
        target_id = self.target.id
        await self._merge()
        rows = await self.session.execute(
            sa.select(event.player_id, event.kind, event.announced_at)
            .where(event.tournament_id == self.tournament_id)
            .order_by(event.kind)
        )
        self.assertEqual(
            [
                (target_id, "favorite.live", told),
                (target_id, "favorite.placed", told),
                (target_id, "favorite.playing", None),
                (target_id, "favorite.registered", told),
            ],
            [tuple(row) for row in rows],
        )

    async def test_merging_a_rostered_player_without_a_survivor_member_repoints_the_member_row(self):
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        self.session.add(source_member)
        await self.session.flush()
        self._encounters = [await self._encounter("E1")]
        await self._seat(self._encounters[0], 1, source_member.id)

        await self._merge()

        self.assertEqual({f"m{source_member.id}": self.target.id}, await self._owners())
        self.assertEqual(
            self.target.id,
            await self.session.scalar(
                sa.select(models.WorkspaceMember.player_id).where(models.WorkspaceMember.id == source_member.id)
            ),
        )

    async def test_merging_onto_a_survivor_member_moves_seats_and_drops_a_duplicate_seat(self):
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        self.session.add_all([source_member, target_member])
        await self.session.flush()
        shared_encounter = await self._encounter("shared")
        own_encounter = await self._encounter("own")
        self._encounters = [shared_encounter, own_encounter]
        # Both sat in ``shared``: the source seat duplicates the survivor's and goes.
        await self._seat(shared_encounter, 1, source_member.id)
        survivor_seat = await self._seat(shared_encounter, 2, target_member.id)
        moved_seat = await self._seat(own_encounter, 1, source_member.id)

        await self._merge()

        seats = (
            await self.session.execute(
                sa.select(EncounterTeamMember.id, EncounterTeamMember.workspace_member_id).where(
                    EncounterTeamMember.encounter_id.in_(self._encounters)
                )
            )
        ).all()
        self.assertEqual(
            {(survivor_seat.id, target_member.id), (moved_seat.id, target_member.id)},
            set(seats),
        )
        self.assertIsNone(
            await self.session.scalar(
                sa.select(models.WorkspaceMember.id).where(models.WorkspaceMember.id == source_member.id)
            )
        )

    async def test_merging_onto_a_survivor_member_moves_custom_game_round_rows_and_drops_a_duplicate(self):
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        mix_rule = ScoringRule(workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula=_WINS_END)
        self.session.add_all([source_member, target_member, mix_rule])
        await self.session.flush()
        mix = CustomGame(workspace_id=self.workspace.id, name="Mix", scoring_rule_id=mix_rule.id)
        self.session.add(mix)
        await self.session.flush()
        rounds = []
        for name in ("shared", "own"):
            encounter = Encounter(
                workspace_id=self.workspace.id,
                discipline="overwatch",
                custom_game_id=mix.id,
                scoring_rule_id=mix_rule.id,
                name=name,
                slot_count=2,
                best_of=1,
                status=enums.EncounterStatus.OPEN,
            )
            self.session.add(encounter)
            await self.session.flush()
            self.session.add(CustomGameRound(encounter_id=encounter.id, lobby_index=0))
            rounds.append(encounter.id)
        await self.session.flush()
        shared_round, own_round = rounds
        self.session.add_all(
            [
                CustomGameRoundMember(encounter_id=shared_round, workspace_member_id=source_member.id, busy=True),
                CustomGameRoundMember(
                    encounter_id=shared_round, workspace_member_id=target_member.id, busy=False, rank_delta_applied=4
                ),
                CustomGameRoundMember(
                    encounter_id=own_round, workspace_member_id=source_member.id, busy=False, rank_delta_applied=-3
                ),
            ]
        )
        await self.session.flush()

        await self._merge()

        rows = (
            await self.session.execute(
                sa.select(
                    CustomGameRoundMember.encounter_id,
                    CustomGameRoundMember.workspace_member_id,
                    CustomGameRoundMember.rank_delta_applied,
                ).where(CustomGameRoundMember.encounter_id.in_(rounds))
            )
        ).all()
        self.assertEqual({(shared_round, target_member.id, 4), (own_round, target_member.id, -3)}, set(rows))

    async def test_custom_game_round_collision_keeps_the_seated_row_and_the_survivors_on_a_tie(self):
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        mix_rule = ScoringRule(workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula=_WINS_END)
        self.session.add_all([source_member, target_member, mix_rule])
        await self.session.flush()
        mix = CustomGame(workspace_id=self.workspace.id, name="Mix", scoring_rule_id=mix_rule.id)
        self.session.add(mix)
        await self.session.flush()
        rounds = []
        for name in ("seated-vs-busy", "both-busy", "both-seated"):
            encounter = Encounter(
                workspace_id=self.workspace.id,
                discipline="overwatch",
                custom_game_id=mix.id,
                scoring_rule_id=mix_rule.id,
                name=name,
                slot_count=2,
                best_of=1,
                status=enums.EncounterStatus.OPEN,
            )
            self.session.add(encounter)
            await self.session.flush()
            self.session.add(CustomGameRound(encounter_id=encounter.id, lobby_index=0))
            rounds.append(encounter.id)
        await self.session.flush()
        seated_vs_busy, both_busy, both_seated = rounds
        self.session.add_all(
            [
                CustomGameRoundMember(
                    encounter_id=seated_vs_busy, workspace_member_id=source_member.id, busy=False, rank_delta_applied=7
                ),
                CustomGameRoundMember(encounter_id=seated_vs_busy, workspace_member_id=target_member.id, busy=True),
                CustomGameRoundMember(encounter_id=both_busy, workspace_member_id=source_member.id, busy=True),
                CustomGameRoundMember(encounter_id=both_busy, workspace_member_id=target_member.id, busy=True),
                CustomGameRoundMember(
                    encounter_id=both_seated, workspace_member_id=source_member.id, busy=False, rank_delta_applied=1
                ),
                CustomGameRoundMember(
                    encounter_id=both_seated, workspace_member_id=target_member.id, busy=False, rank_delta_applied=2
                ),
            ]
        )
        await self.session.flush()

        await self._merge()

        rows = (
            await self.session.execute(
                sa.select(
                    CustomGameRoundMember.encounter_id,
                    CustomGameRoundMember.workspace_member_id,
                    CustomGameRoundMember.busy,
                    CustomGameRoundMember.rank_delta_applied,
                ).where(CustomGameRoundMember.encounter_id.in_(rounds))
            )
        ).all()
        self.assertEqual(
            {
                (seated_vs_busy, target_member.id, False, 7),
                (both_busy, target_member.id, True, None),
                (both_seated, target_member.id, False, 2),
            },
            set(rows),
        )

    async def _mix_draft_seats(self, status: str, *, seat_target: bool) -> tuple[models.WorkspaceMember, list[int]]:
        """A one-lobby mix whose draft (in ``status``) seats the source's member, and the target's too when asked.
        Returns the target's member and the seat ids, source seat first."""
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        mix_rule = ScoringRule(workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula=_WINS_END)
        self.session.add_all([source_member, target_member, mix_rule])
        await self.session.flush()
        mix = CustomGame(workspace_id=self.workspace.id, name="Mix", scoring_rule_id=mix_rule.id)
        self.session.add(mix)
        await self.session.flush()
        self.session.add(CustomGameLobby(custom_game_id=mix.id, lobby_index=0))
        await self.session.flush()
        draft = models.DraftSession(
            custom_game_id=mix.id, lobby_index=0, workspace_id=self.workspace.id, discipline="overwatch", status=status
        )
        self.session.add(draft)
        await self.session.flush()
        seats = [models.DraftPlayer(session_id=draft.id, workspace_member_id=source_member.id)]
        if seat_target:
            seats.append(models.DraftPlayer(session_id=draft.id, workspace_member_id=target_member.id))
        self.session.add_all(seats)
        await self.session.flush()
        self._draft_id = draft.id
        return target_member, [seat.id for seat in seats]

    async def _seat_members(self, seat_ids: list[int]) -> list[int]:
        rows = dict(
            (
                await self.session.execute(
                    sa.select(models.DraftPlayer.id, models.DraftPlayer.workspace_member_id).where(
                        models.DraftPlayer.id.in_(seat_ids)
                    )
                )
            ).all()
        )
        return [rows[seat_id] for seat_id in seat_ids]

    async def test_merging_onto_a_survivor_member_moves_a_mix_draft_seat(self):
        """A mix seat has no registration: its member is its only identity, so the merge moves it to the survivor
        before the duplicate member goes (the seat FK is NO ACTION, deferred)."""
        target_member, seat_ids = await self._mix_draft_seats(enums.DraftStatus.SETUP.value, seat_target=False)

        await self._merge()

        self.assertEqual([target_member.id], await self._seat_members(seat_ids))

    async def test_a_merge_refuses_two_seats_of_one_person_in_a_running_draft(self):
        """Both players seated in a live draft: the merge would leave one person two usable seats, so it is refused
        before any write and names the draft."""
        target_member, seat_ids = await self._mix_draft_seats(enums.DraftStatus.LIVE.value, seat_target=True)
        # Committed, so the merge's own rollback cannot hide what it would have changed.
        await self.session.commit()
        before = await self._seat_members(seat_ids)
        source_id = self.source.id

        with self.assertRaises(ApiHTTPException) as caught:
            await self._merge()

        self.assertEqual(409, caught.exception.status_code)
        self.assertEqual("merge_draft_seat_conflict", caught.exception.detail[0]["code"])
        self.assertIn(str(self._draft_id), caught.exception.detail[0]["msg"])
        self.assertEqual(before, await self._seat_members(seat_ids))
        self.assertIsNotNone(await self.session.scalar(sa.select(models.User.id).where(models.User.id == source_id)))

    async def test_a_finished_draft_keeps_both_seats_of_one_person_as_history(self):
        """A completed draft is history: both seats move onto the survivor and the merge goes through."""
        target_member, seat_ids = await self._mix_draft_seats(enums.DraftStatus.COMPLETED.value, seat_target=True)

        await self._merge()

        self.assertEqual([target_member.id, target_member.id], await self._seat_members(seat_ids))

    async def test_merging_onto_a_survivor_member_keeps_the_player_in_an_individual_swiss_pool(self):
        """The pool row cascades with the member: a merge mid-stage once left the pool a player short and stopped every
        later round. The source's row moves to the survivor; where the survivor already has one, theirs stays."""
        source_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target_member = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        stages = [
            models.Stage(
                tournament_id=self.tournament_id,
                scoring_rule_id=self.rule_id,
                name=name,
                stage_type=enums.StageType.INDIVIDUAL_SWISS,
            )
            for name in ("source only", "both")
        ]
        self.session.add_all([source_member, target_member, *stages])
        await self.session.flush()
        only, both = (stage.id for stage in stages)

        def row(stage_id: int, member_id: int, rank: int) -> models.PlayerStanding:
            return models.PlayerStanding(
                tournament_id=self.tournament_id,
                stage_id=stage_id,
                workspace_member_id=member_id,
                display_name=f"m{member_id}",
                role="damage",
                start_rank=rank,
                rank=rank,
            )

        self.session.add_all(
            [
                row(only, source_member.id, 3500),
                row(both, source_member.id, 1000),
                row(both, target_member.id, 2000),
                models.PlayerStandingPin(stage_id=only, workspace_member_id=source_member.id, position=1),
            ]
        )
        await self.session.flush()

        await self._merge()

        pool = await self.session.execute(
            sa.select(
                models.PlayerStanding.stage_id, models.PlayerStanding.workspace_member_id, models.PlayerStanding.rank
            ).where(models.PlayerStanding.stage_id.in_([only, both]))
        )
        self.assertEqual({(only, target_member.id, 3500), (both, target_member.id, 2000)}, set(pool.all()))
        pins = await self.session.execute(
            sa.select(models.PlayerStandingPin.stage_id, models.PlayerStandingPin.workspace_member_id).where(
                models.PlayerStandingPin.stage_id == only
            )
        )
        self.assertEqual([(only, target_member.id)], list(pins.all()))

    async def _members(self) -> tuple[models.WorkspaceMember, models.WorkspaceMember]:
        source = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.source.id)
        target = models.WorkspaceMember(workspace_id=self.workspace.id, player_id=self.target.id)
        self.session.add_all([source, target])
        await self.session.flush()
        return source, target

    async def _mix(
        self, *roster: int, seated: tuple[int, ...] = (), status: str = "balanced", legacy: bool = False
    ) -> int:
        """A one-lobby mix with these members on its roster, and ``seated`` in its stored lineup, captain first;
        ``legacy`` stores the lineup as documents older than the ``players`` map did."""
        rule = ScoringRule(workspace_id=self.workspace.id, preset="wins", game_formula="win", end_formula=_WINS_END)
        self.session.add(rule)
        await self.session.flush()
        mix = CustomGame(workspace_id=self.workspace.id, name="Mix", scoring_rule_id=rule.id, status=status)
        self.session.add(mix)
        await self.session.flush()
        uuids = [str(member) for member in seated]
        lineup = {
            "players": {uuid: {"name": "77", "ratings": {"tank": 2500}} for uuid in uuids},
            "variants": [
                {
                    "teams": [{"id": 1, "roster": {"tank": uuids}, "captain_member_id": next(iter(seated), None)}],
                    "benched": [],
                    "annotations": {"lane_matchup": {"teams": [[uuids]]}},
                }
            ],
        }
        if legacy:
            seats = [{"uuid": uuid, "name": "77", "all_ratings": {"tank": 2500}} for uuid in uuids]
            lineup = {"variants": [{"teams": [{"id": 1, "roster": {"tank": seats}}], "benched_players": []}]}
        self.session.add(
            CustomGameLobby(custom_game_id=mix.id, lobby_index=0, balance_result_json=lineup if seated else None)
        )
        self.session.add_all(
            models.CustomGamePlayer(custom_game_id=mix.id, workspace_member_id=member, sort_order=index)
            for index, member in enumerate(roster)
        )
        await self.session.flush()
        return mix.id

    async def test_two_members_of_one_workspace_merge_without_losing_anything(self):
        """Neither player has a login, so nothing here is saved by the auth merge. Where both have a row under one
        unique key the survivor's stays."""
        source_member, target_member = await self._members()
        source_id, target_id = self.source.id, self.target.id
        source_member.display_name = "Nick"
        target_member.observed_only = True
        now = datetime.now(UTC)
        fan = models.AuthUser(email=f"{uuid4().hex}@example.test", username=uuid4().hex)
        accounts = {
            name: models.SocialAccount(
                user_id=user_id, provider="battlenet", username=handle, username_normalized=handle
            )
            for name, user_id, handle in (
                ("source own", source_id, "own#1"),
                ("source twin", source_id, "twin#1"),
                ("target twin", target_id, "twin#1"),
            )
        }
        node, other_node = (
            models.FlowNode(tournament_id=self.tournament_id, kind="leaderboard", name=name, status="completed")
            for name in ("both", "source only")
        )
        roles = (
            await self.session.execute(
                sa.select(models.CatalogRole.id, models.CatalogRole.dimension_id)
                .order_by(models.CatalogRole.id)
                .limit(2)
            )
        ).all()
        self.assertEqual(2, len(roles))
        self.session.add_all([fan, *accounts.values(), node, other_node])
        await self.session.flush()
        twin_id, kept_twin_id = accounts["source twin"].id, accounts["target twin"].id

        def snapshot(user_id: int, account: str) -> models.UserRankSnapshot:
            return models.UserRankSnapshot(
                discipline="overwatch", user_id=user_id, social_account_id=accounts[account].id, handle=account
            )

        def career(account: str, character: str, digest: str) -> models.CareerSnapshot:
            return models.CareerSnapshot(
                discipline="overwatch",
                social_account_id=accounts[account].id,
                character=character,
                stats={},
                digest=digest,
            )

        def stream(user_id: int, stream_id: str) -> models.StreamSession:
            return models.StreamSession(
                tournament_id=self.tournament_id,
                user_id=user_id,
                channel="c",
                broadcaster_id="1",
                stream_id=stream_id,
                started_at=now,
                last_seen_at=now,
            )

        def placed(flow_node: models.FlowNode, member: models.WorkspaceMember, rank: int) -> models.FlowNodeResult:
            return models.FlowNodeResult(
                node_id=flow_node.id, port="ranking", rank=rank, workspace_member_id=member.id, state="final"
            )

        def rank(member: models.WorkspaceMember, role: int, value: int) -> models.MemberRank:
            return models.MemberRank(
                workspace_id=self.workspace.id,
                workspace_member_id=member.id,
                role_id=roles[role].id,
                dimension_id=roles[role].dimension_id,
                rank_value=value,
            )

        def hidden(member: models.WorkspaceMember, role: int, mu: float) -> models.MemberHiddenRating:
            return models.MemberHiddenRating(
                workspace_id=self.workspace.id,
                workspace_member_id=member.id,
                role_id=roles[role].id,
                dimension_id=roles[role].dimension_id,
                mu=mu,
                sigma=1.0,
            )

        other_tournament = models.Tournament(
            workspace_id=self.workspace.id,
            discipline="overwatch",
            name=uuid4().hex,
            slug=uuid4().hex,
            status=enums.TournamentStatus.COMPLETED,
        )
        year = 1900
        self.session.add_all([other_tournament, models.RecapSeason(year=year, built_on=date(1901, 1, 2), scopes={})])
        await self.session.flush()
        self.session.add_all(
            [
                snapshot(source_id, "source own"),
                snapshot(source_id, "source twin"),
                snapshot(target_id, "target twin"),
                career("source twin", "ana", "source"),
                career("source twin", "mercy", "source"),
                career("target twin", "ana", "target"),
                stream(source_id, "s1"),
                stream(target_id, "s2"),
                placed(node, source_member, 1),
                placed(node, target_member, 2),
                placed(other_node, source_member, 1),
                models.ParticipantResult(
                    tournament_id=self.tournament_id, workspace_member_id=source_member.id, placement=1, field_size=9
                ),
                models.ParticipantResult(
                    tournament_id=self.tournament_id, workspace_member_id=target_member.id, placement=2, field_size=9
                ),
                models.ParticipantResult(
                    tournament_id=other_tournament.id, workspace_member_id=source_member.id, placement=3, field_size=9
                ),
                rank(source_member, 0, 1000),
                rank(target_member, 0, 2000),
                rank(source_member, 1, 3000),
                hidden(source_member, 0, 1.0),
                hidden(target_member, 0, 2.0),
                hidden(source_member, 1, 3.0),
                models.FavoritePlayer(auth_user_id=fan.id, player_id=source_id),
                models.RecapProfile(
                    year=year,
                    player_id=source_id,
                    stories={
                        scope: {"id": str(source_id), "name": "Source", "partner": {"id": "7", "name": "Ally"}}
                        for scope in ("all", "12")
                    },
                ),
                models.RecapShare(
                    owner_id=fan.id, year=year, scope="all", kind="personal", player_id=source_id, token="t", card={}
                ),
            ]
        )
        both, own = await self._mix(source_member.id, target_member.id), await self._mix(source_member.id)
        await self.session.flush()

        preview = await self.merges.preview_merge(
            self.session, schemas.UserMergePreviewRequest(source_user_id=source_id, target_user_id=target_id)
        )
        self.assertEqual(2, preview.affected_counts["rank.rank_snapshot.user_id"])
        self.assertEqual(2, preview.affected_counts["mix.player.workspace_member_id"])
        result = await self.merges.execute_merge(
            self.session,
            schemas.UserMergeExecuteRequest(
                source_user_id=source_id,
                target_user_id=target_id,
                preview_fingerprint=preview.preview_fingerprint,
                field_policy={},
                identity_selection={"social_account_ids": [accounts["source own"].id, twin_id]},
            ),
            operator_auth_user_id=None,
        )
        await self.session.execute(sa.text("SET CONSTRAINTS ALL IMMEDIATE"))
        self.assertEqual([twin_id], result.identity_results.deduped)

        async def found(*columns, where) -> list[tuple]:
            return sorted(tuple(row) for row in await self.session.execute(sa.select(*columns).where(where)))

        snapshots, careers, streams = models.UserRankSnapshot, models.CareerSnapshot, models.StreamSession
        self.assertEqual(
            [("source own", target_id), ("source twin", target_id), ("target twin", target_id)],
            await found(snapshots.handle, snapshots.user_id, where=snapshots.user_id.in_((source_id, target_id))),
        )
        self.assertEqual(
            [("ana", "target"), ("mercy", "source")],
            await found(careers.character, careers.digest, where=careers.social_account_id == kept_twin_id),
        )
        self.assertEqual(
            [("s1", target_id), ("s2", target_id)],
            await found(streams.stream_id, streams.user_id, where=streams.tournament_id == self.tournament_id),
        )
        member_id = target_member.id
        for model, other, expected in (
            (models.FlowNodeResult, models.FlowNodeResult.node_id, [(node.id, 2), (other_node.id, 1)]),
            (
                models.ParticipantResult,
                models.ParticipantResult.tournament_id,
                [(self.tournament_id, 2), (other_tournament.id, 3)],
            ),
            (models.MemberRank, models.MemberRank.role_id, [(roles[0].id, 2000), (roles[1].id, 3000)]),
            (models.MemberHiddenRating, models.MemberHiddenRating.role_id, [(roles[0].id, 2.0), (roles[1].id, 3.0)]),
            (models.CustomGamePlayer, models.CustomGamePlayer.custom_game_id, [(both, 1), (own, 0)]),
        ):
            value = {
                models.FlowNodeResult: models.FlowNodeResult.rank,
                models.ParticipantResult: models.ParticipantResult.placement,
                models.MemberRank: models.MemberRank.rank_value,
                models.MemberHiddenRating: models.MemberHiddenRating.mu,
                models.CustomGamePlayer: models.CustomGamePlayer.sort_order,
            }[model]
            with self.subTest(model.__name__):
                self.assertEqual(expected, await found(other, value, where=model.workspace_member_id == member_id))
        favorite, share, profile = models.FavoritePlayer, models.RecapShare, models.RecapProfile
        self.assertEqual([(target_id,)], await found(favorite.player_id, where=favorite.auth_user_id == fan.id))
        self.assertEqual([(target_id,)], await found(share.player_id, where=share.owner_id == fan.id))
        recap = (
            await self.session.execute(sa.select(profile.player_id, profile.stories).where(profile.year == year))
        ).one()
        story = {"id": str(target_id), "name": "Source", "partner": {"id": "7", "name": "Ally"}}
        self.assertEqual((target_id, {"all": story, "12": story}), tuple(recap))
        member = models.WorkspaceMember
        self.assertEqual(
            [(member_id, "Nick", False)],
            await found(member.id, member.display_name, member.observed_only, where=member.player_id == target_id),
        )

    async def test_a_seat_in_a_mix_lineup_becomes_the_survivors(self):
        """A lobby's stored lineup names members by id: left on the source, recording its match would fail."""
        source_member, target_member = await self._members()
        source_id, target_id = source_member.id, target_member.id
        running = await self._mix(source_id, target_id, seated=(source_id,))
        finished = await self._mix(source_id, target_id, seated=(source_id, target_id), status="completed")

        await self._merge()

        lineups = dict(
            (
                await self.session.execute(
                    sa.select(CustomGameLobby.custom_game_id, CustomGameLobby.balance_result_json).where(
                        CustomGameLobby.custom_game_id.in_((running, finished))
                    )
                )
            ).all()
        )
        uuid = str(target_id)
        self.assertEqual({uuid: {"name": "77", "ratings": {"tank": 2500}}}, lineups[running]["players"])
        variant = lineups[running]["variants"][0]
        self.assertEqual({"id": 1, "roster": {"tank": [uuid]}, "captain_member_id": target_id}, variant["teams"][0])
        self.assertEqual([[[uuid]]], variant["annotations"]["lane_matchup"]["teams"])
        # Both sat there: a finished lineup is history and is not rewritten into one person twice.
        self.assertEqual({str(source_id), uuid}, set(lineups[finished]["players"]))

    async def test_a_seat_in_a_lineup_older_than_the_players_map_becomes_the_survivors(self):
        source_member, target_member = await self._members()
        mix_id = await self._mix(source_member.id, seated=(source_member.id,), legacy=True)

        await self._merge()

        lineup = await self.session.scalar(
            sa.select(CustomGameLobby.balance_result_json).where(CustomGameLobby.custom_game_id == mix_id)
        )
        seat = {"uuid": str(target_member.id), "name": "77", "all_ratings": {"tank": 2500}}
        self.assertEqual([seat], lineup["variants"][0]["teams"][0]["roster"]["tank"])

    async def _assert_two_seats_refused(self, mix_id: int) -> None:
        source_id = self.source.id
        await self.session.commit()
        with self.assertRaises(ApiHTTPException) as caught:
            await self._merge()
        self.assertEqual("merge_mix_seat_conflict", caught.exception.detail[0]["code"])
        self.assertIn(str(mix_id), caught.exception.detail[0]["msg"])
        self.assertIsNotNone(await self.session.scalar(sa.select(models.User.id).where(models.User.id == source_id)))

    async def test_a_merge_refuses_two_seats_of_one_person_in_a_running_mix(self):
        source_member, target_member = await self._members()
        both = (source_member.id, target_member.id)
        await self._assert_two_seats_refused(await self._mix(*both, seated=both))

    async def test_a_merge_refuses_two_seats_in_a_lineup_older_than_the_players_map(self):
        source_member, target_member = await self._members()
        both = (source_member.id, target_member.id)
        await self._assert_two_seats_refused(await self._mix(*both, seated=both, legacy=True))

    async def test_a_merge_refuses_a_seat_in_one_lobby_and_a_draft_in_another(self):
        """A lobby plays whoever its draft holds, so one person would be in both."""
        source_member, target_member = await self._members()
        mix_id = await self._mix(source_member.id, target_member.id, seated=(target_member.id,))
        self.session.add(CustomGameLobby(custom_game_id=mix_id, lobby_index=1))
        await self.session.flush()
        draft = models.DraftSession(
            custom_game_id=mix_id,
            lobby_index=1,
            workspace_id=self.workspace.id,
            discipline="overwatch",
            status=enums.DraftStatus.LIVE.value,
        )
        self.session.add(draft)
        await self.session.flush()
        self.session.add(models.DraftPlayer(session_id=draft.id, workspace_member_id=source_member.id))
        await self.session.flush()

        await self._assert_two_seats_refused(mix_id)

    async def test_what_either_player_hid_stays_hidden(self):
        """The source's play sessions and broadcasts move onto a profile that shows its own: they must not go public."""
        self.source.sessions_visible = self.source.stream_visible = False
        await self.session.flush()
        target_id = self.target.id

        await self._merge()

        user = models.User
        self.assertEqual(
            (False, False),
            tuple(
                (
                    await self.session.execute(
                        sa.select(user.sessions_visible, user.stream_visible).where(user.id == target_id)
                    )
                ).one()
            ),
        )

    async def _merge_twins(self, *, moved: bool) -> tuple[int, schemas.UserMergeExecuteResponse]:
        """Both players have one Battle.net account; the source's was read a day later and found closed."""
        source, target = (
            models.SocialAccount(user_id=user.id, provider="battlenet", username="twin#1", username_normalized="twin#1")
            for user in (self.source, self.target)
        )
        self.session.add_all([source, target])
        await self.session.flush()
        now = datetime.now(UTC)
        for account, days, digest in ((source, 1, "later"), (target, 2, "earlier")):
            read_at = now - timedelta(days=days)
            self.session.add_all(
                [
                    models.GameAccountProfile(
                        discipline="overwatch",
                        social_account_id=account.id,
                        fetched_at=read_at,
                        is_public=digest == "earlier",
                    ),
                    models.CareerSnapshot(
                        discipline="overwatch",
                        social_account_id=account.id,
                        character="ana",
                        stats={},
                        digest=digest,
                        captured_at=read_at,
                    ),
                ]
            )
        self.session.add_all(
            models.UserRankSnapshot(
                discipline="overwatch", user_id=self.source.id, social_account_id=source.id, handle="twin#1"
            )
            for _ in range(3)
        )
        await self.session.flush()
        preview = await self.merges.preview_merge(
            self.session,
            schemas.UserMergePreviewRequest(source_user_id=self.source.id, target_user_id=self.target.id),
        )
        self.assertEqual([3], [account.rank_snapshots for account in preview.source.social_accounts])
        result = await self.merges.execute_merge(
            self.session,
            schemas.UserMergeExecuteRequest(
                source_user_id=self.source.id,
                target_user_id=self.target.id,
                preview_fingerprint=preview.preview_fingerprint,
                field_policy={},
                identity_selection={"social_account_ids": [source.id] if moved else []},
            ),
            operator_auth_user_id=None,
        )
        return target.id, result

    async def test_the_later_read_of_one_game_account_stays(self):
        """An older public read must not reopen a career its owner has closed since."""
        account_id, result = await self._merge_twins(moved=True)

        profile, career = models.GameAccountProfile, models.CareerSnapshot
        self.assertEqual(
            [False],
            list(
                await self.session.scalars(sa.select(profile.is_public).where(profile.social_account_id == account_id))
            ),
        )
        self.assertEqual(
            ["later"],
            list(await self.session.scalars(sa.select(career.digest).where(career.social_account_id == account_id))),
        )
        self.assertEqual(3, result.affected_counts["rank.rank_snapshot.user_id"])
        self.assertEqual(0, result.affected_counts["rank.rank_snapshot.discarded"])

    async def test_rank_history_of_an_account_left_behind_is_reported_as_deleted(self):
        _, result = await self._merge_twins(moved=False)

        self.assertEqual(0, result.affected_counts["rank.rank_snapshot.user_id"])
        self.assertEqual(3, result.affected_counts["rank.rank_snapshot.discarded"])
        audit = await self.session.get(models.UserMergeAudit, result.audit_id)
        self.assertEqual(3, audit.affected_counts_json["rank.rank_snapshot.discarded"])

    async def test_one_achievement_earned_in_two_encounters_keeps_both(self):
        """A series achievement has one row per encounter: the source's own series is no duplicate of the survivor's."""
        source_member, target_member = await self._members()
        rule = models.AchievementRule(
            workspace_id=self.workspace.id,
            slug="series",
            name="Series",
            description_ru="",
            description_en="",
            discipline="overwatch",
            category="match",
            scope="match",
            grain="user_encounter",
            condition_tree={},
        )
        self.session.add(rule)
        await self.session.flush()
        result = models.AchievementEvaluationResult
        encounters = [await self._encounter("source"), await self._encounter("target")]
        self.session.add_all(
            result(
                achievement_rule_id=rule.id,
                workspace_member_id=member.id,
                tournament_id=self.tournament_id,
                encounter_id=encounter_id,
                rule_version=1,
            )
            for member, encounter_id in zip((source_member, target_member), encounters, strict=True)
        )
        await self.session.flush()

        await self._merge()

        kept = await self.session.scalars(
            sa.select(result.encounter_id)
            .where(result.workspace_member_id == target_member.id)
            .order_by(result.encounter_id)
        )
        self.assertEqual(encounters, list(kept))
