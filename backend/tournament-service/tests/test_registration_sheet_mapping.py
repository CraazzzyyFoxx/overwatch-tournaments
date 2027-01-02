"""Unit tests for the Google Sheets → registration mapping engine v2.

Covers the pure catalog/validation/coercion module (``mapping_catalog``) plus the
engine refactor in ``admin.py`` (custom-field parsing, per-row error collection,
language-agnostic suggestions). Pure unit tests — no database — mirroring the
existing registration test bootstrap.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "tournament-service"))


catalog = importlib.import_module("src.domain.registration.mapping_catalog")
sheet_parsing = importlib.import_module("src.domain.registration.sheet_parsing")
sheet_sync = importlib.import_module("src.services.registration.sheet_sync")

from shared.domain.forms import FieldValidation, FormField, FormSchema, FormSection  # noqa: E402

ROLE_CODES = ("tank", "damage", "support")


def _schema(*fields: FormField) -> FormSchema:
    return FormSchema(sections=[FormSection(key="s", fields=list(fields))])


#: Every builtin key the shipped form asks about, so the "full" target set below
#: is what a form declaring all of them offers.
ALL_ANSWER_FIELDS = tuple(
    FormField(key=key, kind="builtin", visibility="organizers" if key == "organizer_notes" else "public")
    for key in catalog.ANSWER_TARGET_KEYS
)


#: A form that asks every builtin question, so the whole builtin target set is
#: mappable. Most tests below are about parsers and columns, not about which
#: questions exist.
FULL_SCHEMA = _schema(*ALL_ANSWER_FIELDS)


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------


def test_an_answer_target_is_offered_only_while_its_question_exists():
    """A builtin target the form does not ask about is not mappable at all.

    Otherwise binding a column to it passes ``validate_mapping_config`` — the
    key is a permanent member of the catalog — and then every sync discards
    that column with nothing said anywhere.
    """
    schema = _schema(
        FormField(key="identity_battlenet", kind="builtin", required=True),
        FormField(key="identity_discord", kind="builtin"),
    )
    keys = {spec.key for spec in catalog.build_target_specs(schema, role_codes=ROLE_CODES)}

    assert "identity_battlenet" in keys
    assert "identity_discord" in keys
    assert not keys & {"identity_boosty", "identity_vk", "identity_youtube", "stream_pov", "organizer_notes"}
    # Organizer state is never a question, so it is always offered.
    assert {"admin_notes", "display_name", "source_record_key", "roles.tank.rank_value"} <= keys


def test_custom_field_specs_added_with_type_parsers():
    schema = _schema(
        FormField(key="age", label="Age", kind="number"),
        FormField(key="region", label="Region", kind="select", options=["EU", "NA"]),
        FormField(key="agree", label="Agree", kind="checkbox"),
        FormField(key="bio", label="Bio", kind="text"),
    )
    specs = catalog.target_spec_map(schema, role_codes=ROLE_CODES)
    assert specs["custom_fields.age"].default_parser == catalog.PARSER_INTEGER
    assert specs["custom_fields.region"].default_parser == catalog.PARSER_STRING
    assert specs["custom_fields.agree"].default_parser == catalog.PARSER_BOOLEAN
    assert specs["custom_fields.bio"].default_parser == catalog.PARSER_STRING
    assert specs["custom_fields.age"].group == "custom_fields"


def test_parser_catalog_covers_all_accepted_parsers():
    referenced = {
        p
        for spec in catalog.build_target_specs(_schema(*ALL_ANSWER_FIELDS), role_codes=ROLE_CODES)
        for p in spec.accepted_parsers
    }
    assert referenced <= catalog.VALID_PARSERS


def test_mapping_catalog_includes_all_value_mapping_categories():
    built = sheet_sync.build_mapping_catalog(None, role_codes=ROLE_CODES)
    assert {category["category"] for category in built["value_categories"]} == {
        "booleans",
        "roles",
        "subroles",
        "role_subroles",
        "divisions",
    }


def test_mapping_catalog_merges_saved_value_maps():
    built = sheet_sync.build_mapping_catalog(
        None, role_codes=ROLE_CODES, value_mapping={"roles": {"healer": "support"}}
    )
    categories = {category["category"]: category["entries"] for category in built["value_categories"]}
    assert categories["roles"]["healer"] == "support"
    assert "tank" not in categories["roles"]


# ---------------------------------------------------------------------------
# Custom-field coercion
# ---------------------------------------------------------------------------


def test_coerce_number_ok_and_blank_and_bad():
    field_def = FormField(key="age", label="Age", kind="number")
    assert catalog.coerce_custom_field_value(field_def, "42").value == 42
    assert catalog.coerce_custom_field_value(field_def, "  ").value is None
    bad = catalog.coerce_custom_field_value(field_def, "abc")
    assert bad.value is None
    assert bad.error is not None


def test_coerce_checkbox_uses_boolean_defaults_and_value_map():
    field_def = FormField(key="agree", label="Agree", kind="checkbox")
    assert catalog.coerce_custom_field_value(field_def, "да").value is True
    assert catalog.coerce_custom_field_value(field_def, "no").value is False
    # Custom boolean mapping wins.
    result = catalog.coerce_custom_field_value(field_def, "oui", value_mapping={"booleans": {"oui": True}})
    assert result.value is True
    overridden = catalog.coerce_custom_field_value(field_def, "yes", value_mapping={"booleans": {"yes": False}})
    assert overridden.value is False


def test_coerce_select_warns_outside_options():
    field_def = FormField(key="region", label="Region", kind="select", options=["EU", "NA"])
    ok = catalog.coerce_custom_field_value(field_def, "EU")
    assert ok.value == "EU" and ok.warning is None
    outside = catalog.coerce_custom_field_value(field_def, "ASIA")
    assert outside.value == "ASIA" and outside.warning is not None


def test_coerce_text_regex_warning():
    field_def = FormField(
        key="code",
        label="Code",
        kind="text",
        validation=FieldValidation(regex=r"\d{3}", error_message="need 3 digits"),
    )
    assert catalog.coerce_custom_field_value(field_def, "123").warning is None
    bad = catalog.coerce_custom_field_value(field_def, "ab")
    assert bad.value == "ab" and bad.warning == "need 3 digits"


def test_coerce_text_runs_an_organizers_pattern_in_linear_time_and_skips_an_unusable_one():
    def coerce(regex: str, value: str):
        field_def = FormField(key="code", label="Code", kind="text", validation={"regex": "x"})
        field_def.validation.regex = regex
        return catalog.coerce_custom_field_value(field_def, value)

    assert coerce("(a+)+b", "a" * 5000).warning is not None
    assert coerce("(?!0).+", "012").warning is None


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _specs():
    return catalog.target_spec_map(FULL_SCHEMA, role_codes=ROLE_CODES)


def _codes(issues):
    return {issue.code for issue in issues}


def test_validate_valid_config_has_no_issues():
    config = {"targets": {"identity_battlenet": {"mode": "columns", "columns": ["A"], "parser": "battle_tag_list"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A", "B"])
    assert issues == []


def test_validate_unknown_target():
    config = {"targets": {"nope": {"mode": "columns", "columns": ["A"]}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A"])
    assert "unknown_target" in _codes(issues)


def test_validate_unknown_column():
    config = {"targets": {"identity_battlenet": {"mode": "columns", "columns": ["Z"], "parser": "battle_tag_list"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A"])
    assert "unknown_column" in _codes(issues)


def test_validate_too_many_columns_on_single():
    # ``source_record_key`` is the single-column identity target; the game
    # identity itself takes main + smurf columns (below).
    config = {"targets": {"source_record_key": {"mode": "columns", "columns": ["A", "B"], "parser": "battle_tag"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A", "B"])
    assert "too_many_columns" in _codes(issues)


def test_validate_multi_column_allowed_on_game_identity():
    # One target, main first and smurfs after -- what used to be battle_tag +
    # smurf_tags.
    config = {
        "targets": {
            "identity_battlenet": {"mode": "columns", "columns": ["A", "B", "C"], "parser": "battle_tag_list"},
        }
    }
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A", "B", "C"])
    assert issues == []


def test_validate_invalid_parser_for_target():
    config = {"targets": {"identity_battlenet": {"mode": "columns", "columns": ["A"], "parser": "datetime"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A"])
    assert "invalid_parser_for_target" in _codes(issues)


def test_validate_missing_constant_value():
    config = {
        "targets": {
            "identity_battlenet": {"mode": "columns", "columns": ["A"], "parser": "battle_tag_list"},
            "stream_pov": {"mode": "constant", "parser": "boolean"},
        }
    }
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A"])
    assert "missing_constant_value" in _codes(issues)


def test_validate_missing_identity_target():
    config = {"targets": {"display_name": {"mode": "columns", "columns": ["A"], "parser": "string"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=["A"])
    assert "missing_identity_target" in _codes(issues)


def test_validate_skips_column_checks_without_headers():
    config = {"targets": {"identity_battlenet": {"mode": "columns", "columns": ["Z"], "parser": "battle_tag_list"}}}
    issues = catalog.validate_mapping_config(config, target_specs=_specs(), header_keys=None)
    assert "unknown_column" not in _codes(issues)


# ---------------------------------------------------------------------------
# Row disposition
# ---------------------------------------------------------------------------


def test_classify_row_disposition():
    known_keys = {"abc#1"}
    known_handles = {"def#2"}
    assert (
        catalog.classify_row_disposition(None, None, known_source_keys=known_keys, known_handle_keys=known_handles)
        == "skip"
    )
    assert (
        catalog.classify_row_disposition("abc#1", None, known_source_keys=known_keys, known_handle_keys=known_handles)
        == "update"
    )
    assert (
        catalog.classify_row_disposition(
            "new#9", "def#2", known_source_keys=known_keys, known_handle_keys=known_handles
        )
        == "update"
    )
    assert (
        catalog.classify_row_disposition(
            "new#9", "zzz#3", known_source_keys=known_keys, known_handle_keys=known_handles
        )
        == "create"
    )


# ---------------------------------------------------------------------------
# Engine: suggestions are language-agnostic
# ---------------------------------------------------------------------------


def test_suggest_mapping_matches_english_and_russian_headers():
    russian = ["Отметка времени", "Ваш Battle Tag", "Укажите вашу роль", "Смурф аккаунты"]
    english = ["Timestamp", "Your Battle Tag", "Your role", "Smurf accounts"]
    for headers in (russian, english):
        mapping = sheet_parsing.suggest_mapping_from_headers(
            headers, role_codes=ROLE_CODES, schema=FULL_SCHEMA, provider="battlenet"
        )
        targets = mapping["targets"]
        # Main and smurf columns are now ONE multi-column target, main first.
        assert targets["identity_battlenet"]["mode"] == "columns"
        assert len(targets["identity_battlenet"]["columns"]) == 2
        assert targets["identity_battlenet"]["columns"][0] == headers[1]
        assert targets["submitted_at"]["mode"] == "columns"
        assert targets["source_roles.primary"]["mode"] == "columns"


def test_suggest_disabled_targets_present_as_hints():
    mapping = sheet_parsing.suggest_mapping_from_headers(
        ["Random column"], role_codes=ROLE_CODES, schema=FULL_SCHEMA, provider="battlenet"
    )
    # Unmatched targets remain present but disabled (hints, not mappings).
    assert mapping["targets"]["identity_battlenet"]["mode"] == "disabled"


def test_suggest_mapping_matches_custom_field_label_case_insensitively():
    schema = _schema(FormField(key="favorite_map", label="Favorite Map", kind="text"))
    mapping = sheet_parsing.suggest_mapping_from_headers(
        ["FAVORITE MAP"], role_codes=ROLE_CODES, schema=schema, provider="battlenet"
    )
    assert mapping["targets"]["custom_fields.favorite_map"]["mode"] == "columns"


# ---------------------------------------------------------------------------
# Engine: parse_sheet_row_detailed writes custom answers & collects errors
# ---------------------------------------------------------------------------


def _grid():
    # Minimal grid stub: division_to_rank isn't exercised by these rows.
    return SimpleNamespace(resolve_rank_from_division=lambda n: None)


def test_sheet_game_handles_use_the_target_provider_and_keep_distinct_match_keys():
    cases = (
        ("battlenet", "BattleTag", "Main#1234, Alt#5678", ["Main#1234", "Alt#5678"], "main#1234"),
        ("riot", "Riot ID", "Faker#KR1", ["Faker#KR1"], "faker#kr1"),
        ("riot", "Riot ID", " Hide On Bush # KR1 ", ["Hide On Bush#KR1"], "hide on bush#kr1"),
        ("riot", "Riot ID", "Foo Bar#123", ["Foo Bar#123"], "foo bar#123"),
        ("riot", "Riot ID", "FooBar#123", ["FooBar#123"], "foobar#123"),
        ("riot", "Riot ID", "Name, With Comma#EUW", ["Name, With Comma#EUW"], "name, with comma#euw"),
        ("riot", "Riot ID", "Main#KR1\nAlt#EUW", ["Main#KR1", "Alt#EUW"], "main#kr1"),
        # Invalid input must reach answer validation, not disappear as an empty identity.
        ("riot", "Riot ID", "Invalid#TOOLONG", ["Invalid#TOOLONG"], "invalid#toolong"),
    )
    for provider, header, raw, handles, key in cases:
        target = f"identity_{provider}"
        schema = _schema(FormField(key=target, kind="builtin"))
        specs = catalog.target_spec_map(schema, role_codes=ROLE_CODES)
        mapping = sheet_parsing.suggest_mapping_from_headers(
            [header], schema=schema, role_codes=ROLE_CODES, provider=provider
        )
        mapping["targets"]["source_record_key"] = {"mode": "disabled"}
        assert catalog.validate_mapping_config(mapping, target_specs=specs, header_keys=[header]) == []
        result = sheet_parsing.parse_sheet_row_detailed(
            headers=[header],
            row=[raw],
            mapping_config=mapping,
            value_mapping=None,
            grid=_grid(),
            role_codes=ROLE_CODES,
            schema=schema,
            provider=provider,
        )
        assert result.errors == []
        assert result.fields["answers"][target] == handles
        assert result.fields["source_record_key"] == key


def test_explicit_sheet_record_keys_keep_their_existing_normalization():
    schema = _schema(FormField(key="identity_riot", kind="builtin"))
    result = sheet_parsing.parse_sheet_row_detailed(
        headers=["Riot ID", "Key"],
        row=["Hide On Bush#KR1", " My Record 1 "],
        mapping_config={
            "targets": {
                "identity_riot": {"mode": "columns", "columns": ["Riot ID"], "parser": "battle_tag_list"},
                "source_record_key": {"mode": "columns", "columns": ["Key"], "parser": "string"},
            }
        },
        value_mapping=None,
        grid=_grid(),
        role_codes=ROLE_CODES,
        schema=schema,
        provider="riot",
    )
    assert result.errors == []
    assert result.fields["source_record_key"] == "myrecord1"
    assert result.fields["answers"]["identity_riot"] == ["Hide On Bush#KR1"]


def test_a_row_is_identified_by_the_owner_providers_handle_only():
    """A row carrying a Riot ID and a BattleTag is keyed, named and primary-handled by the
    OWNING provider; the other game's handle stays an answer, never the identity. With the
    owner's handle blank there is no identity at all."""
    schema = _schema(
        FormField(key="identity_riot", kind="builtin"), FormField(key="identity_battlenet", kind="builtin")
    )
    mapping = {
        "targets": {
            "identity_riot": {"mode": "columns", "columns": ["Riot ID"], "parser": "battle_tag_list"},
            "identity_battlenet": {"mode": "columns", "columns": ["BattleTag"], "parser": "battle_tag_list"},
        }
    }

    def parse(provider: str, row: list[str]):
        return sheet_parsing.parse_sheet_row_detailed(
            headers=["Riot ID", "BattleTag"],
            row=row,
            mapping_config=mapping,
            value_mapping=None,
            grid=_grid(),
            role_codes=ROLE_CODES,
            schema=schema,
            provider=provider,
        )

    both = ["Hide On Bush#KR1", "Player#1234"]
    riot = parse("riot", both).fields
    battlenet = parse("battlenet", both).fields
    assert (riot["source_record_key"], riot["display_name"]) == ("hide on bush#kr1", "Hide On Bush#KR1")
    assert (battlenet["source_record_key"], battlenet["display_name"]) == ("player#1234", "Player#1234")
    assert riot["answers"]["identity_battlenet"] == ["Player#1234"]
    assert battlenet["answers"]["identity_riot"] == ["Hide On Bush#KR1"]
    assert parse("riot", ["", "Player#1234"]).fields is None


