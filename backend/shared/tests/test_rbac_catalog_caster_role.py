from shared.rbac.catalog import permission_names_for_workspace_role


def test_caster_only_reads_and_runs_the_broadcast():
    caster = set(permission_names_for_workspace_role("caster"))
    # ``match.read``: the panel's match list is ``rpc.tournament.admin_pregame_rooms``.
    assert caster - set(permission_names_for_workspace_role("player")) == {"cast.control", "match.read"}


def test_admin_holds_both_broadcast_permissions_and_a_player_none():
    assert {"cast.control", "cast.style"} <= set(permission_names_for_workspace_role("admin"))
    assert not any(name.startswith("cast.") for name in permission_names_for_workspace_role("player"))
