"""Registration form schema: invariants, builtin catalog and default form."""

from types import SimpleNamespace

import pytest
from pydantic import TypeAdapter, ValidationError

from shared.domain.forms import (
    FormField,
    FormSchema,
    FormSection,
    WrittenFormSchema,
    default_schema,
    evaluate_condition,
    normalize_answers,
    schema_from_form,
)
from shared.domain.forms.builtins import (
    IDENTITY_PROVIDERS,
    RolesParams,
    builtin_spec,
    identity_key,
    identity_provider,
)


def _schema(*fields: FormField, section_key: str = "main") -> FormSchema:
    return FormSchema(sections=[FormSection(key=section_key, fields=list(fields))])


def test_duplicate_field_keys_are_rejected():
    with pytest.raises(ValidationError, match="duplicate field key"):
        _schema(FormField(key="vk", kind="text", label="VK"), FormField(key="vk", kind="url", label="VK2"))


def test_custom_key_may_not_shadow_a_builtin_or_identity_prefix():
    with pytest.raises(ValidationError, match="reserved"):
        _schema(FormField(key="public_notes", kind="text", label="x"))
    with pytest.raises(ValidationError, match="reserved"):
        _schema(FormField(key="identity_telegram", kind="text", label="x"))


def test_builtin_visibility_is_fixed_by_the_catalog():
    with pytest.raises(ValidationError, match="visibility"):
        _schema(FormField(key="identity_battlenet", kind="builtin", visibility="organizers"))
    with pytest.raises(ValidationError, match="visibility"):
        _schema(FormField(key="organizer_notes", kind="builtin", visibility="public"))


def test_visible_when_must_point_at_an_earlier_field():
    later = FormField(key="twitch_only", kind="text", label="x", visible_when={"field": "stream_pov", "op": "truthy"})
    with pytest.raises(ValidationError, match="earlier"):
        _schema(later, FormField(key="stream_pov", kind="builtin"))
    ok = _schema(FormField(key="stream_pov", kind="builtin"), later)
    assert ok.field("twitch_only").visible_when.field == "stream_pov"


def test_select_needs_unique_non_empty_options_and_other_kinds_none():
    with pytest.raises(ValidationError, match="options"):
        _schema(FormField(key="age", kind="select", label="Age", options=[]))
    with pytest.raises(ValidationError, match="options"):
        _schema(FormField(key="age", kind="select", label="Age", options=["a", "a"]))
    with pytest.raises(ValidationError, match="options"):
        _schema(FormField(key="age", kind="number", label="Age", options=["a"]))


def test_roles_params_validate_against_the_catalog_model():
    with pytest.raises(ValidationError, match="flex_mode"):
        _schema(FormField(key="roles", kind="builtin", params={"flex_mode": "sometimes"}))


@pytest.mark.parametrize(
    "params",
    [
        {"max_roles": 1, "additional_required": True},
        {"max_roles": 1, "flex_mode": "all_roles"},
        {"max_roles": 1, "flex_mode": "forced"},
    ],
)
def test_single_role_form_rejects_contradictory_roles_config(params):
    with pytest.raises(ValidationError, match="max_roles=1 contradicts"):
        _schema(FormField(key="roles", kind="builtin", params=params))


@pytest.mark.parametrize(
    "params",
    [
        {"max_roles": 1},
        {"max_roles": 1, "flex_mode": "optional", "flex_allowed": True},
        {"max_roles": 1, "flex_allowed": False, "flex_mode": "forced"},
        {"max_roles": 2, "flex_mode": "all_roles", "additional_required": True},
        {"flex_mode": "all_roles", "additional_required": True},
    ],
)
def test_roles_config_that_is_consistent_is_accepted(params):
    _schema(FormField(key="roles", kind="builtin", params=params))


def test_public_keys_and_canonical_json_are_order_independent_for_dedupe():
    a = _schema(
        FormField(key="identity_battlenet", kind="builtin"),
        FormField(key="phone", kind="text", label="P", visibility="organizers"),
    )
    b = FormSchema.model_validate(a.model_dump())
    assert a.public_keys() == frozenset({"identity_battlenet"})
    assert a.canonical_json() == b.canonical_json()


