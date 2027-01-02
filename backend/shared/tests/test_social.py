"""Unit tests for the social provider catalog, handle grammar and normalization."""

import re
import time

import pytest

from shared.core.social import (
    GAME_PROVIDERS,
    OAUTH_PROVIDERS,
    PROVIDERS,
    SOCIAL_PROVIDERS,
    VERIFIABLE_PROVIDERS,
    InvalidHandlePattern,
    SocialProvider,
    compile_handle_pattern,
    display_social_handle,
    handle_pattern_for,
    is_oauth_provider,
    matches_handle_pattern,
    normalize_social_handle,
    oauth_handle,
    oauth_handle_candidates,
    social_provider_for_oauth,
)
from shared.domain.forms.builtins import DEFAULT_PATTERNS, builtin_spec, default_pattern, identity_key


def test_named_constants_match_the_catalog() -> None:
    """``SocialProvider.X`` and ``PROVIDERS`` must not drift apart.

    The constants are what 30+ call sites spell; the catalog is what the
    grammar, normalizer and OAuth capability hang off. A constant with no row
    resolves to "unknown provider" at runtime — silently unvalidated.
    """
    named = {
        value for name, value in vars(SocialProvider).items() if not name.startswith("_") and isinstance(value, str)
    }
    assert named == set(PROVIDERS)
    assert SOCIAL_PROVIDERS == frozenset(PROVIDERS)
    assert all(spec.id == key for key, spec in PROVIDERS.items())


def test_oauth_capability_drives_every_oauth_derived_set() -> None:
    assert OAUTH_PROVIDERS == {
        SocialProvider.BATTLENET,
        SocialProvider.DISCORD,
        SocialProvider.RIOT,
        SocialProvider.STEAM,
        SocialProvider.TWITCH,
    }
    assert is_oauth_provider(SocialProvider.DISCORD)
    assert not is_oauth_provider(SocialProvider.BOOSTY)
    assert social_provider_for_oauth(SocialProvider.TWITCH) == SocialProvider.TWITCH
    # A login mechanism that proves no player handle maps to no social identity.
    assert social_provider_for_oauth(SocialProvider.BOOSTY) is None
    assert social_provider_for_oauth("saml") is None


def test_verifiable_providers_are_the_ones_whose_ownership_can_be_proven() -> None:
    """``require_verified`` is honoured for these and ignored everywhere else."""
    assert VERIFIABLE_PROVIDERS == {
        SocialProvider.BATTLENET,
        SocialProvider.DISCORD,
        SocialProvider.RIOT,
        SocialProvider.STEAM,
        SocialProvider.TWITCH,
    }
    assert VERIFIABLE_PROVIDERS == {spec.id for spec in PROVIDERS.values() if spec.can_be_verified}


def test_display_handle_keeps_casing_but_canonicalizes_battletag_spacing() -> None:
    assert display_social_handle(SocialProvider.BATTLENET, "  Player # 1234 ") == "Player#1234"
    assert display_social_handle(SocialProvider.DISCORD, "  CoolGuy ") == "CoolGuy"
    assert display_social_handle(SocialProvider.DISCORD, None) == ""


def test_normalize_battlenet_strips_spaces_and_casefolds() -> None:
    assert normalize_social_handle(SocialProvider.BATTLENET, "  Player # 1234 ") == "player#1234"
    assert normalize_social_handle(SocialProvider.BATTLENET, "Foo Bar#42") == "foobar#42"
    assert normalize_social_handle(SocialProvider.BATTLENET, "ABC#1") == normalize_social_handle(
        SocialProvider.BATTLENET, "abc#1"
    )


def test_riot_id_keeps_inner_spaces_and_collapses_the_tag_separator() -> None:
    assert display_social_handle(SocialProvider.RIOT, "  Hide On Bush # KR1 ") == "Hide On Bush#KR1"
    assert normalize_social_handle(SocialProvider.RIOT, "  Hide On Bush # KR1 ") == "hide on bush#kr1"


@pytest.mark.parametrize(
    ("handle", "valid"),
    [
        ("Faker#KR1", True),
        ("Hide on bush#KR1", True),
        ("  Hide on bush # KR1 ", True),
        ("abcdefghijklmnop#AB123", True),
        ("ab#KR1", False),
        ("abcdefghijklmnopq#KR1", False),
        ("Name#TOOLONG", False),
        ("Name#AB", False),
        ("Name#K_1", False),
        ("Name#KR1#ABC", False),
        ("Name", False),
    ],
)
def test_riot_id_grammar(handle: str, valid: bool) -> None:
    assert matches_handle_pattern(SocialProvider.RIOT, handle) is valid