def test_division_value_mapping_returns_configured_rank():
    rank = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="division_to_rank",
        values=["Gold 2"],
        value_mapping={"divisions": {"gold 2": 2450}},
        grid=_grid(),
    )
    assert rank == 2450


def test_parse_sheet_row_writes_custom_fields():
    headers = ["BattleTag", "Age", "Region"]
    row = ["Player#1111", "25", "EU"]
    mapping = {
        "targets": {
            "identity_battlenet": {"mode": "columns", "columns": ["BattleTag"], "parser": "battle_tag_list"},
            "source_record_key": {"mode": "columns", "columns": ["BattleTag"], "parser": "battle_tag"},
            "custom_fields.age": {"mode": "columns", "columns": ["Age"], "parser": "integer"},
            "custom_fields.region": {"mode": "columns", "columns": ["Region"], "parser": "string"},
        }
    }
    schema = _schema(
        FormField(key="identity_battlenet", kind="builtin"),
        FormField(key="age", label="Age", kind="number"),
        FormField(key="region", label="Region", kind="select", options=["EU", "NA"]),
    )
    result = sheet_parsing.parse_sheet_row_detailed(
        role_codes=ROLE_CODES,
        headers=headers,
        row=row,
        mapping_config=mapping,
        value_mapping=None,
        grid=_grid(),
        schema=schema,
        provider="battlenet",
    )
    assert result.fields is not None
    # Every identity answer is a list of handles, primary first.
    assert result.fields["answers"] == {"identity_battlenet": ["Player#1111"], "age": 25, "region": "EU"}