def test_identity_keys_round_trip_for_every_provider():
    """Battle.net is an identity like any other; only its visibility is fixed."""
    assert "battlenet" in IDENTITY_PROVIDERS
    for provider in IDENTITY_PROVIDERS:
        assert identity_provider(identity_key(provider)) == provider
    assert builtin_spec("identity_battlenet").fixed_visibility == "public"
    assert builtin_spec("identity_discord").fixed_visibility is None
    assert identity_provider("identity_nope") is None and builtin_spec("identity_nope") is None


@pytest.mark.parametrize(
    ("provider", "handle", "other_provider"),
    [("battlenet", "Player#1234", "riot"), ("riot", "  Hide On Bush # KR1 ", "battlenet")],
)
def test_default_form_requires_its_own_game_identity(provider, handle, other_provider):
    schema = default_schema(provider)
    key = identity_key(provider)
    # The roles question is independent of identity validation.
    valid = normalize_answers(schema, {key: [handle]}, partial=True)
    assert valid.errors == []
    assert valid.values[key] == [handle.strip().replace(" # ", "#")]
    missing = normalize_answers(schema, {identity_key(other_provider): ["Other#1234"]})
    assert (key, "required") in _codes(missing)
    assert schema.field(identity_key(other_provider)) is None
    with pytest.raises(ValidationError, match="visibility"):
        _schema(FormField(key=key, kind="builtin", visibility="organizers"))


def test_riot_form_rejects_an_invalid_handle():
    result = normalize_answers(default_schema("riot"), {"identity_riot": ["Name#K_1"]}, partial=True)
    assert ("identity_riot", "invalid_format") in _codes(result)


def test_roles_params_defaults_reproduce_todays_optional_mode():
    p = RolesParams()
    assert (p.primary_required, p.additional_required, p.flex_mode, p.top_heroes.enabled, p.top_heroes.max) == (
        True,
        False,
        "optional",
        False,
        5,
    )


def test_section_keys_must_be_valid_and_unique():
    with pytest.raises(ValidationError, match="invalid section key"):
        _schema(section_key="Main")
    with pytest.raises(ValidationError, match="duplicate section key"):
        FormSchema(sections=[FormSection(key="main"), FormSection(key="main")])


def test_field_keys_must_match_the_key_pattern():
    with pytest.raises(ValidationError, match="invalid field key"):
        _schema(FormField(key="Phone", kind="text", label="P"))


def test_builtin_key_must_exist_and_builtins_take_no_options_or_params():
    with pytest.raises(ValidationError, match="unknown builtin"):
        _schema(FormField(key="nope", kind="builtin"))
    with pytest.raises(ValidationError, match="options"):
        _schema(FormField(key="identity_battlenet", kind="builtin", options=["a"]))
    with pytest.raises(ValidationError, match="takes no params"):
        _schema(FormField(key="public_notes", kind="builtin", params={"x": 1}))


def test_custom_fields_need_a_label_and_take_no_params():
    with pytest.raises(ValidationError, match="needs a label"):
        _schema(FormField(key="phone", kind="text"))
    with pytest.raises(ValidationError, match="custom fields take no params"):
        _schema(FormField(key="phone", kind="text", label="P", params={"x": 1}))


def test_visible_when_may_not_reference_itself():
    with pytest.raises(ValidationError, match="earlier"):
        _schema(FormField(key="phone", kind="text", label="P", visible_when={"field": "phone", "op": "truthy"}))


def _raw_with_pattern(regex: str) -> dict:
    field = {"key": "phone", "kind": "text", "label": "P", "validation": {"regex": regex}}
    return {"sections": [{"key": "s", "fields": [field]}]}


@pytest.mark.parametrize("regex", ["^[a-", "a" * 257, "(?!0).+", r"\p{L}+"])
def test_an_unusable_validation_regex_is_refused_when_the_schema_is_saved(regex):
    """Anything Python's ``re`` or RE2 cannot compile: a browser and a worker must read the pattern the same way."""
    with pytest.raises(ValidationError, match=r"sections\[0\]\.fields\[0\]\.validation\.regex"):
        TypeAdapter(WrittenFormSchema).validate_python(_raw_with_pattern(regex))


