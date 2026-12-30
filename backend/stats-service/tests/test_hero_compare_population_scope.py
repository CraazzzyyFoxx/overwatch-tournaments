"""The hero-compare baseline must be resolved in SQL, not shipped through Python.

``get_hero_compare`` used to resolve the cohort itself, get ~560 ``(id, name)`` rows
back, and hand the ids straight into ``get_users_hero_compare_stats`` as an ``IN``
list — so the statistics statement
arrived with 584 bind parameters. It timed out in production
(``QueryCanceledError: canceling statement due to statement timeout``), and it was
slow twice over: the planner cannot estimate selectivity through a list that long,
and under pgBouncer (``prepared_statement_cache_size = 0``) the plan is rebuilt on
every call — on a statement whose text changes with the population size, so nothing
is ever reused.

The population is now a subquery. The only thing that must not change is WHICH
users it covers, so that is what these tests pin, against a real database
and through ``compare_hero_candidates_select`` itself rather than a re-stated
predicate. Each exclusion below is a clause someone added on purpose:
substitutions and unfinished tournaments are out.
"""

from __future__ import annotations

import re
import uuid
from typing import Any
from unittest import TestCase

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from shared import models
from shared.core import enums
from shared.division_grid import DivisionGrid
from shared.models.catalog.role import CatalogRole, RoleDimension
from shared.models.tournament.player_role import PlayerRole
from shared.schemas.role import RoleRef
from shared.testing import ensure_test_postgres
from shared.testing.db import postgres_psycopg_url
from src.services.user.queries import _scope
from src.services.user.queries.compare import UserCompareQueries

compare_queries = UserCompareQueries.of("overwatch")

# Names of the seeded rows; the database assigns their ids (``self.ids``).
TOURNAMENT = 84
OTHER_TOURNAMENT = 85
OTHER_WORKSPACE_TOURNAMENT = 86
UNFINISHED = 90
WORKSPACE = 1
OTHER_WORKSPACE = 2
ROLE = RoleRef(dimension="player_role", role="damage")
OTHER_ROLE = RoleRef(dimension="player_role", role="support")

# One user per reason to be in or out of the cohort.
QUALIFIES = 10
WRONG_ROLE = 11
IS_SUBSTITUTE = 12
IN_UNFINISHED = 13
OTHER_TOURNAMENT_ONLY = 15
NEVER_PLAYED = 16
OTHER_WORKSPACE_ONLY = 17

_ROSTER = (
    (QUALIFIES, TOURNAMENT, ROLE, False),
    (WRONG_ROLE, TOURNAMENT, OTHER_ROLE, False),
    (IS_SUBSTITUTE, TOURNAMENT, ROLE, True),
    (IN_UNFINISHED, UNFINISHED, ROLE, False),
    (OTHER_TOURNAMENT_ONLY, OTHER_TOURNAMENT, ROLE, False),
    (OTHER_WORKSPACE_ONLY, OTHER_WORKSPACE_TOURNAMENT, OTHER_ROLE, False),
)

_FILTER_SETS = (
    {"role": ROLE, "div_min": None, "div_max": None, "tournament_id": TOURNAMENT},
    {"role": None, "div_min": None, "div_max": None, "tournament_id": TOURNAMENT},
    {"role": ROLE, "div_min": None, "div_max": None, "tournament_id": None},
    {"role": None, "div_min": None, "div_max": None, "tournament_id": None},
    {"role": None, "div_min": None, "div_max": None, "tournament_id": None, "workspace_id": WORKSPACE},
)


def _grid() -> DivisionGrid:
    return DivisionGrid(version_id=17, tiers=())