def test_parse_sheet_row_omits_unmapped_custom_fields():
    headers = ["BattleTag", "Age"]
    row = ["Player#1111", "25"]
    mapping = {
        "targets": {
            "identity_battlenet": {"mode": "columns", "columns": ["BattleTag"], "parser": "battle_tag_list"},
            "custom_fields.age": {"mode": "disabled", "parser": "integer"},
        }
    }
    schema = _schema(
        FormField(key="identity_battlenet", kind="builtin"), FormField(key="age", label="Age", kind="number")
    )
    result = sheet_parsing.parse_sheet_row_detailed(
        role_codes=ROLE_CODES,
        headers=headers,
        row=row,
        mapping_config=mapping,
        value_mapping=None,
        grid=_grid(),
        schema=schema,
        provider="battlenet",
    )
    assert result.fields is not None
    assert result.fields["answers"] == {"identity_battlenet": ["Player#1111"]}


def test_parse_sheet_row_collects_custom_field_error():
    headers = ["BattleTag", "Age"]
    row = ["Player#1111", "not-a-number"]
    mapping = {
        "targets": {
            "identity_battlenet": {"mode": "columns", "columns": ["BattleTag"], "parser": "battle_tag_list"},
            "custom_fields.age": {"mode": "columns", "columns": ["Age"], "parser": "integer"},
        }
    }
    schema = _schema(
        FormField(key="identity_battlenet", kind="builtin"), FormField(key="age", label="Age", kind="number")
    )
    result = sheet_parsing.parse_sheet_row_detailed(
        role_codes=ROLE_CODES,
        headers=headers,
        row=row,
        mapping_config=mapping,
        value_mapping=None,
        grid=_grid(),
        schema=schema,
        provider="battlenet",
    )
    assert result.fields is not None
    assert any(e["target"] == "custom_fields.age" for e in result.errors)