def test_a_stored_pattern_the_engine_refuses_fails_the_answer_and_not_the_form():
    """Lookahead ran on Python's ``re``, so saved forms may have one: the form still loads (and can be repaired), only
    the answer is refused."""
    version = SimpleNamespace(schema_json=_raw_with_pattern("(?!0).+"))
    schema = schema_from_form(SimpleNamespace(current_version=version))
    assert _codes(normalize_answers(schema, {"phone": "123"})) == {("phone", "schema_invalid")}


def _s(*fields):
    return FormSchema(sections=[FormSection(key="s", fields=list(fields))])


def _codes(result):
    return {(e.field, e.code) for e in result.errors}


def test_number_checkbox_multi_select_and_date_are_coerced_to_typed_values():
    schema = _s(
        FormField(key="age", kind="number", label="A"),
        FormField(key="ok", kind="checkbox", label="O"),
        FormField(key="days", kind="multi_select", label="D", options=["sat", "sun"]),
        FormField(key="born", kind="date", label="B"),
    )
    r = normalize_answers(schema, {"age": "17", "ok": "true", "days": ["sun"], "born": "2001-02-03"})
    assert r.errors == [] and r.values == {"age": 17, "ok": True, "days": ["sun"], "born": "2001-02-03"}
    assert normalize_answers(schema, {"age": "1.5"}).values["age"] == 1.5
    bad = normalize_answers(schema, {"age": "x", "ok": "maybe", "days": ["mon"], "born": "03.02.2001"})
    assert _codes(bad) == {
        ("age", "invalid_type"),
        ("ok", "invalid_type"),
        ("days", "invalid_option"),
        ("born", "invalid_type"),
    }
    # A float round-trip would round an integer above 2**53 into a different number.
    big = 12345678901234567890
    assert normalize_answers(schema, {"age": big}).values["age"] == big
    assert normalize_answers(schema, {"age": str(big)}).values["age"] == big


def test_an_unanswered_optional_number_or_date_is_not_a_type_error():
    """Every other coercer reads a missing answer as "nothing"; these two read it
    as a wrong type, so a full submission to a form that merely OFFERS an optional
    number or date was rejected for both of them."""
    schema = _s(
        FormField(key="age", kind="number", label="A"),
        FormField(key="born", kind="date", label="B"),
    )

    result = normalize_answers(schema, {})

    assert result.errors == [] and result.values == {}


def test_role_ranks_are_coerced_per_role_and_never_tied_to_the_roles_answer():
    schema = _s(
        FormField(key="current_rank", kind="role_ranks", label="Current", required=True),
        FormField(key="peak_rank", kind="role_ranks", label="Peak"),
    )

    # Only the roles the registrant filled in are stored, whatever `roles` says,
    # and a block left entirely blank is no answer rather than a dict of nulls.
    ok = normalize_answers(schema, {"current_rank": {"tank": "3200", "damage": 2915, "support": ""}, "peak_rank": {}})
    assert ok.errors == []
    assert ok.values == {"current_rank": {"tank": 3200, "damage": 2915}}

    # A required block with nothing in it is missing, not malformed.
    assert _codes(normalize_answers(schema, {"current_rank": {}})) == {("current_rank", "required")}
    assert _codes(normalize_answers(schema, {"current_rank": "3200"})) == {("current_rank", "invalid_type")}
    assert _codes(normalize_answers(schema, {"current_rank": {"tank": "3200.5"}})) == {("current_rank", "invalid_type")}
    # This pure layer accepts another discipline's codes; the registration service checks its vocabulary.
    assert normalize_answers(schema, {"current_rank": {"healer": "3200"}}).values == {"current_rank": {"healer": 3200}}
    assert _codes(normalize_answers(schema, {"current_rank": {"": "3200"}})) == {("current_rank", "invalid_option")}


