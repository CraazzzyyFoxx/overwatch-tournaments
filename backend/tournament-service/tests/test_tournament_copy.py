"""A tournament created with ``copy_from_id``: the past one's setup, nothing that was entered or played (test Postgres)."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from copy import deepcopy
from dataclasses import replace
from datetime import UTC, date, datetime
from typing import Any
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from loguru import logger

from shared import models
from shared.core import enums
from shared.core.db import Base
from shared.domain.flow.validate import validate_flow
from shared.domain.forms import FormSchema
from shared.models.stats.discord_channel import TournamentDiscordChannel
from shared.rpc.crud import CrudDispatcher
from shared.services.team_format import save_tournament_format, tournament_format
from src import schemas
from src.rpc import _helpers as rpc_helpers
from src.rpc import admin_misc
from src.services.admin.registry import REGISTRY
from src.services.admin.stage import stage_service
from src.services.admin.tournament import tournament_service
from src.services.admin.tournament_copy import COPIED_COLUMNS
from src.services.division_grid.service import division_grid_service
from src.services.encounter.pick_ban_config import pick_ban_config_service
from src.services.flow.lifecycle import flow_node_service
from src.services.flow.service import load_flow_specs
from src.services.registration.form_service import form_service
from tests._encounter_layer import add_encounter, add_scoring_rule
from tests._flow_case import FlowCase
from tests._lol_grid import seed_lol_grid
from tests._rpc_fakes import CapturingBroker, make_identity

BERLIN = ZoneInfo("Europe/Berlin")
#: Berlin's clocks go forward on 2099-03-29, between the source and its copy two weeks later.
SOURCE_START, COPY_START = date(2099, 3, 20), date(2099, 4, 3)

#: Tables with a foreign key to a tournament, a stage or a flow node, by what a copy does with them.
COPIED_TABLES = {
    "balancer.tournament_config",
    "registration.form",
    "roster.team_format",
    "tournament.encounter_report_form",
    "tournament.flow_edge",
    "tournament.flow_node",
    "tournament.flow_node_schedule",
    "tournament.pick_ban_config",
    "tournament.stage",
    "tournament.stage_item",
    "tournament.stage_round_best_of",
    "tournament.stage_round_schedule",
    "tournament.tournament_link",
    "tournament.voice_settings",
}
LEFT_OUT_TABLES = {
    "achievements.evaluation_result",
    "achievements.evaluation_run",
    "achievements.override",
    "analytics.anomaly_feedback",
    "analytics.job",
    "analytics.ml_model_artifact",
    "analytics.performance",
    "analytics.player_anomaly",
    "analytics.player_shift",
    "analytics.shifts",
    "analytics.standings_distribution",
    "analytics.tournament_odds",
    "analytics.tournament_odds_step",
    "balancer.balance",
    "draft.session",
    "encounter.encounter",
    "players.favorite_event",
    "registration.google_sheet_feed",
    "registration.note",
    "registration.registration",
    "registration.registration_entry",
    "registration.team",
    "stats.discord_channel",
    "stats.ingest_job",
    "stats.match_fetch",
    "stream.cast_match",
    "stream.cast_state",
    "stream.cast_tournament_style",
    "stream.session",
    "tournament.bracket_encounter",
    "tournament.challonge_source",
    "tournament.challonge_sync_log",
    "tournament.computation_job",
    "tournament.flow_node_result",
    "tournament.participant_result",
    "tournament.player",
    "tournament.player_standing",
    "tournament.player_standing_pin",
    "tournament.prediction",
    "tournament.recalculation_state",
    "tournament.scrim_room",
    "tournament.slug_redirect",
    "tournament.standing",
    "tournament.standing_pin",
    "tournament.swiss_bye",
    "tournament.swiss_stopped_scope",
    "tournament.team",
    "tournament.tournament_preview_access",
    "tournament.tournament_sponsor",
    "tournament.voice_channel",
}
#: The tournament's own columns a copy does not take: its identity, what the request says, its state, and the prizes
#: and image files of the past event.
LEFT_OUT_COLUMNS = {
    "id",
    "created_at",
    "updated_at",
    "workspace_id",
    "discipline",
    "name",
    "slug",
    "is_finished",
    "is_hidden",
    "status",
    "start_date",
    "end_date",
    "cover_image_url",
    "logo_url",
    "prize_pool",
}
#: Taken by a rule of its own: the workspace's newer version of the same grid wins.
DECIDED_COLUMNS = {"division_grid_version_id"}


class NothingIsForgottenTests(TestCase):
    """A new table or column fails here until somebody decides whether a copied tournament takes it."""

    def test_every_table_of_a_tournament_is_copied_or_left_out(self) -> None:
        owners = {"tournament.tournament", "tournament.stage", "tournament.flow_node"}
        owned = {
            table.fullname
            for table in Base.metadata.tables.values()
            for key in table.foreign_keys
            if key.column.table.fullname in owners
        }
        self.assertEqual(set(), COPIED_TABLES & LEFT_OUT_TABLES)
        self.assertEqual(owned, COPIED_TABLES | LEFT_OUT_TABLES)

    def test_every_tournament_column_is_copied_or_left_out(self) -> None:
        copied = set(COPIED_COLUMNS) | DECIDED_COLUMNS
        self.assertEqual(set(), copied & LEFT_OUT_COLUMNS)
        self.assertEqual({column.key for column in models.Tournament.__table__.columns}, copied | LEFT_OUT_COLUMNS)


def _plain(row: Any, *left_out: str, **refs: Any) -> dict[str, Any]:
    """A row by value: its own ids and dates dropped, references replaced by ``refs``."""
    skip = {"id", "created_at", "updated_at", "tournament_id", *left_out}
    values = {column.key: getattr(row, column.key) for column in row.__table__.columns if column.key not in skip}
    return deepcopy(values) | refs


async def _setup(s: Any, tournament_id: int) -> dict[str, Any]:
    """A tournament's whole setup with every id replaced by the row's place, so two of them compare."""

    async def rows(model: Any, *where: Any, order: Any = None) -> list[Any]:
        query = sa.select(model).where(*where).order_by(model.id if order is None else order)
        return list(await s.scalars(query.execution_options(populate_existing=True)))

    def of(model: Any) -> Any:
        return model.tournament_id == tournament_id

    tournament = await s.get(models.Tournament, tournament_id, populate_existing=True)
    stages = await rows(models.Stage, of(models.Stage))
    stage_at = {row.id: i for i, row in enumerate(stages)} | {None: None}
    items = await rows(models.StageItem, models.StageItem.stage_id.in_(stage_at.keys() - {None}))
    items.sort(key=lambda row: (stage_at[row.stage_id], row.order))
    item_at = {str(row.id): i for i, row in enumerate(items)}
    nodes = await rows(models.FlowNode, of(models.FlowNode))
    node_at = {row.id: i for i, row in enumerate(nodes)}
    configs = await rows(models.PickBanConfig, of(models.PickBanConfig))
    config_at = {row.id: i for i, row in enumerate(configs)}
    slots = await rows(models.PickBanConfigSlot, models.PickBanConfigSlot.pick_ban_config_id.in_(config_at))
    slot_at = {row.id: i for i, row in enumerate(slots)}
    form = await form_service.get_form(s, tournament_id)

    node_values = []
    for row in nodes:
        values = _plain(row, stage_id=stage_at[row.stage_id])
        for name in ("per_item", "per_item_upper"):
            if name in row.config:
                values["config"][name] = {item_at[key]: n for key, n in row.config[name].items()}
        node_values.append(values)

    best_of, round_starts = models.StageRoundBestOf, models.StageRoundSchedule
    pool, slot_pool = models.PickBanConfigItem, models.PickBanConfigSlotItem
    return {
        "tournament": {name: getattr(tournament, name) for name in (*COPIED_COLUMNS, "division_grid_version_id")},
        "team_format": (await tournament_format(s, tournament))[0],
        "links": [_plain(row) for row in await rows(models.TournamentLink, of(models.TournamentLink))],
        "report_form": [_plain(row) for row in await rows(models.EncounterReportForm, of(models.EncounterReportForm))],
        "voice": [
            _plain(row) for row in await rows(models.TournamentVoiceSettings, of(models.TournamentVoiceSettings))
        ],
        "form": None
        if form is None
        else _plain(form, "current_version_id") | {"questions": form_service.schema_of(form).canonical_json()},
        "form_versions": [
            row.number
            for row in await rows(
                models.RegistrationFormVersion,
                models.RegistrationFormVersion.form_id == (None if form is None else form.id),
            )
        ],
        "stages": [_plain(row, "scoring_rule_id") for row in stages],
        "scoring_rules": [_plain(row.scoring_rule) for row in stages],
        "stage_items": [_plain(row, stage_id=stage_at[row.stage_id]) for row in items],
        "round_best_of": [
            (stage_at[row.stage_id], row.round, row.best_of)
            for row in await rows(best_of, best_of.stage_id.in_(stage_at.keys() - {None}), order=best_of.round)
        ],
        "round_schedule": [
            (stage_at[row.stage_id], row.round, row.starts_at)
            for row in await rows(
                round_starts, round_starts.stage_id.in_(stage_at.keys() - {None}), order=round_starts.round
            )
        ],
        "pick_ban": [_plain(row, stage_id=stage_at[row.stage_id]) for row in configs],
        "pick_ban_pool": [
            _plain(row, pick_ban_config_id=config_at[row.pick_ban_config_id])
            for row in await rows(pool, pool.pick_ban_config_id.in_(config_at))
        ],
        "pick_ban_slots": [_plain(row, pick_ban_config_id=config_at[row.pick_ban_config_id]) for row in slots],
        "pick_ban_slot_pool": [
            _plain(row, pick_ban_config_slot_id=slot_at[row.pick_ban_config_slot_id])
            for row in await rows(slot_pool, slot_pool.pick_ban_config_slot_id.in_(slot_at))
        ],
        "nodes": node_values,
        "edges": [
            _plain(row, source_node_id=node_at[row.source_node_id], target_node_id=node_at[row.target_node_id])
            for row in await rows(models.FlowEdge, of(models.FlowEdge))
        ],
        "balancer": [
            _plain(row, "updated_by", formation_node_id=node_at[row.formation_node_id])
            for row in await rows(models.BalancerTournamentConfig, of(models.BalancerTournamentConfig))
        ],
        "schedule": {
            (node_at[row.node_id], row.phase): (row.starts_at, row.ends_at)
            for row in await rows(models.FlowNodeSchedule, models.FlowNodeSchedule.node_id.in_(node_at))
        },
        "issues": [
            (issue.code, issue.severity, node_at.get(issue.node_id))
            for issue in validate_flow(*await load_flow_specs(s, tournament_id))
        ],
    }


def _berlin(*moment: int) -> datetime:
    return datetime(*moment, tzinfo=BERLIN).astimezone(UTC)


class TournamentCopyTests(FlowCase):
    """The source: an empty LoL tournament each test fills as far as it needs."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.dispatcher = CrudDispatcher(REGISTRY, self.Session)
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Workspace)
                .where(models.Workspace.id == self.workspace_id)
                .values(timezone="Europe/Berlin")
            )
            self.grid_version_id = await seed_lol_grid(s, workspace_id=self.workspace_id, suffix=self.tag)
            source = await tournament_service.create_tournament(
                s,
                schemas.TournamentCreate(
                    workspace_id=self.workspace_id,
                    discipline="lol",
                    division_grid_version_id=self.grid_version_id,
                    name=f"{self.tag} #1",
                    start_date=SOURCE_START,
                    end_date=SOURCE_START,
                ),
            )
            # ``node`` / ``edge`` / ``stage`` of the base work on the source from here.
            self.tournament_id = source.id
            self.registration_id, self.formation_id = await s.scalars(
                sa.select(models.FlowNode.id)
                .where(models.FlowNode.tournament_id == source.id)
                .order_by(models.FlowNode.id)
            )

    def _identity(self, workspace_id: int, action: str = "create", role: str | None = None) -> dict[str, Any]:
        grant = {"resource": "tournament", "action": action}
        roles = [role] if role else []
        return make_identity(
            user_id=self.actor.id,
            workspaces=[{"workspace_id": workspace_id, "rbac_roles": roles, "rbac_permissions": [grant]}],
        )

    async def _create(
        self, *, action: str = "create", role: str | None = None, workspace_id: int | None = None, **payload: Any
    ) -> dict[str, Any]:
        workspace_id = workspace_id or self.workspace_id
        return await self.dispatcher.do_create(
            {
                "entity": "tournament",
                "identity": self._identity(workspace_id, action, role),
                "payload": {
                    "workspace_id": workspace_id,
                    "discipline": "lol",
                    "name": f"{self.tag} #2",
                    "start_date": COPY_START.isoformat(),
                    "end_date": COPY_START.isoformat(),
                    "copy_from_id": self.tournament_id,
                    **payload,
                },
            }
        )

    async def _copy(self, **payload: Any) -> dict[str, Any]:
        reply = await self._create(**payload)
        self.assertTrue(reply["ok"], reply)
        return reply["data"]

    async def _setup_of(self, tournament_id: int) -> dict[str, Any]:
        async with self.Session() as s:
            return await _setup(s, tournament_id)

    async def _fill_source(self) -> None:
        """Two sign-ups → teams → groups → filter → playoff → leaderboard, played out, with every kind of setting."""
        day_two = await self.node("registration", "closed", config={"check_in": True, "intake": "solo"})
        await self.edge(day_two, "participants", self.formation_id, "players")
        groups_id, groups = await self.stage(
            enums.StageType.ROUND_ROBIN,
            name="Groups",
            scoring={"win": 3, "draw": 1, "loss": 0},
            best_of={"default": 3, "by_round": {1: 1, 2: 5}},
        )
        playoff_id, playoff = await self.stage(
            enums.StageType.SINGLE_ELIMINATION, name="Playoff", order=2, third_place_match=True
        )
        async with self.Session() as s:
            member = await self._member(s)
            stage = await s.get_one(models.Stage, groups_id)
            stage.is_published, stage.challonge_group_id = True, 77
            stage.scoring_rule.preset = "points"
            stage.scoring_rule.columns = [{"key": "kills", "label": "Kills", "public": True, "better": "higher"}]
            stage.scoring_rule.placement_points = [10.0, 6.0]
            stage.scoring_rule.game_formula = "place_pts + kills"
            item_rows = [
                models.StageItem(stage_id=groups_id, name=name, type=enums.StageItemType.GROUP, order=order, inputs=[])
                for name, order in (("B", 2), ("A", 1))
            ]
            s.add_all(item_rows)
            bracket = await s.get_one(models.Stage, playoff_id)
            bracket.bracket_template = {"version": 1, "upper_seeds": 2, "lower_seeds": 0, "matches": []}
            await s.flush()
            s.add(models.StageItemInput(stage_item_id=item_rows[0].id, slot=1))
            by_item = {str(row.id): i for i, row in enumerate(item_rows, 1)}

            source = await s.get_one(models.Tournament, self.tournament_id)
            source.description, source.rules = "Weekend cup", "# Rules"
            source.auto_transitions_enabled = False
            source.discord_broadcasts_enabled = source.discord_dms_enabled = False
            source.logs_official, source.pov_stream_delay_s = True, 120
            source.prize_pool = {"currency": "RUB", "amount": 1000, "places": []}
            source.cover_image_url, source.logo_url = "https://cdn.test/cover.png", "https://cdn.test/logo.png"
            source.status, source.is_finished = enums.TournamentStatus.COMPLETED, True
            team_format, _ = await tournament_format(s, source)
            await save_tournament_format(s, source, replace(team_format, name="Ours", substitute_max=3))
            tid = self.tournament_id
            s.add_all(
                models.TournamentLink(tournament_id=tid, kind=kind, url=f"https://{kind}.test", sort_order=order)
                for order, kind in enumerate(("stream", "discord", "vod", "bracket", "rules", "other"))
            )
            s.add(models.TournamentLink(tournament_id=tid, kind="other", url="https://gone.test", is_active=False))
            s.add(
                models.EncounterReportForm(
                    tournament_id=tid,
                    built_in_fields_json={"comment": {"enabled": True, "required": True}},
                    custom_fields_json=[{"key": "mvp", "label": "MVP"}],
                )
            )
            s.add(
                models.TournamentVoiceSettings(
                    tournament_id=tid,
                    enabled=True,
                    private=True,
                    early_teams=True,
                    category_id=5,
                    staff_role_ids=[6],
                    last_synced_at=datetime.now(UTC),
                    sync_issues=[{"code": "category_not_found", "detail": None}],
                )
            )
            s.add_all(
                models.PickBanConfig(
                    tournament_id=tid,
                    kind=enums.PickBanKind.MAP,
                    stage_id=stage_id,
                    round=round_,
                    third_place=third_place,
                    mode=enums.MapVetoMode.SLOTS,
                    first_pick_rule=enums.FirstPickRule.HIGHER_SEED,
                    ruleset_json={"phases": [{"level": level}]},
                    items=[models.PickBanConfigItem(item_id=100 + level, sort_order=0)],
                    slots=[
                        models.PickBanConfigSlot(
                            position=1,
                            reserve_item_id=9,
                            items=[models.PickBanConfigSlotItem(item_id=200 + level, sort_order=0)],
                        )
                    ],
                )
                for level, (stage_id, round_, third_place) in enumerate(
                    ((None, None, False), (groups_id, None, False), (playoff_id, 2, False), (playoff_id, 2, True))
                )
            )
            s.add(
                models.BalancerTournamentConfig(
                    tournament_id=tid,
                    formation_node_id=self.formation_id,
                    workspace_id=self.workspace_id,
                    config_json={"max_result_variants": 4},
                    updated_by=self.actor.id,
                )
            )
            # What a copy must not take.
            s.add_all(
                [
                    models.Team(
                        tournament_id=tid,
                        name="Winners",
                        balancer_name="Winners",
                        avg_sr=0,
                        total_sr=0,
                        captain_id=None,
                    ),
                    models.TournamentSponsor(tournament_id=tid, name="Voltik"),
                    models.TournamentPreviewAccess(tournament_id=tid, auth_user_id=self.actor.id),
                    models.ChallongeSource(
                        tournament_id=tid, challonge_tournament_id=1, slug="past", source_type="tournament"
                    ),
                    TournamentDiscordChannel(tournament_id=tid, channel_id=self.tournament_id),
                ]
            )
            await s.commit()
        cut = await self.node(
            "filter",
            "final",
            config={"mode": "per_item_top", "n": 2, "per_item": by_item, "per_item_upper": by_item, "manual": [member]},
        )
        board = await self.node("leaderboard", "final", config={"pins": [{"participant_id": member, "position": 1}]})
        await self.edge(groups, "ranking", cut, "ranking")
        await self.edge(cut, "passed", playoff, "participants")
        await self.edge(playoff, "ranking", board, "ranking")
        async with self.Session() as s:
            form = models.RegistrationForm(
                tournament_id=tid,
                workspace_id=self.workspace_id,
                require_open_profile=True,
                open_profile_scope="any",
                show_ranks=True,
                hide_registrations=True,
            )
            s.add(form)
            await s.flush()
            for label in ("Old question", "Why you?"):
                await form_service.apply_schema(s, form, _questions(label), actor_user_id=self.actor.id)
            played = {"registration": "closed", "formation": "completed", "stage": "completed"}
            for node in await s.scalars(sa.select(models.FlowNode).where(models.FlowNode.tournament_id == tid)):
                node.status = played.get(node.kind, "final")
                node.started_at = node.completed_at = node.reopened_at = datetime.now(UTC)
                node.position_y = node.id % 7
            s.add(
                models.FlowNodeResult(node_id=board, port="ranking", rank=1, workspace_member_id=member, state="final")
            )
            s.add(
                models.FlowNodeSchedule(
                    node_id=day_two, phase="open", starts_at=_berlin(2099, 3, 14, 18), ends_at=_berlin(2099, 3, 19, 20)
                )
            )
            s.add(models.StageRoundSchedule(stage_id=groups_id, round=1, starts_at=_berlin(2099, 3, 20, 18)))
            await s.commit()

    async def _member(self, s: Any) -> int:
        user = models.User(name=self.tag)
        s.add(user)
        await s.flush()
        member = models.WorkspaceMember(workspace_id=self.workspace_id, player_id=user.id)
        s.add(member)
        await s.flush()
        return member.id

    async def test_the_whole_setup_is_copied_and_nothing_played_is(self) -> None:
        await self._fill_source()
        source = await self._setup_of(self.tournament_id)
        created = await self._copy()
        copy = await self._setup_of(created["id"])

        expected = deepcopy(source)
        expected["links"] = [
            row for row in source["links"] if row["is_active"] and row["kind"] not in ("vod", "bracket")
        ]
        expected["form_versions"] = [1]
        expected["voice"][0] |= {"early_teams": False, "last_synced_at": None, "sync_issues": []}
        for stage in expected["stages"]:
            stage |= {"is_published": False, "challonge_group_id": None}
        for node in expected["nodes"]:
            node |= {"started_at": None, "completed_at": None, "reopened_at": None}
            node["status"] = "pending" if node["kind"] in ("filter", "leaderboard") else "draft"
            node["config"].pop("pins", None)
            if node["kind"] == "filter":
                node["config"]["manual"] = []
        # Two weeks later at the same Berlin time, over the change to summer time.
        expected["schedule"] = {
            place: (_berlin(2099, 3, 28, 18), _berlin(2099, 4, 2, 20)) for place in source["schedule"]
        }
        expected["round_schedule"] = [(0, 1, _berlin(2099, 4, 3, 18))]
        for part, value in expected.items():
            with self.subTest(part):
                self.assertTrue(value or part == "issues", "the source must have one")
                self.assertEqual(value, copy[part])

        async with self.Session() as s:
            row = await s.get_one(models.Tournament, created["id"])
            self.assertEqual(
                (enums.TournamentStatus.ANNOUNCEMENT, False, True, None, None, None),
                (row.status, row.is_finished, row.is_hidden, row.prize_pool, row.cover_image_url, row.logo_url),
            )
            filled = defaultdict(int)
            for table in Base.metadata.tables.values():
                if table.fullname in LEFT_OUT_TABLES and "tournament_id" in table.c:
                    count = sa.select(sa.func.count()).select_from(table).where(table.c.tournament_id == created["id"])
                    filled[table.fullname] = await s.scalar(count)
            self.assertEqual({}, {name: n for name, n in filled.items() if n})
            seats = sa.select(sa.func.count()).select_from(models.StageItemInput).join(models.StageItem)
            seats = seats.join(models.Stage).where(models.Stage.tournament_id == created["id"])
            self.assertEqual(0, await s.scalar(seats))
        # The reply is the created tournament, stages included.
        self.assertEqual(["Groups", "Playoff"], [stage["name"] for stage in created["stages"]])

    async def test_editing_the_copy_leaves_the_source_alone(self) -> None:
        await self._fill_source()
        before = await self._setup_of(self.tournament_id)
        created = await self._copy()
        async with self.Session() as s:
            await stage_service.update_stage(
                s, created["stages"][0]["id"], schemas.StageUpdate(scoring={"win": 9, "preset": "wins"})
            )
            form = await form_service.get_form(s, created["id"])
            await form_service.save_schema(s, form, _questions("Another"), actor_user_id=None)
            for config in await s.scalars(
                sa.select(models.PickBanConfig).where(models.PickBanConfig.tournament_id == created["id"])
            ):
                config.ruleset_json = {"phases": []}
            for node in await s.scalars(
                sa.select(models.FlowNode).where(
                    models.FlowNode.tournament_id == created["id"], models.FlowNode.kind == "filter"
                )
            ):
                node.config = {"mode": "top", "n": 1}
            await s.commit()
        self.assertEqual(before, await self._setup_of(self.tournament_id))

    async def test_a_value_the_request_sends_wins(self) -> None:
        await self._fill_source()
        copy = await self._setup_of((await self._copy(description="Mine", logs_official=False))["id"])
        self.assertEqual(
            ("Mine", False, "# Rules"),
            tuple(copy["tournament"][name] for name in ("description", "logs_official", "rules")),
        )

    async def test_a_source_without_a_sign_up_form_gives_none(self) -> None:
        self.assertIsNone((await self._setup_of((await self._copy())["id"]))["form"])

    async def test_a_newer_default_of_the_same_grid_is_taken(self) -> None:
        async with self.Session() as s:
            workspace = await s.get_one(models.Workspace, self.workspace_id)
            await seed_lol_grid(s, workspace_id=self.workspace_id, suffix=f"{self.tag}-other")
            grid_id = await s.scalar(
                sa.select(models.DivisionGridVersion.grid_id).where(
                    models.DivisionGridVersion.id == self.grid_version_id
                )
            )
            tier = schemas.DivisionGridTierWrite(
                slug="all", number=1, name="All", sort_order=1, rank_min=0, rank_max=None, icon_url="/all.png"
            )
            newer = await division_grid_service.create_version(
                s, self.workspace_id, grid_id, schemas.DivisionGridVersionCreate(label="v2", tiers=[tier])
            )
            await division_grid_service.publish_version(s, newer.id)
            await s.execute(
                sa.delete(models.WorkspaceDivisionGridDefault).where(
                    models.WorkspaceDivisionGridDefault.workspace_id == workspace.id
                )
            )
            s.add(models.WorkspaceDivisionGridDefault(workspace_id=workspace.id, discipline="lol", version_id=newer.id))
            await s.commit()
        copy = await self._setup_of((await self._copy())["id"])
        self.assertEqual(newer.id, copy["tournament"]["division_grid_version_id"])

    async def test_who_and_what_may_be_copied(self) -> None:
        async with self.Session() as s:
            other = models.Workspace(slug=f"{self.tag}-b", name=f"{self.tag}-b", disciplines_enabled=["lol"])
            s.add(other)
            await s.commit()
        try:
            cases = {
                "another workspace's tournament": ("not_found", {"workspace_id": other.id}),
                "a missing one": ("not_found", {"copy_from_id": 2**31 - 1}),
                "another game's": ("copy_source_wrong_discipline", {"discipline": "overwatch"}),
                "no right to create": ("forbidden", {"action": "read"}),
            }
            for name, (code, request) in cases.items():
                with self.subTest(name):
                    error = (await self._create(**request))["error"]
                    self.assertIn(code, str(error))
            async with self.Session() as s:
                self.assertIsNone(
                    await s.scalar(sa.select(models.Tournament.id).where(models.Tournament.name == f"{self.tag} #2"))
                )
        finally:
            async with self.Session() as s:
                await s.execute(sa.delete(models.Workspace).where(models.Workspace.id == other.id))
                await s.commit()

    async def test_a_hidden_source_is_copied_only_by_who_may_see_it(self) -> None:
        await self._hide(self.tournament_id)
        refused = await self._create()
        self.assertEqual("not_found", refused["error"]["code"])
        self.assertEqual(refused, await self._create(copy_from_id=2**31 - 1))
        await self._copy(role="admin")
        async with self.Session() as s:
            s.add(models.TournamentPreviewAccess(tournament_id=self.tournament_id, auth_user_id=self.actor.id))
            await s.commit()
        await self._copy(name=f"{self.tag} #3")

    async def _hide(self, tournament_id: int) -> None:
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Tournament).where(models.Tournament.id == tournament_id).values(is_hidden=True)
            )
            await s.commit()

    async def test_only_a_copy_is_hidden_when_the_request_does_not_say(self) -> None:
        plain = {"copy_from_id": None, "division_grid_version_id": self.grid_version_id}
        cases = {"copy": ({}, True), "public copy": ({"is_hidden": False}, False), "plain": (plain, False)}
        for name, (request, hidden) in cases.items():
            with self.subTest(name):
                self.assertEqual(hidden, (await self._copy(name=f"{self.tag} {name}", **request))["is_hidden"])

    async def test_a_graph_edit_under_way_is_waited_for(self) -> None:
        async with self.Session() as s:
            await flow_node_service.lock_tournament(s, self.tournament_id)
            copying = asyncio.create_task(self._create())
            done, _ = await asyncio.wait({copying}, timeout=1)
            self.assertEqual(set(), done)
            # Commits, and with it frees the source.
            await stage_service.create_stage(
                s, self.tournament_id, schemas.StageCreate(name="Late", stage_type=enums.StageType.SWISS)
            )
        reply = await copying
        self.assertTrue(reply["ok"], reply)
        copy = await self._setup_of(reply["data"]["id"])
        self.assertEqual((["Late"], 3), ([stage["name"] for stage in copy["stages"]], len(copy["nodes"])))

    async def test_the_sources_offered_are_the_ones_a_copy_accepts(self) -> None:
        async with self.Session() as s:
            newer, undated, container = (
                models.Tournament(
                    workspace_id=self.workspace_id,
                    discipline="lol",
                    name=f"{self.tag} {name}",
                    slug=f"{self.tag}-{name}",
                    start_date=start,
                    is_hidden=hidden,
                )
                for name, start, hidden in (
                    ("newer", datetime(2099, 5, 1, tzinfo=UTC), True),
                    ("undated", None, False),
                    ("rooms", datetime(2099, 6, 1, tzinfo=UTC), True),
                )
            )
            s.add_all([newer, undated, container])
            await s.flush()
            rule = await add_scoring_rule(s, self.workspace_id)
            stage = models.Stage(
                tournament_id=container.id, scoring_rule_id=rule.id, name="room", stage_type=enums.StageType.SWISS
            )
            s.add(stage)
            await s.flush()
            room = await add_encounter(s, container, rule.id, teams=(None, None), stage_id=stage.id)
            s.add(
                models.ScrimRoom(
                    token=self.tag[:32],
                    label="room",
                    workspace_id=self.workspace_id,
                    tournament_id=container.id,
                    stage_id=stage.id,
                    encounter_id=room.id,
                    created_by_auth_user_id=self.actor.id,
                )
            )
            s.add(
                models.PickBanConfig(tournament_id=undated.id, kind=enums.PickBanKind.MAP, ruleset_json={"phases": []})
            )
            await s.commit()
            # The pre-game rules' own list: the same tournaments, only those with rules, never the asking one.
            with_rules = await pick_ban_config_service.list_sources(
                s, tournament_id=newer.id, workspace_id=self.workspace_id, discipline="lol", viewer=None
            )
        self.assertEqual([undated.id], [row["tournament_id"] for row in with_rules])

        async def offered(**who: Any) -> dict[str, Any]:
            query = {"workspace_id": [str(self.workspace_id)], "discipline": ["lol"]}
            data = {"identity": self._identity(self.workspace_id, **who), "query": query}
            with patch.object(rpc_helpers.db, "async_session_maker", self.Session):
                return await broker.handlers["rpc.tournament.tournament_copy_sources"](data, None)

        broker = CapturingBroker()
        admin_misc.register(broker, logger)
        self.assertEqual("forbidden", (await offered(action="read"))["error"]["code"])
        rows = (await offered(role="admin"))["data"]
        self.assertEqual([newer.id, self.tournament_id, undated.id], [row["id"] for row in rows])
        self.assertEqual({"id": undated.id, "name": undated.name, "start_date": None}, rows[-1])
        rows = (await offered())["data"]
        self.assertEqual([self.tournament_id, undated.id], [row["id"] for row in rows])
        self.assertEqual("not_found", (await self._create(role="admin", copy_from_id=container.id))["error"]["code"])

    async def _plan(self, *windows: tuple[int, str, datetime, datetime | None]) -> None:
        async with self.Session() as s:
            s.add_all(
                models.FlowNodeSchedule(node_id=node_id, phase=phase, starts_at=starts_at, ends_at=ends_at)
                for node_id, phase, starts_at, ends_at in windows
            )
            await s.commit()

    async def test_a_window_already_past_on_the_new_dates_is_dropped(self) -> None:
        check_in = _berlin(2099, 3, 20, 9)
        await self._plan(
            (self.registration_id, "open", _berlin(2020, 3, 1, 18), check_in),
            (self.registration_id, "check_in", check_in, None),
        )
        copy = await self._setup_of((await self._copy())["id"])
        self.assertEqual({(0, "check_in"): (_berlin(2099, 4, 3, 9), None)}, copy["schedule"])

    async def test_close_moments_keep_their_order_over_the_skipped_hour(self) -> None:
        # Two weeks later 02:30 does not exist: it lands on 03:30, past the 03:10 and 03:20 that do.
        await self._plan(
            (self.registration_id, "open", _berlin(2099, 3, 15, 2, 30), _berlin(2099, 3, 15, 3, 10)),
            (self.registration_id, "check_in", _berlin(2099, 3, 15, 3, 20), None),
        )
        copy = await self._setup_of((await self._copy())["id"])
        opens, closes = copy["schedule"][0, "open"]
        self.assertLess(opens, closes)
        self.assertLess(opens, copy["schedule"][0, "check_in"][0])

    async def test_a_source_without_dates_gives_no_schedule(self) -> None:
        await self._plan((self.registration_id, "open", _berlin(2099, 3, 14, 18), None))
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Tournament).where(models.Tournament.id == self.tournament_id).values(start_date=None)
            )
            await s.commit()
        copy = await self._setup_of((await self._copy())["id"])
        self.assertEqual({}, copy["schedule"])


def _questions(label: str) -> FormSchema:
    return FormSchema.model_validate(
        {"sections": [{"key": "about", "fields": [{"key": "why", "kind": "text", "label": label, "required": True}]}]}
    )