class HeroCompareBaselineScopeTests(TestCase):
    def setUp(self) -> None:
        """One transaction, rolled back."""
        ensure_test_postgres()
        engine = sa.create_engine(postgres_psycopg_url())
        self.addCleanup(engine.dispose)
        self.session = Session(engine)
        self.addCleanup(self.session.close)
        tag = uuid.uuid4().hex[:10]
        self.ids: dict[str, dict[int, int]] = {"workspace": {}, "tournament": {}, "user": {}}
        roles = {
            role.code: role
            for role in self.session.scalars(
                sa.select(CatalogRole)
                .join(RoleDimension, RoleDimension.id == CatalogRole.dimension_id)
                .where(
                    RoleDimension.discipline == "overwatch",
                    RoleDimension.code == ROLE.dimension,
                    CatalogRole.code.in_((ROLE.role, OTHER_ROLE.role)),
                    CatalogRole.workspace_id.is_(None),
                )
            )
        }
        for key in (WORKSPACE, OTHER_WORKSPACE):
            self.ids["workspace"][key] = self._add(models.Workspace(slug=f"w{key}-{tag}", name=f"w{key}")).id
        teams: dict[int, int] = {}
        for tournament_id, workspace_id, finished in (
            (TOURNAMENT, WORKSPACE, True),
            (OTHER_TOURNAMENT, WORKSPACE, True),
            (UNFINISHED, WORKSPACE, False),
            (OTHER_WORKSPACE_TOURNAMENT, OTHER_WORKSPACE, True),
        ):
            tournament = self._add(
                models.Tournament(
                    workspace_id=self.ids["workspace"][workspace_id],
                    name=f"T{tournament_id}",
                    slug=f"t{tournament_id}-{tag}",
                    status=enums.TournamentStatus.COMPLETED,
                    is_finished=finished,
                )
            )
            self.ids["tournament"][tournament_id] = tournament.id
            teams[tournament_id] = self._add(
                models.Team(tournament_id=tournament.id, name="team", balancer_name="team")
            ).id
        members: dict[int, int] = {}
        for user_id in (*(row[0] for row in _ROSTER), NEVER_PLAYED):
            self.ids["user"][user_id] = self._add(models.User(name=f"zz{tag}-{user_id}")).id
            workspace = OTHER_WORKSPACE if user_id == OTHER_WORKSPACE_ONLY else WORKSPACE
            members[user_id] = self._add(
                models.WorkspaceMember(
                    workspace_id=self.ids["workspace"][workspace], player_id=self.ids["user"][user_id]
                )
            ).id
        for user_id, tournament_id, role, substitution in _ROSTER:
            player = self._add(
                models.Player(
                    name=f"user{user_id}",
                    rank=100,
                    tournament_id=self.ids["tournament"][tournament_id],
                    workspace_member_id=members[user_id],
                    team_id=teams[tournament_id],
                    is_substitution=substitution,
                )
            )
            leaf = roles[role.role]
            self.session.execute(
                sa.insert(PlayerRole.__table__).values(
                    player_id=player.id, dimension_id=leaf.dimension_id, role_id=leaf.id
                )
            )

    def _add(self, row: Any) -> Any:
        self.session.add(row)
        self.session.flush()
        return row

    def _scoped(self, filters: dict[str, Any]) -> dict[str, Any]:
        """``filters`` with the ids of the workspace and tournament they name."""
        return filters | {
            f"{kind}_id": self.ids[kind][filters[f"{kind}_id"]]
            for kind in ("workspace", "tournament")
            if filters.get(f"{kind}_id") is not None
        }

    def _seeded(self, query: sa.Select) -> set[int]:
        """The seeded users ``query`` finds; the database holds others too."""
        names = {user_id: name for name, user_id in self.ids["user"].items()}
        return {names[user_id] for user_id in self.session.scalars(query) if user_id in names}

    def _candidates(self, **filters: Any) -> set[int]:
        """Run the real helper the statement embeds."""
        return self._seeded(
            compare_queries.compare_hero_candidates_select(user_ids=None, grid=_grid(), **self._scoped(filters))
        )

    def _population(self, **filters: Any) -> set[int]:
        """The set the caller used to resolve for itself — what must not change."""
        query = sa.select(models.User.id)
        if any(value is not None for value in filters.values()):
            query = query.where(
                _scope._compare_user_scope_exists(  # noqa: SLF001 - the predicate that function applies
                    models.User.id,
                    discipline="overwatch",
                    grid=_grid(),
                    **self._scoped(filters),
                )
            )
        return self._seeded(query)

    def test_the_cohort_excludes_every_row_it_is_meant_to(self) -> None:
        self.assertEqual({QUALIFIES}, self._candidates(**_FILTER_SETS[0]))

    def test_a_role_only_cohort_spans_tournaments_but_not_unfinished(self) -> None:
        self.assertEqual({QUALIFIES, OTHER_TOURNAMENT_ONLY}, self._candidates(**_FILTER_SETS[2]))

    def test_no_filters_means_every_user_including_one_who_never_played(self) -> None:
        expected = {row[0] for row in _ROSTER} | {NEVER_PLAYED}
        self.assertEqual(expected, self._candidates(**_FILTER_SETS[3]))

    def test_a_workspace_scope_drops_another_workspaces_roster(self) -> None:
        """``workspace_id`` must restrict the baseline to that workspace's
        tournaments — otherwise div_min/div_max are read against one workspace's
        grid while the cohort spans everybody's."""
        self.assertEqual(
            {QUALIFIES, WRONG_ROLE, OTHER_TOURNAMENT_ONLY},
            self._candidates(**_FILTER_SETS[4]),
        )
        self.assertEqual(
            {OTHER_WORKSPACE_ONLY},
            self._candidates(role=None, div_min=None, div_max=None, tournament_id=None, workspace_id=OTHER_WORKSPACE),
        )
        self.assertIn(
            OTHER_WORKSPACE_ONLY,
            self._candidates(**_FILTER_SETS[3]),
            msg="workspace_id=None (the all-workspaces read) must stay unfiltered",
        )

    def test_the_subquery_selects_exactly_the_population_it_replaced(self) -> None:
        for filters in _FILTER_SETS:
            with self.subTest(**filters):
                self.assertEqual(self._population(**filters), self._candidates(**filters))

    def test_an_explicit_list_is_still_honoured(self) -> None:
        self.assertEqual(
            {QUALIFIES, NEVER_PLAYED},
            self._seeded(
                compare_queries.compare_hero_candidates_select(
                    user_ids=[self.ids["user"][QUALIFIES], self.ids["user"][NEVER_PLAYED]],
                    role=ROLE,
                    div_min=None,
                    div_max=None,
                    tournament_id=self.ids["tournament"][TOURNAMENT],
                    grid=_grid(),
                )
            ),
            msg="an explicit list must win over the cohort filters, unchanged",
        )

    def test_the_statement_no_longer_carries_a_parameter_per_user(self) -> None:
        """The regression itself: 584 bind parameters is what timed out."""

        def bind_params(user_ids: list[int] | None) -> int:
            sql = str(
                compare_queries._users_hero_compare_query_v2(  # noqa: SLF001 - builder under test
                    user_ids=user_ids,
                    hero_id=None,
                    map_id=None,
                    stats=[enums.LogStatsName.Eliminations],
                    role=ROLE,
                    div_min=None,
                    div_max=None,
                    tournament_id=TOURNAMENT,
                    grid=_grid(),
                ).compile(dialect=postgresql.dialect(), compile_kwargs={"render_postcompile": True})
            )
            return len(set(re.findall(r"%\(([^)]+)\)s", sql)))

        with_list = bind_params(list(range(1000, 1560)))
        with_subquery = bind_params(None)

        self.assertGreater(with_list, 500, msg="fixture no longer reproduces the shape that timed out")
        self.assertLess(
            with_subquery,
            50,
            msg=f"the population is still travelling as bind parameters ({with_subquery})",
        )