def test_a_required_rank_block_wants_a_rank_on_every_declared_role_and_only_those():
    schema = _s(
        FormField(key="roles", kind="builtin"),
        FormField(key="current_rank", kind="role_ranks", label="Current", required=True),
    )
    roles = [{"role": "tank", "is_primary": True}, {"role": "support", "is_primary": False}]

    # Signed up for tank and support, rated only tank: the support rank is missing.
    partial = normalize_answers(schema, {"roles": roles, "current_rank": {"tank": 3200}})
    assert _codes(partial) == {("current_rank", "required")}
    assert partial.errors[0].params["roles"] == ("support",)

    both = normalize_answers(schema, {"roles": roles, "current_rank": {"tank": 3200, "support": 2915}})
    assert both.errors == []

    # A rank on a role nobody signed up for is extra information, not an error.
    extra = normalize_answers(schema, {"roles": roles, "current_rank": {"tank": 3200, "support": 2915, "damage": 4100}})
    assert extra.errors == []
    assert extra.values["current_rank"] == {"tank": 3200, "damage": 4100, "support": 2915}

    # An organizer writing somebody else's row is not held to the registrant's rule.
    lenient = normalize_answers(schema, {"roles": roles, "current_rank": {"tank": 3200}}, enforce_required=False)
    assert lenient.errors == []


def test_a_battle_tag_is_matched_in_its_canonical_form():
    """The grammar has no room for the spacing humans type around the ``#``, so
    the pattern runs on the provider's canonical form -- the same one the stored
    identity row and the verified-identity lookup use."""
    schema = _s(FormField(key="identity_battlenet", kind="builtin"))

    result = normalize_answers(schema, {"identity_battlenet": ["Player # 1234", "Alt # 1111"]})

    assert result.errors == []
    # Stored in display form: spacing around ``#`` goes, casing stays.
    assert result.values == {"identity_battlenet": ["Player#1234", "Alt#1111"]}


def test_identity_answers_dedupe_by_the_providers_matching_rule():
    """``Player#1234`` and ``player # 1234`` are one account, not two smurfs."""
    schema = _s(FormField(key="identity_battlenet", kind="builtin"))

    result = normalize_answers(schema, {"identity_battlenet": ["Player#1234", "player # 1234", "", "Alt#1111"]})

    assert result.errors == []
    assert result.values == {"identity_battlenet": ["Player#1234", "Alt#1111"]}


def test_more_handles_than_the_field_allows_is_too_many():
    """Battle.net defaults to 5; every other identity to one."""
    schema = _s(
        FormField(key="identity_battlenet", kind="builtin"),
        FormField(key="identity_discord", kind="builtin"),
    )

    result = normalize_answers(
        schema,
        {
            "identity_battlenet": [f"Player#{1000 + i}" for i in range(6)],
            "identity_discord": ["one", "two"],
        },
    )

    assert _codes(result) == {("identity_battlenet", "too_many"), ("identity_discord", "too_many")}
    assert {e.field: e.params.get("max") for e in result.errors} == {
        "identity_battlenet": 5,
        "identity_discord": 1,
    }


def test_an_identity_answer_must_be_a_list_of_strings():
    schema = _s(FormField(key="identity_battlenet", kind="builtin"))

    assert _codes(normalize_answers(schema, {"identity_battlenet": "Player#1234"})) == {
        ("identity_battlenet", "invalid_type")
    }
    assert _codes(normalize_answers(schema, {"identity_battlenet": [123]})) == {("identity_battlenet", "invalid_type")}


def test_required_checkbox_must_be_true_and_required_reports_every_missing_field():
    schema = _s(
        FormField(key="rules", kind="checkbox", label="R", required=True),
        FormField(key="vk", kind="text", label="V", required=True),
    )
    r = normalize_answers(schema, {"rules": False, "vk": "  "})
    assert _codes(r) == {("rules", "required"), ("vk", "required")}
    assert normalize_answers(schema, {"vk": "x"}, enforce_required=False).errors == []


def test_hidden_field_is_dropped_and_never_required():
    schema = _s(
        FormField(key="stream_pov", kind="builtin"),
        FormField(
            key="identity_twitch",
            kind="builtin",
            required=True,
            visible_when={"field": "stream_pov", "op": "truthy"},
        ),
    )
    r = normalize_answers(schema, {"stream_pov": False, "identity_twitch": ["abcd"]})
    assert r.errors == [] and "identity_twitch" not in r.values
    r2 = normalize_answers(schema, {"stream_pov": True})
    assert _codes(r2) == {("identity_twitch", "required")}