def test_parse_sheet_row_skip_without_identity_returns_none_fields():
    headers = ["Name"]
    row = ["nobody"]
    mapping = {"targets": {"display_name": {"mode": "columns", "columns": ["Name"], "parser": "string"}}}
    result = sheet_parsing.parse_sheet_row_detailed(
        role_codes=ROLE_CODES,
        headers=headers,
        row=row,
        mapping_config=mapping,
        value_mapping=None,
        grid=_grid(),
        schema=FULL_SCHEMA,
        provider="battlenet",
    )
    assert result.fields is None


# ---------------------------------------------------------------------------
# New parsers: role_subrole_token and sr_value
# ---------------------------------------------------------------------------


def test_role_subrole_token_custom_hitscan():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Хитскан ДПС"],
        value_mapping={"role_subroles": {"хитскан дпс": {"role": "damage", "subrole": "hitscan"}}},
        grid=_grid(),
    )
    assert result == {"role": "damage", "subrole": "hitscan"}


def test_role_subrole_token_custom_flex():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Флекс"],
        value_mapping={"role_subroles": {"флекс": {"role": "flex", "subrole": None}}},
        grid=_grid(),
    )
    assert result == {"role": "flex", "subrole": None}


def test_role_subrole_token_custom_map():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["heal"],
        value_mapping={"role_subroles": {"heal": {"role": "support", "subrole": "main_heal"}}},
        grid=_grid(),
    )
    assert result == {"role": "support", "subrole": "main_heal"}


