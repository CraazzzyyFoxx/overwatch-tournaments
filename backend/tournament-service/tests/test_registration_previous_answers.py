"""What of the last entry a new sign-up opens with, against a real database."""

from __future__ import annotations

import asyncio
import sys
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import sqlalchemy as sa

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from shared import models  # noqa: E402
from shared.domain.forms import FieldValidation, FormField, FormSchema, FormSection  # noqa: E402
from shared.repository import CatalogRoleRepository  # noqa: E402
from shared.services.ontology import project_disciplines  # noqa: E402
from shared.testing.factories import registration_node  # noqa: E402
from src.schemas.registration import RegistrationSubmit  # noqa: E402
from src.services.registration.previous_answers import previous_answers_service  # noqa: E402
from src.services.registration.service import registration_service  # noqa: E402

NOW = datetime.now(UTC)
TANK = {"role": "tank", "is_primary": True}


def _schema(**params: dict[str, Any]) -> FormSchema:
    """Every builtin a sign-up may ask plus one organizer's question; ``params`` configure a builtin by key."""
    keys = ("identity_battlenet", "roles", "stream_pov", "reserve", "public_notes")
    return FormSchema(
        sections=[
            FormSection(
                key="all",
                fields=[
                    *(FormField(key=key, kind="builtin", params=params.get(key, {})) for key in keys),
                    FormField(key="organizer_notes", kind="builtin", visibility="organizers"),
                    FormField(key="vk", kind="text", label="VK"),
                ],
            )
        ]
    )


@dataclass
class _Intake:
    workspace_id: int
    tournament_id: int
    node_id: int
    version_id: int
    name: str


class _World:
    """One player and the tournaments they sign up for, each in a community of its own."""

    def __init__(self, session: Any) -> None:
        self.session = session
        self.tag = uuid.uuid4().hex[:8]
        # Run-unique: a handle is a GLOBAL player anchor, so a fixed one would resolve another test's player.
        self.main, self.alt, self.smurf = (f"{kind}{self.tag}#1234" for kind in "MAS")
        self.intakes: list[_Intake] = []
        self.heroes = [f"hero-{self.tag}-{index}" for index in range(3)]
        self.user: Any = None

    async def setup(self) -> None:
        await project_disciplines(self.session)
        self.user = models.AuthUser(email=f"{self.tag}@example.com", username=f"prev_{self.tag}", hashed_password="x")
        self.session.add(self.user)
        self.session.add_all(
            models.CatalogEntity(
                discipline="overwatch", kind="character", slug=slug, name=slug, image_path="x", attrs={"class": "tank"}
            )
            for slug in self.heroes
        )
        await self.session.commit()

    async def tournament(
        self, schema: FormSchema, *, discipline: str = "overwatch", specialization: str | None = None
    ) -> _Intake:
        name = f"T{len(self.intakes)} {self.tag}"
        slug = f"t{len(self.intakes)}-{self.tag}"
        workspace = models.Workspace(slug=slug, name=name)
        self.session.add(workspace)
        await self.session.flush()
        if specialization is not None:
            tank = await CatalogRoleRepository().resolve(
                self.session, discipline="overwatch", workspace_id=None, dimension=None, code="tank"
            )
            self.session.add(
                models.CatalogRole(
                    dimension_id=tank.dimension_id,
                    workspace_id=workspace.id,
                    parent_role_id=tank.id,
                    code=f"tank_{specialization}",
                    name=specialization,
                )
            )
        tournament = models.Tournament(workspace_id=workspace.id, name=name, slug=slug, discipline=discipline)
        self.session.add(tournament)
        await self.session.flush()
        form = models.RegistrationForm(tournament_id=tournament.id, workspace_id=workspace.id)
        self.session.add(form)
        await self.session.flush()
        version = models.RegistrationFormVersion(form_id=form.id, number=1, schema_json=schema.model_dump(mode="json"))
        form.current_version = version
        await self.session.flush()
        node_id = await registration_node(self.session, tournament.id)
        await self.session.commit()
        intake = _Intake(workspace.id, tournament.id, node_id, version.id, name)
        self.intakes.append(intake)
        return intake

    async def sign_up(self, intake: _Intake, answers: dict[str, Any], *, days_ago: int = 1) -> int:
        """A real submission, moved ``days_ago`` into the past; returns the registration's id."""
        read = await registration_service.submit_public_registration(
            self.session,
            tournament_id=intake.tournament_id,
            registration_node_id=intake.node_id,
            auth_user=self.user,
            body=RegistrationSubmit(form_version_id=intake.version_id, answers=answers),
        )
        await self.session.execute(
            sa.update(models.Registration)
            .where(models.Registration.id == read.id)
            .values(submitted_at=NOW - timedelta(days=days_ago))
        )
        await self.session.commit()
        return read.id

    async def previous(self, intake: _Intake) -> Any:
        self.session.expire_all()
        await self.session.refresh(self.user)
        return await previous_answers_service.read(
            self.session, tournament_id=intake.tournament_id, auth_user_id=self.user.id
        )

    async def teardown(self) -> None:
        await self.session.rollback()
        for intake in self.intakes:
            await self.session.execute(sa.delete(models.Workspace).where(models.Workspace.id == intake.workspace_id))
        await self.session.execute(sa.delete(models.CatalogEntity).where(models.CatalogEntity.slug.in_(self.heroes)))
        await self.session.commit()