def test_default_patterns_apply_server_side_and_explicit_regex_wins():
    schema = _s(
        FormField(key="identity_discord", kind="builtin"),
        FormField(key="site", kind="url", label="S"),
        FormField(
            key="identity_battlenet",
            kind="builtin",
            validation={"regex": "^x#[0-9]{4}$", "error_message": "X only"},
        ),
    )
    r = normalize_answers(
        schema,
        {"identity_discord": ["Bad Name!"], "site": "ftp://x", "identity_battlenet": ["Y#1234"]},
    )
    assert _codes(r) == {
        ("identity_discord", "invalid_format"),
        ("site", "invalid_format"),
        ("identity_battlenet", "invalid_format"),
    }
    assert next(e for e in r.errors if e.field == "identity_battlenet").msg == "X only"


def test_an_organizers_regex_narrows_an_accounts_format_and_never_replaces_it():
    def battletag(regex):
        return FormField(
            key="identity_battlenet", kind="builtin", validation={"regex": regex, "error_message": "Team accounts only"}
        )

    def refusal(field, handle):
        errors = normalize_answers(_s(field), {field.key: [handle]}).errors
        return errors[0].msg if errors else None

    # A looser regex opens nothing, and its message is not shown for a rule that is not its own.
    assert refusal(battletag(".*"), "not a battletag") == "Invalid format."
    assert refusal(battletag(".*"), "Player#1234") is None
    # A stricter one still applies on top, and one equal to the built-in format keeps the organizer's wording.
    assert refusal(battletag("owt.*"), "Player#1234") == "Team accounts only"
    assert refusal(battletag("owt.*"), "OwtPlayer#1234") is None
    assert refusal(battletag("([^#]{2,12}#[0-9]{4,})"), "not a battletag") == "Team accounts only"

    site = FormField(key="site", kind="url", label="S", validation={"regex": "example\\.org/.+"})
    assert normalize_answers(_s(site), {"site": "example.org/me"}).errors == []


def test_unknown_key_and_partial_semantics():
    schema = _s(
        FormField(key="vk", kind="text", label="V", required=True),
        FormField(key="tg", kind="text", label="T"),
    )
    assert _codes(normalize_answers(schema, {"nope": 1})) == {("nope", "unknown_field"), ("vk", "required")}
    assert normalize_answers(schema, {"tg": "x"}, partial=True).errors == []


def test_evaluate_condition_ops():
    from shared.domain.forms import Condition

    assert evaluate_condition(Condition(field="a", op="eq", value="x"), {"a": "x"})
    assert evaluate_condition(Condition(field="a", op="neq", value="x"), {"a": "y"})
    assert evaluate_condition(Condition(field="a", op="in", value=["x", "y"]), {"a": "y"})
    assert evaluate_condition(Condition(field="a", op="in", value=["x"]), {"a": ["x", "z"]})
    assert evaluate_condition(Condition(field="a", op="truthy"), {"a": "true"})
    assert not evaluate_condition(Condition(field="a", op="truthy"), {"a": "false"})
    assert not evaluate_condition(Condition(field="a", op="truthy"), {})


def test_editable_is_closed_by_default_and_reports_an_allowlist():
    """The deploy must not widen what a registrant may rewrite: a schema nobody
    re-opened in the builder keeps every question frozen."""
    schema = _schema(
        FormField(key="identity_battlenet", kind="builtin"),
        FormField(key="public_notes", kind="builtin", editable=True),
    )
    assert schema.field("identity_battlenet").editable is False
    assert schema.editable_keys() == frozenset({"public_notes"})


def test_a_stored_document_without_the_flag_canonicalizes_to_the_default():
    """``apply_schema`` dedupes versions on ``canonical_json`` after re-validating
    the STORED side, so shipping the flag must not append a cosmetic version to
    every existing form."""
    stored = _schema(FormField(key="identity_battlenet", kind="builtin")).model_dump(mode="json")
    for section in stored["sections"]:
        for field in section["fields"]:
            del field["editable"]

    assert FormSchema.model_validate(stored).canonical_json() == (
        _schema(FormField(key="identity_battlenet", kind="builtin")).canonical_json()
    )


def test_the_reserve_builtin_is_a_public_switch():
    schema = _schema(FormField(key="reserve", kind="builtin"))

    assert builtin_spec("reserve").fixed_visibility == "public"
    assert schema.public_keys() == frozenset({"reserve"})
    # Coerced like a checkbox, not stored as the string a form encoding sends.
    assert normalize_answers(schema, {"reserve": "true"}).values == {"reserve": True}