def test_normalize_other_providers_casefold() -> None:
    assert normalize_social_handle(SocialProvider.DISCORD, "  CoolGuy ") == "coolguy"
    assert normalize_social_handle(SocialProvider.TWITCH, "StreamerX") == "streamerx"
    assert normalize_social_handle(SocialProvider.BOOSTY, "") == ""
    assert normalize_social_handle(SocialProvider.VK, None) == ""
    # An unknown provider still matches case-insensitively rather than not at all.
    assert normalize_social_handle("myspace", " Tom ") == "tom"


@pytest.mark.parametrize(
    ("handle", "valid"),
    [
        ("Player#1234", True),
        # Spacing around '#' is normalized away before the grammar runs, which
        # is the whole reason the pattern may forbid whitespace.
        ("  Player # 1234 ", True),
        ("Фыва#1234", True),
        ("Player#12345", True),
        ("P#1234", False),  # name shorter than two characters
        ("ThirteenChars#1234", False),
        ("Player#123", False),  # discriminator shorter than four digits
        ("Player", False),
        ("Player#1234#5", False),
    ],
)
def test_battletag_grammar(handle: str, valid: bool) -> None:
    assert matches_handle_pattern(SocialProvider.BATTLENET, handle) is valid


@pytest.mark.parametrize(
    ("handle", "valid"),
    [
        ("coolguy", True),
        ("CoolGuy", True),  # casefolded before matching
        ("cool.guy_1", True),
        ("legacy#0001", True),  # retired discriminator form
        ("a", False),
        ("has space", False),
        ("emoji🙂", False),
    ],
)
def test_discord_grammar(handle: str, valid: bool) -> None:
    assert matches_handle_pattern(SocialProvider.DISCORD, handle) is valid


def test_blank_handle_is_not_a_format_error() -> None:
    """Emptiness is the "required" rule's business, not the grammar's.

    Conflating them made a blank OPTIONAL field fail its format check.
    """
    assert matches_handle_pattern(SocialProvider.BATTLENET, "")
    assert matches_handle_pattern(SocialProvider.BATTLENET, "   ")


def test_unknown_provider_has_nothing_to_enforce() -> None:
    assert handle_pattern_for("myspace") is None
    assert matches_handle_pattern("myspace", "anything at all")


def test_override_outranks_the_canon() -> None:
    assert handle_pattern_for(SocialProvider.TWITCH, r"only_me") == "only_me"
    # Blank/whitespace override falls through to the canon rather than
    # disabling validation.
    assert handle_pattern_for(SocialProvider.TWITCH, "   ") == PROVIDERS[SocialProvider.TWITCH].handle_pattern
    assert matches_handle_pattern(SocialProvider.TWITCH, "streamer", r"only_me") is False


def test_unusable_patterns_are_reported_not_ignored() -> None:
    with pytest.raises(InvalidHandlePattern):
        compile_handle_pattern("(unclosed")
    with pytest.raises(InvalidHandlePattern):
        compile_handle_pattern("a" * 1000)
    # Python's ``re`` or the linear engine runs these, not both: reported like any other unusable pattern.
    for pattern in (r"(?!admin).+", r"(a)\1", "a{5000}", r"\p{L}+"):
        with pytest.raises(InvalidHandlePattern):
            compile_handle_pattern(pattern)


@pytest.mark.parametrize("pattern", ["(a+)+b", "(a|a)*b", r"(\w+\s?)*!"])
def test_an_organizers_nested_quantifier_answers_at_once(pattern: str) -> None:
    """Python's ``re`` needs over a second for the first at 28 characters and doubles with each one more."""
    started = time.perf_counter()
    assert compile_handle_pattern(pattern).fullmatch("a" * 28) is None
    assert time.perf_counter() - started < 0.5


@pytest.mark.parametrize("pattern", [*(spec.handle_pattern for spec in PROVIDERS.values()), *DEFAULT_PATTERNS.values()])
def test_our_own_patterns_match_what_pythons_re_matches(pattern: str) -> None:
    compiled, reference = compile_handle_pattern(pattern), re.compile(pattern)
    digits = ("1234", "\u0661\u0662\u0663\u0664", "\uff11\uff12\uff13\uff14", "4294967295", "4294967296", "0")
    names = (
        "player",
        "Игрок",
        "a b",
        "a\u00a0b",
        "a\u2003b",
        "a\x0bb",
        "a\nb",
        "@user-1",
        "x",
        "a" * 33,
        "\U0001f600\U0001f600",
    )
    samples = ["", *digits, *names, *(f"{name}#{tail}" for name in names for tail in (*digits, "euw", "EUW"))]
    samples += [f"{value}\n" for value in samples] + [f"https://{name}" for name in names]
    assert [v for v in samples if compiled.fullmatch(v)] == [v for v in samples if reference.fullmatch(v)]