def _play(session: Any, scenario: Callable[[_World], Awaitable[Any]]) -> Any:
    async def _run() -> Any:
        world = _World(session)
        try:
            await world.setup()
            return await scenario(world)
        finally:
            await world.teardown()

    return asyncio.run(_run())


def test_the_newest_entry_of_the_same_game_is_carried_without_the_tournaments_own_answers(db_session) -> None:
    async def scenario(world: _World) -> None:
        await world.sign_up(
            await world.tournament(_schema()),
            {"identity_battlenet": [world.main], "roles": [{"role": "support", "is_primary": True}]},
            days_ago=9,
        )
        newest = await world.tournament(_schema())
        registration_id = await world.sign_up(
            newest,
            {
                "identity_battlenet": [world.main, world.alt],
                "roles": [TANK, {"role": "damage", "is_primary": False}],
                "stream_pov": True,
                "reserve": True,
                "public_notes": "hi",
                "organizer_notes": "seed me low",
                "vk": "vk.com/me",
            },
            days_ago=2,
        )
        await world.session.execute(
            sa.update(models.RegistrationRole)
            .where(models.RegistrationRole.registration_id == registration_id)
            .values(rank_value=3200)
        )
        # Another game's entry is newer still, and answers nothing about this one.
        await world.sign_up(await world.tournament(_schema(), discipline="lol"), {"stream_pov": True}, days_ago=1)

        previous = await world.previous(await world.tournament(_schema()))

        assert previous.tournament_name == newest.name
        assert previous.submitted_at == NOW - timedelta(days=2)
        assert previous.answers == {
            "identity_battlenet": [world.main, world.alt],
            "roles": [TANK, {"role": "damage", "is_primary": False}],
            "stream_pov": True,
            "reserve": True,
        }

    _play(db_session, scenario)


def test_a_refused_specialization_or_hero_costs_the_player_no_role(db_session) -> None:
    async def scenario(world: _World) -> None:
        heroes = {"top_heroes": {"enabled": True, "max": 5}}
        await world.sign_up(
            await world.tournament(_schema(roles=heroes), specialization="main"),
            {
                "identity_battlenet": [world.main],
                "roles": [{**TANK, "subrole": "main", "top_heroes": world.heroes}],
            },
        )

        same = await world.tournament(_schema(roles=heroes), specialization="main")
        assert (await world.previous(same)).answers["roles"] == [
            {**TANK, "subrole": "main", "top_heroes": world.heroes}
        ]
        narrower = await world.tournament(
            _schema(roles={"top_heroes": {"enabled": True, "max": 2}}), specialization="off"
        )
        assert (await world.previous(narrower)).answers["roles"] == [{**TANK, "top_heroes": world.heroes[:2]}]
        # A form that asks for no heroes gets none, and one that wants more than one role still gets this one.
        stricter = await world.tournament(_schema(roles={"additional_required": True}), specialization="off")
        assert (await world.previous(stricter)).answers["roles"] == [TANK]

    _play(db_session, scenario)


def test_a_late_entry_carries_the_players_own_reserve_answer(db_session) -> None:
    async def scenario(world: _World) -> None:
        old = await world.tournament(_schema())
        await world.sign_up(old, {"identity_battlenet": [world.main], "roles": [TANK], "reserve": True})
        world.session.add(
            models.FlowNodeSchedule(
                node_id=old.node_id, phase="open", starts_at=NOW - timedelta(days=5), ends_at=NOW - timedelta(days=1)
            )
        )
        await world.session.commit()

        assert (await world.previous(await world.tournament(_schema()))).answers["reserve"] is True

    _play(db_session, scenario)