def test_role_subrole_token_explicit_role_no_subrole():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["tank"],
        value_mapping={"role_subroles": {"tank": {"role": "tank", "subrole": None}}},
        grid=_grid(),
    )
    assert result == {"role": "tank", "subrole": None}


def test_role_subrole_token_no_mapping_returns_none():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["tank"],
        value_mapping={},
        grid=_grid(),
    )
    assert result is None


def test_role_subrole_token_unknown_returns_none():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["unknown_value_xyz"],
        value_mapping={},
        grid=_grid(),
    )
    assert result is None


_SUBROLE_CATALOG = {
    "tank": [],
    "damage": [{"slug": "hitscan", "label": "Hitscan"}],
    "support": [{"slug": "main_heal", "label": "Main Heal"}],
}


def test_map_subrole_token_accepts_catalog_slug_without_value_map():
    assert sheet_parsing.map_subrole_token("hitscan", {}, _SUBROLE_CATALOG) == "hitscan"


def test_map_subrole_token_rejects_unknown_when_catalog():
    assert sheet_parsing.map_subrole_token("burst", {}, _SUBROLE_CATALOG) is None


def test_map_subrole_token_mapped_value_must_be_in_catalog():
    assert sheet_parsing.map_subrole_token("хит", {"subroles": {"хит": "hitscan"}}, _SUBROLE_CATALOG) == "hitscan"
    assert sheet_parsing.map_subrole_token("хит", {"subroles": {"хит": "burst"}}, _SUBROLE_CATALOG) is None


