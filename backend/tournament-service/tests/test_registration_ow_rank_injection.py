"""Unit tests for injecting OW rank deltas into the registrations response."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))


models = importlib.import_module("shared.models")
serializers = importlib.import_module("src.services.registration.serializers")
player_sub_roles = importlib.import_module("shared.domain.player_sub_roles")
from shared.core.social import SocialProvider, normalize_social_handle  # noqa: E402
from shared.domain.roster import PlayerRoster, RosterRole  # noqa: E402
from shared.schemas.identity import PlayerIdentityRead  # noqa: E402
from shared.testing.roles import registration_role  # noqa: E402


def test_snapshot_role_is_the_canonical_damage_code() -> None:
    # Snapshot and registration speak one vocabulary: the canonical HeroClass name.
    # The lookup lives in shared and is used by shared.services.rank_snapshots.
    assert player_sub_roles.canonical_to_registration_role("damage") == "damage"
    assert player_sub_roles.canonical_to_registration_role("tank") == "tank"
    assert player_sub_roles.canonical_to_registration_role("support") == "support"


def _role_model(role: str, rank_value: int | None):
    # Transient ORM instance: unloaded `hero_entries` -> _role_top_heroes returns [].
    return registration_role(
        role=role, subrole=None, priority=1, is_primary=True, rank_value=rank_value, is_active=True
    )


def _entry(role: str, rank: int | None):
    """The engine's verdict for that role -- the only source of a rank on the wire."""
    return RosterRole(
        role=role,
        rank=rank,
        source="registration" if rank is not None else "none",
        is_primary=True,
        priority=1,
        subrole=None,
    )


def test_serialize_role_carries_ow_rank_value() -> None:
    out = serializers.serialize_registration_role(
        _role_model("damage", 500), ow_rank_value=3000, entry=_entry("damage", 500)
    )

    assert out.rank_value == 500
    assert out.ow_rank_value == 3000


def test_serialize_role_defaults_ow_rank_to_none() -> None:
    out = serializers.serialize_registration_role(_role_model("tank", 500), entry=_entry("tank", 500))

    assert out.ow_rank_value is None


def test_a_role_the_engine_did_not_rate_is_reported_unplayable() -> None:
    """The one predicate: no resolved rank -> not active, whatever the column says."""
    out = serializers.serialize_registration_role(_role_model("tank", 500))

    assert out.rank_value is None
    assert out.rank_source == "none"
    assert out.is_active is False
    # The declared flag is still reported, because the editor toggles it.
    assert out.is_declared_active is True


def _registration_and_entry(**fields):
    registration = models.Registration(
        id=1,
        tournament_id=7,
        display_name="Player",
        identities=[
            models.RegistrationIdentity(
                provider=SocialProvider.BATTLENET,
                position=0,
                handle="Player#1234",
                handle_normalized=normalize_social_handle(SocialProvider.BATTLENET, "Player#1234"),
            )
        ],
        stream_pov=False,
        **fields,
        roles=[_role_model("tank", 500)],
    )
    entry = models.RegistrationEntry(
        id=1,
        registration_node_id=3,
        status="pending",
        balancer_status="pending",
        # Server-side defaults are not applied to a transient instance.
        checked_in=False,
    )
    return registration, entry


def test_single_role_registration_is_not_flex() -> None:
    """Flex needs MORE than one role, every one primary. The admin table used to
    call every single-role registration flex (its predicate had no ``len > 1``),
    and the roster's ``is_full_flex`` is now the one answer when there is one."""
    registration, entry = _registration_and_entry()
    roster = PlayerRoster(
        registration_id=1,
        identity=PlayerIdentityRead(provider="battlenet", handle="Player#1234"),
        display_name="Player",
        player_id=None,
        auth_user_id=None,
        workspace_member_id=None,
        roles=(_entry("tank", 500),),
        is_full_flex=False,
    )

    assert (
        serializers.serialize_registration(
            registration, entry, workspace_id=1, provider="battlenet", roster=roster
        ).is_flex
        is False
    )
    # No roster resolved: same predicate as the write path, over declared-active rows.
    assert (
        serializers.serialize_registration(registration, entry, workspace_id=1, provider="battlenet").is_flex is False
    )


def test_answers_to_an_older_form_version_are_marked_stale() -> None:
    def stale(answered: int | None, current: int | None) -> bool:
        registration, entry = _registration_and_entry(form_version_id=answered)
        return serializers.serialize_registration(
            registration, entry, workspace_id=1, provider="battlenet", current_form_version_id=current
        ).form_version_stale

    assert stale(3, 4) is True
    assert stale(4, 4) is False
    # A read that does not name the current version claims nothing.
    assert stale(3, None) is False