def test_only_accounts_the_new_form_would_accept_are_carried(db_session) -> None:
    async def scenario(world: _World) -> None:
        only_accounts = FormSchema(
            sections=[FormSection(key="all", fields=[FormField(key="identity_battlenet", kind="builtin")])]
        )
        await world.sign_up(
            await world.tournament(_schema()), {"identity_battlenet": [world.main, world.alt, world.smurf]}
        )

        def gated(**params: Any) -> FormSchema:
            schema = only_accounts.model_copy(deep=True)
            schema.sections[0].fields[0].params = params
            return schema

        capped = await world.tournament(gated(max_count=2))
        assert (await world.previous(capped)).answers == {"identity_battlenet": [world.main, world.alt]}

        every = await world.tournament(gated(require_verified=True))
        main_only = await world.tournament(gated(require_verified=True, verify_primary_only=True))
        # Nothing is proven yet, so a form that wants proof gets nothing at all.
        assert await world.previous(every) is None
        assert await world.previous(main_only) is None

        await world.session.execute(
            sa.update(models.SocialAccount)
            .where(models.SocialAccount.username == world.main)
            .values(is_verified=True, provider_user_id=world.tag)
        )
        await world.session.commit()
        assert (await world.previous(every)).answers == {"identity_battlenet": [world.main]}

        # Renamed since: the old name proves nothing, but the extras behind it are still the player's.
        await world.session.execute(
            sa.update(models.SocialAccount)
            .where(models.SocialAccount.username == world.main)
            .values(username=f"New{world.tag}#1", username_normalized=f"new{world.tag}#1")
        )
        await world.session.commit()
        assert await world.previous(every) is None
        assert (await world.previous(main_only)).answers == {"identity_battlenet": [world.main, world.alt, world.smurf]}

    _play(db_session, scenario)


def test_a_proven_account_is_not_lost_to_an_unproven_one_before_it(db_session) -> None:
    async def scenario(world: _World) -> None:
        await world.sign_up(
            await world.tournament(_schema()), {"identity_battlenet": [world.main, world.alt, world.smurf]}
        )
        for handle in (world.main, world.smurf):
            await world.session.execute(
                sa.update(models.SocialAccount)
                .where(models.SocialAccount.username == handle)
                .values(is_verified=True, provider_user_id=handle)
            )
        await world.session.commit()

        two = await world.tournament(_schema(identity_battlenet={"require_verified": True, "max_count": 2}))
        assert (await world.previous(two)).answers == {"identity_battlenet": [world.main, world.smurf]}

    _play(db_session, scenario)


def test_any_number_of_refused_accounts_costs_no_other_answer(db_session) -> None:
    async def scenario(world: _World) -> None:
        # The validator names one badly formatted handle per pass.
        handles = [f"{letter}{world.tag}#1234" for letter in "ABCDEFGHIJ"]
        ten = {"max_count": len(handles)}
        await world.sign_up(
            await world.tournament(_schema(identity_battlenet=ten)), {"identity_battlenet": handles, "roles": [TANK]}
        )
        stricter = _schema(identity_battlenet=ten)
        stricter.sections[0].fields[0].validation = FieldValidation(regex="nobody#1")
        assert (await world.previous(await world.tournament(stricter))).answers == {"roles": [TANK]}

    _play(db_session, scenario)


def test_nothing_to_carry_reads_as_null(db_session) -> None:
    async def scenario(world: _World) -> None:
        asks_vk = FormSchema(sections=[FormSection(key="all", fields=[FormField(key="vk", kind="text", label="VK")])])
        first = await world.tournament(_schema())
        assert await world.previous(first) is None

        registration_id = await world.sign_up(first, {"identity_battlenet": [world.main], "vk": "vk.com/me"})
        # The entry in the tournament itself is not a previous one, and the organizer's question never travels.
        assert await world.previous(first) is None
        assert await world.previous(await world.tournament(asks_vk)) is None

        second = await world.tournament(_schema())
        assert (await world.previous(second)).answers == {"identity_battlenet": [world.main]}
        await world.session.execute(
            sa.update(models.Registration).where(models.Registration.id == registration_id).values(deleted_at=NOW)
        )
        await world.session.commit()
        assert await world.previous(second) is None

    _play(db_session, scenario)