def test_role_subrole_rejects_unknown_subrole_when_catalog():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["heal"],
        value_mapping={"role_subroles": {"heal": {"role": "support", "subrole": "not_a_real"}}},
        grid=_grid(),
        subrole_catalog=_SUBROLE_CATALOG,
    )
    assert result is None


def test_role_subrole_accepts_catalog_subrole():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["heal"],
        value_mapping={"role_subroles": {"heal": {"role": "support", "subrole": "main_heal"}}},
        grid=_grid(),
        subrole_catalog=_SUBROLE_CATALOG,
    )
    assert result == {"role": "support", "subrole": "main_heal"}


def test_validate_value_mapping_unknown_subrole():
    issues = catalog.validate_value_mapping_subroles({"subroles": {"foo": "burst"}}, _SUBROLE_CATALOG)
    assert any(issue.code == "unknown_subrole" for issue in issues)


def test_mapping_catalog_includes_subrole_catalog():
    built = sheet_sync.build_mapping_catalog(None, role_codes=ROLE_CODES, subrole_catalog=_SUBROLE_CATALOG)
    assert built["subrole_catalog"] == _SUBROLE_CATALOG


def test_catalog_slugs_none_skips_enforcement():
    from shared.domain.player_sub_roles import catalog_slugs

    assert catalog_slugs(None) is None
    assert catalog_slugs(_SUBROLE_CATALOG, "damage") == {"hitscan"}
    assert catalog_slugs(_SUBROLE_CATALOG) == {"hitscan", "main_heal"}


def test_sr_value_numeric_string():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="sr_value",
        values=["2500"],
        value_mapping={},
        grid=_grid(),
    )
    assert result == 2500


def test_sr_value_text_label_from_divisions_map():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="sr_value",
        values=["Gold 3"],
        value_mapping={"divisions": {"Gold 3": 2800}},
        grid=_grid(),
    )
    assert result == 2800


def test_sr_value_empty_returns_none():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="sr_value",
        values=[],
        value_mapping={},
        grid=_grid(),
    )
    assert result is None


# ---------------------------------------------------------------------------
# build_registration_role_payloads: priority order and flex detection
# ---------------------------------------------------------------------------