def test_oauth_handle_prefers_the_providers_own_handle_field() -> None:
    """BattleNet's ``username`` is an account name; ``battletag`` is the handle."""
    assert oauth_handle(SocialProvider.BATTLENET, "account-name", {"battletag": "Player#1234"}) == "Player#1234"
    assert oauth_handle(SocialProvider.BATTLENET, "account-name", {}) == "account-name"
    # Providers with no override field keep the generic username.
    assert oauth_handle(SocialProvider.DISCORD, "coolguy", {"global_name": "Cool Guy"}) == "coolguy"


def test_oauth_handle_candidates_union_every_field_that_names_the_account() -> None:
    """Unioned, not ranked: the question is "does this connection prove this
    handle", and any field naming it is proof."""
    assert oauth_handle_candidates(
        SocialProvider.DISCORD,
        username="CoolGuy",
        display_name="Cool Guy",
        provider_data={"username": "coolguy_raw", "global_name": "CoolGlobal"},
    ) == {"coolguy", "cool guy", "coolguy_raw", "coolglobal"}
    assert oauth_handle_candidates(
        SocialProvider.TWITCH,
        username="StreamerX",
        display_name=None,
        provider_data={"login": "streamerx"},
    ) == {"streamerx"}


def test_battlenet_candidates_normalize_tag_spacing() -> None:
    """A stored ``player#1234`` must match a connection reporting ``Player # 1234``."""
    assert "player#1234" in oauth_handle_candidates(
        SocialProvider.BATTLENET,
        username="Player#1234",
        display_name=None,
        provider_data={"battletag": "Player # 1234"},
    )


def test_candidates_survive_a_provider_response_carrying_nothing_extra() -> None:
    assert oauth_handle_candidates(SocialProvider.DISCORD, username="Solo", display_name=None, provider_data=None) == {
        "solo"
    }


def test_a_riot_sign_on_stores_and_matches_the_riot_id() -> None:
    raw = {"account": {"puuid": "p-1", "gameName": "Hide on bush", "tagLine": "KR1"}, "cpid": "kr"}
    assert social_provider_for_oauth(SocialProvider.RIOT) == SocialProvider.RIOT
    assert oauth_handle(SocialProvider.RIOT, "Hide on bush#KR1", raw) == "Hide on bush#KR1"
    assert oauth_handle_candidates(
        SocialProvider.RIOT, username="Hide on bush#KR1", display_name="Hide on bush#KR1", provider_data=raw
    ) == {normalize_social_handle(SocialProvider.RIOT, "Hide on bush # kr1")}


@pytest.mark.parametrize(
    ("handle", "valid"),
    [
        ("123456789", True),
        ("  2000123456 ", True),  # trimmed before the grammar runs
        ("1", True),
        ("12345678901234567890", True),
        ("123456789012345678901", False),
        ("12a456", False),
        ("123 456", False),
        ("１２３", False),  # full-width digits are not [0-9]
    ],
)
def test_marvel_rivals_uid_grammar(handle: str, valid: bool) -> None:
    assert matches_handle_pattern(SocialProvider.MARVEL_RIVALS, handle) is valid


def test_a_marvel_rivals_uid_is_a_self_declared_game_handle_without_oauth() -> None:
    spec = PROVIDERS[SocialProvider.MARVEL_RIVALS]
    assert (spec.label, spec.default_max_count) == ("Marvel Rivals UID", 1)
    assert spec.is_game_provider
    assert not spec.can_be_verified
    assert not is_oauth_provider(SocialProvider.MARVEL_RIVALS)
    assert GAME_PROVIDERS[-1] == SocialProvider.MARVEL_RIVALS
    assert display_social_handle(SocialProvider.MARVEL_RIVALS, " 123456789 ") == "123456789"
    key = identity_key(SocialProvider.MARVEL_RIVALS)
    assert default_pattern(key, "builtin") == "^[0-9]{1,20}$"
    assert builtin_spec(key).fixed_visibility == "public"
