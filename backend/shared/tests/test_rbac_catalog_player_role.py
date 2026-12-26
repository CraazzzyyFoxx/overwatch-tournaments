from shared.rbac.catalog import (
    PERMISSION_CATALOG,
    WORKSPACE_SYSTEM_ROLE_NAMES,
    permission_names_for_workspace_role,
)


def test_player_is_the_read_only_baseline_role_and_self_register():
    assert "player" in WORKSPACE_SYSTEM_ROLE_NAMES
    assert "member" not in WORKSPACE_SYSTEM_ROLE_NAMES
    player = permission_names_for_workspace_role("player")
    assert "analytics.read" in player
    assert all(name.endswith(".read") for name in player)
    assert ("registration", "self_register") in {(p.resource, p.action) for p in PERMISSION_CATALOG}


def test_an_ordinary_participant_reads_nothing_of_the_organizers():
    organizer_reads = {
        "tournament.read",
        "stage.read",
        "workspace_member.read",
        "user.read",
        "team.read",
        "player.read",
        "match.read",
        "registration_form.read",
        "registration.read",
        "registration_status.read",
        "balancer.read",
        "log.read",
        "discord_channel.read",
        "challonge.read",
    }
    assert not organizer_reads & set(permission_names_for_workspace_role("player"))
    assert not organizer_reads & set(permission_names_for_workspace_role("host"))
    assert organizer_reads & set(permission_names_for_workspace_role("caster")) == {"match.read"}
    assert organizer_reads <= set(permission_names_for_workspace_role("referee"))