def _make_parsed(primary, additional=None, is_flex=False, roles=None):
    return {
        "source_roles": {"primary": primary, "additional": additional or []},
        "is_flex": is_flex,
        "roles": roles or {},
    }


def test_priority_follows_declaration_order():
    parsed = _make_parsed(
        primary="damage",
        additional=["support"],
        roles={
            "damage": {"rank_value": 2500, "subrole": None, "is_active": True, "priority": None},
            "support": {"rank_value": 2300, "subrole": None, "is_active": True, "priority": None},
        },
    )
    payloads = sheet_parsing.build_registration_role_payloads(parsed, role_codes=ROLE_CODES)
    by_role = {p["role"]: p for p in payloads}
    assert by_role["damage"]["priority"] == 0
    assert by_role["support"]["priority"] == 1


def test_flex_token_in_primary_sets_is_full_flex():
    parsed = _make_parsed(
        primary={"role": "flex", "subrole": None},
        roles={
            "tank": {"rank_value": 2000, "subrole": None, "is_active": True, "priority": None},
            "damage": {"rank_value": 2200, "subrole": None, "is_active": True, "priority": None},
            "support": {"rank_value": 2100, "subrole": None, "is_active": True, "priority": None},
        },
    )
    payloads = sheet_parsing.build_registration_role_payloads(parsed, role_codes=ROLE_CODES)
    assert all(p["is_primary"] for p in payloads)


def test_subrole_from_token_propagates_to_payload():
    parsed = _make_parsed(
        primary={"role": "damage", "subrole": "hitscan"},
        roles={"damage": {"rank_value": 2500, "subrole": None, "is_active": True, "priority": None}},
    )
    payloads = sheet_parsing.build_registration_role_payloads(parsed, role_codes=ROLE_CODES)
    damage_payload = next(p for p in payloads if p["role"] == "damage")
    assert damage_payload["subrole"] == "hitscan"


def test_explicit_subrole_wins_over_token_subrole():
    parsed = _make_parsed(
        primary={"role": "damage", "subrole": "hitscan"},
        roles={"damage": {"rank_value": 2500, "subrole": "projectile", "is_active": True, "priority": None}},
    )
    payloads = sheet_parsing.build_registration_role_payloads(parsed, role_codes=ROLE_CODES)
    damage_payload = next(p for p in payloads if p["role"] == "damage")
    assert damage_payload["subrole"] == "projectile"


def test_subrole_from_additional_token_propagates_to_payload():
    parsed = _make_parsed(
        primary={"role": "damage", "subrole": "hitscan"},
        additional=[{"role": "support", "subrole": "main_heal"}],
        roles={
            "damage": {"rank_value": 2500, "subrole": None, "is_active": True, "priority": None},
            "support": {"rank_value": 2300, "subrole": None, "is_active": True, "priority": None},
        },
    )
    payloads = sheet_parsing.build_registration_role_payloads(parsed, role_codes=ROLE_CODES)
    by_role = {p["role"]: p for p in payloads}
    assert by_role["damage"]["subrole"] == "hitscan"
    assert by_role["support"]["subrole"] == "main_heal"


def test_role_subrole_token_accepted_for_primary_and_additional():
    primary_spec = catalog.target_spec_map(FULL_SCHEMA, role_codes=ROLE_CODES)["source_roles.primary"]
    additional_spec = catalog.target_spec_map(FULL_SCHEMA, role_codes=ROLE_CODES)["source_roles.additional"]
    assert catalog.PARSER_ROLE_SUBROLE_TOKEN in primary_spec.accepted_parsers
    assert catalog.PARSER_ROLE_SUBROLE_TOKEN in additional_spec.accepted_parsers


def test_sr_value_accepted_for_all_rank_value_targets():
    specs = catalog.target_spec_map(FULL_SCHEMA, role_codes=ROLE_CODES)
    for role_code in ("tank", "damage", "support"):
        spec = specs[f"roles.{role_code}.rank_value"]
        assert catalog.PARSER_SR_VALUE in spec.accepted_parsers


# ---------------------------------------------------------------------------
# is_list flag: role_token and role_subrole_token list mode
# ---------------------------------------------------------------------------


_ROLE_MAP = {"roles": {"damage": "damage", "support": "support", "tank": "tank"}}


def test_role_token_is_list_multiple_values():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_token",
        values=["damage", "support"],
        value_mapping=_ROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == ["damage", "support"]


def test_role_token_is_list_splits_comma_separated():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_token",
        values=["tank,damage"],
        value_mapping=_ROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == ["tank", "damage"]


def test_role_token_is_list_skips_empty_values():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_token",
        values=["", "support", ""],
        value_mapping=_ROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == ["support"]


_ROLE_SUBROLE_MAP = {
    "role_subroles": {
        "хитскан дпс": {"role": "damage", "subrole": "hitscan"},
        "мейн хил": {"role": "support", "subrole": "main_heal"},
        "лайт хил (мерси, кирико)": {"role": "support", "subrole": "light_heal"},
        "проджектайл дд (генджи, фара, ханзо, торбьерн, джанкрет, эхо, мей, рипер, сомбра, симметра, трейсер)": {
            "role": "damage",
            "subrole": "projectile",
        },
        "хитскан дд (маккри, вдова, солдат76, эш)": {"role": "damage", "subrole": "hitscan"},
        "support": {"role": "support", "subrole": None},
        "damage": {"role": "damage", "subrole": None},
    }
}


def test_role_subrole_token_is_list_multiple_columns():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Хитскан ДПС", "Мейн хил"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "damage", "subrole": "hitscan"}, {"role": "support", "subrole": "main_heal"}]


def test_role_subrole_token_verbose_google_forms_label():
    # Google Forms option label with hero list in parentheses — each cell is one
    # complete token matched exactly against the configured value_mapping.
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Проджектайл ДД (Генджи, Фара, Ханзо, Торбьерн, Джанкрет, Эхо, Мей, Рипер, Сомбра, Симметра, Трейсер)"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "damage", "subrole": "projectile"}]


def test_role_subrole_token_verbose_hitscan_label():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Хитскан ДД (Маккри, Вдова, Солдат76, Эш)"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "damage", "subrole": "hitscan"}]


def test_role_subrole_token_verbose_light_heal_label():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Лайт хил (Мерси, Кирико)"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "support", "subrole": "light_heal"}]


def test_role_subrole_token_is_list_first_column_empty():
    # Simulates 3 mapped columns where column 1 is empty — get_selector_values already
    # filters empty cells, so parse_target_value receives only the non-empty values.
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["support"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "support", "subrole": None}]


def test_role_subrole_token_is_list_deduplicates_by_role():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["damage", "damage"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "damage", "subrole": None}]


def test_role_subrole_token_no_is_list_unchanged():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Хитскан ДПС"],
        value_mapping=_ROLE_SUBROLE_MAP,
        grid=_grid(),
    )
    assert result == {"role": "damage", "subrole": "hitscan"}


def test_role_subrole_token_multi_role_mapping_expands():
    # A single cell value that maps to a list — e.g. "Флекс, Танк или Сап"
    # expands into two role entries without splitting on commas.
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Флекс, Танк или Сап"],
        value_mapping={
            "role_subroles": {
                "флекс, танк или сап": [
                    {"role": "tank", "subrole": None},
                    {"role": "support", "subrole": None},
                ]
            }
        },
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "tank", "subrole": None}, {"role": "support", "subrole": None}]


def test_role_subrole_token_multi_role_deduplicates_across_columns():
    # Multi-role from one cell + explicit tank from another column — tank deduped.
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_subrole_token",
        values=["Флекс, Танк или Сап", "Танк"],
        value_mapping={
            "role_subroles": {
                "флекс, танк или сап": [
                    {"role": "tank", "subrole": None},
                    {"role": "support", "subrole": None},
                ],
                "танк": {"role": "tank", "subrole": None},
            }
        },
        grid=_grid(),
        is_list=True,
    )
    assert result == [{"role": "tank", "subrole": None}, {"role": "support", "subrole": None}]


def test_additional_roles_spec_has_default_is_list():
    spec = catalog.target_spec_map(FULL_SCHEMA, role_codes=ROLE_CODES)["source_roles.additional"]
    assert spec.default_is_list is True


def test_role_token_list_with_explicit_mapping():
    result = sheet_parsing.parse_target_value(
        role_codes=ROLE_CODES,
        parser="role_token_list",
        values=["damage", "support"],
        value_mapping=_ROLE_MAP,
        grid=_grid(),
    )
    assert result == ["damage", "support"]
