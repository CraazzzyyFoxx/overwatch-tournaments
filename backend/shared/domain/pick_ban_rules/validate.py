"""Ruleset validation: everything that decides whether a ruleset may be saved.

Errors block the upsert; warnings are shown in the constructor but do not.
Every issue carries a stable snake_case ``code`` and a JSON path into the
document, so the editor can highlight the offending field.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Literal

from shared.core.enums import PickBanKind
from shared.disciplines import DisciplineSpec
from shared.disciplines import discipline as discipline_spec

from .registry import (
    CONSTRAINTS,
    LEAVES,
    MAX_TREE_DEPTH,
    ParamSpec,
    normalize_group,
)
from .schema import LEGACY_ACTOR_SLOTS, Issue, Phase, Ruleset, RulesetError, Step, parse_ruleset

__all__ = ["Issue", "rules_load", "validate_ruleset"]

MAX_COUNT = 20
#: What one map, and one ruleset, may ask of the engine in :func:`rules_load` units. The largest preset asks 22 of a
#: map, the largest rules a tournament has saved 21.
MAX_PHASE_LOAD = 60
MAX_RULESET_LOAD = 1000
MAX_DISPUTE = 5
MIN_TIMER_SECONDS = 5
#: Rounds the "no phase covers this map" warning checks.
PREVIEW_MAPS = range(1, 6)

_ID_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789_-")


def _error(path: str, code: str, message: str) -> Issue:
    return Issue(path, code, "error", message)


def _warning(path: str, code: str, message: str) -> Issue:
    return Issue(path, code, "warning", message)


def rules_load(phase: Any) -> int:
    """How much one phase of a raw ruleset document asks of the engine: its steps, constraints and condition nodes, and
    the item lists those name (50 ids to a unit). Equal for a document and its stored, defaulted form."""
    if not isinstance(phase, Mapping):
        return 1
    steps = [step for step in _listed(phase.get("steps")) if isinstance(step, Mapping)]
    return (
        1
        + len(_listed(phase.get("playable"))) // 10
        + _condition_load(phase.get("when"))
        + _condition_load(phase.get("pool_filter"))
        + sum(1 + _condition_load(step.get("eligible")) + len(_listed(step.get("constraints"))) for step in steps)
    )


def _listed(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _condition_load(tree: Any) -> int:
    load = 0
    nodes = [tree]
    while nodes:
        node = nodes.pop()
        if not isinstance(node, Mapping) or not node:
            continue
        params = node.get("params")
        items = _listed(params.get("item_ids")) if isinstance(params, Mapping) else []
        load += 1 + len(items) // 50
        nodes += [*_listed(node.get("AND")), *_listed(node.get("OR")), node.get("NOT")]
    return load


def _load_issues(document: Any) -> list[Issue]:
    phases = _listed(document.get("phases")) if isinstance(document, Mapping) else []
    loads = [rules_load(phase) for phase in phases]
    issues = [
        _error(
            f"phases[{index}]",
            "phase_too_large",
            f"a phase holds at most {MAX_PHASE_LOAD} steps, conditions and constraints together",
        )
        for index, load in enumerate(loads)
        if load > MAX_PHASE_LOAD
    ]
    if sum(loads) > MAX_RULESET_LOAD:
        issues.append(
            _error(
                "phases",
                "ruleset_too_large",
                f"a ruleset holds at most {MAX_RULESET_LOAD} steps, conditions and constraints together",
            )
        )
    return issues


def validate_ruleset(
    ruleset_json: Any,
    *,
    kind: str,
    discipline: str,
    mode: str = "pool",
    slot_count: int = 2,
    groups: Sequence[str] | None = None,
    owner: Literal["tournament", "mix"] = "tournament",
) -> list[Issue]:
    """Validate a ruleset document for ``kind``/``mode``/``discipline``.

    ``groups`` is the item-group vocabulary of the kind (class names for
    characters, gamemode slugs for maps); ``None`` means "do not check map group
    names", while a hero's groups are always checked -- against ``groups`` or,
    absent that, the classes ``discipline``'s module declares.

    ``discipline`` and ``slot_count`` decide what the actor vocabulary can say:
    ``slot:<n>`` must name a seat the card has, ``side:<code>`` a side
    the discipline declares AND a side some earlier ``side_pick`` assigned, and
    ``side_pick`` itself is legal only for a discipline that declares exactly
    as many sides as the encounter seats participants.

    ``owner`` is who will play it: member picks and assignments are a pickup mix's only (spec §11.6 R4-6), and a hero
    pick at all needs a game that fields a hero once per match (§11.2).
    """
    # First of all: everything below, and the room itself, does work for every one of them.
    if oversized := _load_issues(ruleset_json):
        return oversized
    try:
        ruleset = parse_ruleset(ruleset_json)
    except RulesetError as exc:
        return list(exc.issues)

    spec = discipline_spec(discipline)
    known_groups = _known_groups(kind, groups, spec)
    issues: list[Issue] = []
    if not ruleset.phases:
        issues.append(_error("phases", "phases_empty", "a ruleset needs at least one phase"))
    if mode == "progressive" and kind != "map":
        issues.append(
            _error(
                "mode", "progressive_map_only", "a map-by-map pool exists for map veto only: heroes are per map anyway"
            )
        )

    seen_phase_ids: set[str] = set()
    seen_step_ids: set[str] = set()
    for index, phase in enumerate(ruleset.phases):
        path = f"phases[{index}]"
        _validate_id(phase.id, f"{path}.id", issues)
        if phase.id in seen_phase_ids:
            issues.append(_error(f"{path}.id", "duplicate_phase_id", f"phase id {phase.id!r} is used twice"))
        seen_phase_ids.add(phase.id)
        _validate_phase(phase, path, issues, kind=kind, mode=mode, known_groups=known_groups)
        # Sides a phase's own earlier steps have handed out: ``side:<code>`` is
        # read per phase, because a phase IS one round of the series.
        assigned_sides: set[str] = set()
        for step_index, step in enumerate(phase.steps):
            step_path = f"{path}.steps[{step_index}]"
            _validate_id(step.id, f"{step_path}.id", issues)
            if step.id in seen_step_ids:
                issues.append(_error(f"{step_path}.id", "duplicate_step_id", f"step id {step.id!r} is used twice"))
            seen_step_ids.add(step.id)
            _validate_step(step, step_path, issues, kind=kind, phase=phase, known_groups=known_groups)
            _validate_actors(step, step_path, issues, spec=spec, slot_count=slot_count, assigned_sides=assigned_sides)
            _validate_picks(step, step_path, issues, kind=kind, spec=spec, owner=owner)
            if step.action == "side_pick":
                assigned_sides.update(spec.sides)

    if ruleset.timer_seconds is not None and ruleset.timer_seconds < MIN_TIMER_SECONDS:
        issues.append(
            _error("timer_seconds", "timer_range", f"a timer must be at least {MIN_TIMER_SECONDS} seconds or null")
        )

    # Warnings interpret the rules by running them (phase selection), which is
    # only meaningful once the rules themselves are sound.
    if not any(issue.severity == "error" for issue in issues):
        issues.extend(_coverage_warnings(ruleset, kind=kind))
        if kind == "map" and mode == "pool":
            issues.extend(_later_map_phases(ruleset, kind=kind))
    return issues


def _known_groups(kind: str, groups: Sequence[str] | None, spec: DisciplineSpec) -> set[str] | None:
    if groups is None:
        if kind != "hero":
            return None
        groups = spec.character_classes
    return {normalized for group in groups if (normalized := normalize_group(group))}


def _validate_id(value: str, path: str, issues: list[Issue]) -> None:
    if not value or len(value) > 32 or not set(value) <= _ID_CHARS:
        issues.append(_error(path, "invalid_id", "ids are 1..32 chars of [a-z0-9_-]"))


# ── phases ──────────────────────────────────────────────────────────────────


def _validate_phase(
    phase: Phase,
    path: str,
    issues: list[Issue],
    *,
    kind: str,
    mode: str,
    known_groups: set[str] | None,
) -> None:
    if phase.name is not None and len(phase.name) > 64:
        issues.append(_error(f"{path}.name", "name_too_long", "a phase name is at most 64 characters"))

    _validate_condition(phase.when, f"{path}.when", issues, context="round", kind=kind, known_groups=known_groups)
    _validate_condition(
        phase.pool_filter, f"{path}.pool_filter", issues, context="pool", kind=kind, known_groups=known_groups
    )

    if phase.playable is not None:
        if kind != PickBanKind.HERO:
            issues.append(_error(f"{path}.playable", "playable_hero_only", "only a hero phase names playable heroes"))
        elif not phase.playable or len(set(phase.playable)) != len(phase.playable):
            issues.append(
                _error(f"{path}.playable", "playable_invalid", "playable heroes are a non-empty list without repeats")
            )

    if phase.generator is not None:
        if kind != "map":
            issues.append(_error(f"{path}.generator", "generator_map_only", "generators exist for map veto only"))
        elif phase.generator == "bracket" and mode != "pool":
            issues.append(
                _error(f"{path}.generator", "generator_requires_pool_mode", "the bracket generator needs pool mode")
            )
        elif phase.generator == "slot_veto" and mode not in ("slots", "progressive"):
            # Progressive: one round bans its candidates down to the survivor, the map-1 veto of a map-by-map series.
            issues.append(
                _error(
                    f"{path}.generator",
                    "generator_requires_slots_mode",
                    "the slot generator needs slots or progressive mode",
                )
            )
        if phase.steps:
            issues.append(_error(f"{path}.steps", "generator_with_steps", "a generated phase cannot declare steps"))
        return

    if not phase.steps:
        if phase.playable is None:
            issues.append(_error(f"{path}.steps", "phase_without_steps", "a phase needs at least one step"))
    elif kind == "map" and not any(step.action in ("pick", "decider") for step in phase.steps):
        issues.append(
            _error(f"{path}.steps", "map_phase_without_pick", "a map phase must settle a map with a pick or a decider")
        )
    elif kind == "map" and mode == "progressive":
        settled = sum(
            step.count * (2 if step.actors == "both" else 1)
            for step in phase.steps
            if step.action in ("pick", "decider")
        )
        if settled != 1:
            issues.append(
                _error(
                    f"{path}.steps",
                    "progressive_phase_one_map",
                    "in a map-by-map pool every phase settles exactly one map: one pick or one decider",
                )
            )

    deciders = [index for index, step in enumerate(phase.steps) if step.action == "decider"]
    if len(deciders) > 1:
        issues.append(
            _error(f"{path}.steps[{deciders[1]}]", "decider_duplicate", "a phase may hold at most one decider")
        )
    if deciders and deciders[0] != len(phase.steps) - 1:
        issues.append(
            _error(f"{path}.steps[{deciders[0]}]", "decider_not_last", "a decider must be the phase's last step")
        )


# ── steps ───────────────────────────────────────────────────────────────────


def _validate_step(
    step: Step,
    path: str,
    issues: list[Issue],
    *,
    kind: str,
    phase: Phase,
    known_groups: set[str] | None,
) -> None:
    if step.action == "decider":
        if kind != "map":
            issues.append(_error(f"{path}.action", "decider_map_only", "a decider exists for map veto only"))
        if step.actors != "system":
            issues.append(_error(f"{path}.actors", "decider_actors", "a decider is resolved by the system"))
        if step.count != 1:
            issues.append(_error(f"{path}.count", "decider_count", "a decider settles exactly one item"))

    if step.action == "side_pick":
        if step.count != 1:
            issues.append(_error(f"{path}.count", "side_pick_count", "a side pick settles exactly one side"))
        if step.actors == "system":
            # A coin flip is the TIMEOUT rule, not the step: someone has to be
            # the one standing in for.
            issues.append(_error(f"{path}.actors", "side_pick_actors", "a side pick is made by a participation"))
        if step.blind:
            issues.append(_error(f"{path}.blind", "side_pick_blind", "a side pick has nothing to hide"))
        if step.target is not None:
            issues.append(_error(f"{path}.target", "side_pick_target", "a side pick names no opponent player"))

    if not 1 <= step.count <= MAX_COUNT:
        issues.append(_error(f"{path}.count", "count_range", f"count must be between 1 and {MAX_COUNT}"))
    if step.min is not None and not 0 <= step.min <= step.count:
        issues.append(_error(f"{path}.min", "min_range", "min must be between 0 and count"))

    if step.blind and step.actors == "system":
        issues.append(_error(f"{path}.blind", "blind_system", "a system step has nothing to hide"))

    if step.target is not None:
        if kind != "hero":
            issues.append(_error(f"{path}.target", "target_hero_only", "targets name a roster player: hero bans only"))
        if step.actors == "system":
            issues.append(_error(f"{path}.target", "target_system", "a system step cannot name opponent players"))
        if step.action not in ("ban", "pick", "protect"):
            issues.append(_error(f"{path}.target", "target_action", "only ban, pick and protect can name a target"))

    if step.lifetime is not None:
        if step.action != "ban":
            issues.append(_error(f"{path}.lifetime", "lifetime_ban_only", "only a ban has a lifetime"))
        elif step.lifetime < 1:
            issues.append(_error(f"{path}.lifetime", "lifetime_range", "a lifetime is at least 1 map, or null"))

    if step.timer_seconds is not None and step.timer_seconds < MIN_TIMER_SECONDS:
        issues.append(
            _error(
                f"{path}.timer_seconds", "timer_range", f"a timer must be at least {MIN_TIMER_SECONDS} seconds or null"
            )
        )
    if not 0 <= step.dispute.max <= MAX_DISPUTE:
        issues.append(_error(f"{path}.dispute.max", "dispute_range", f"dispute max is between 0 and {MAX_DISPUTE}"))

    _validate_condition(
        step.eligible,
        f"{path}.eligible",
        issues,
        context="item",
        kind=kind,
        known_groups=known_groups,
        has_target=step.target is not None,
    )

    for index, constraint in enumerate(step.constraints):
        constraint_path = f"{path}.constraints[{index}]"
        spec = CONSTRAINTS.get(constraint.type)
        if spec is None:
            issues.append(
                _error(f"{constraint_path}.type", "unknown_constraint", f"unknown constraint {constraint.type!r}")
            )
            continue
        if spec.requires_target and step.target is None:
            issues.append(
                _error(
                    constraint_path,
                    "constraint_requires_target",
                    f"{constraint.type} only applies to a step with a target",
                )
            )
        _validate_params(spec.params, constraint.params, constraint_path, issues, known_groups=known_groups)


def _validate_actors(
    step: Step,
    path: str,
    issues: list[Issue],
    *,
    spec: DisciplineSpec,
    slot_count: int,
    assigned_sides: set[str],
) -> None:
    """What the step's actor token may say about THIS discipline and card."""
    actors = step.actors
    if step.action == "side_pick" and len(spec.sides) != slot_count:
        issues.append(
            _error(
                f"{path}.action",
                "side_pick_unsupported",
                f"{spec.name} declares {len(spec.sides)} side(s) for {slot_count} participants, "
                "so there is no side to pick",
            )
        )
    slot = LEGACY_ACTOR_SLOTS.get(actors)
    if slot is None and actors.startswith("slot:"):
        slot = int(actors.removeprefix("slot:"))
    if slot is not None and not 1 <= slot <= slot_count:
        issues.append(_error(f"{path}.actors", "actors_slot_unseated", f"this encounter seats slots 1..{slot_count}"))
    if actors.startswith("side:"):
        code = actors.removeprefix("side:")
        if code not in spec.sides:
            issues.append(_error(f"{path}.actors", "actors_unknown_side", f"{spec.name} declares no side {code!r}"))
        elif code not in assigned_sides:
            issues.append(
                _error(
                    f"{path}.actors",
                    "actors_side_unassigned",
                    f"side {code!r} is read before any side_pick step assigned it",
                )
            )


def _validate_picks(step: Step, path: str, issues: list[Issue], *, kind: str, spec: DisciplineSpec, owner: str) -> None:
    """Hero picks (spec §11.2, §11.6 R4-1, R4-5, R4-6): who answers, whether the game allows them, whose room."""
    if step.member is not None:
        if step.action != "pick" or kind != "hero":
            issues.append(_error(f"{path}.member", "member_pick_only", "only a hero pick is made by a member"))
        if step.count != 1:
            issues.append(_error(f"{path}.count", "member_count", "a member picks exactly one hero"))
        if step.actors == "system":
            issues.append(_error(f"{path}.member", "member_system", "the engine has no members"))
    elif step.captains_only:
        issues.append(_error(f"{path}.captains_only", "captains_only_member", "only a member pick is a captain's"))
    if step.action == "assign":
        if kind != "hero":
            issues.append(_error(f"{path}.action", "assign_hero_only", "only heroes are assigned to members"))
        if step.actors != "both":
            issues.append(_error(f"{path}.actors", "assign_actors", "each captain assigns their own team's heroes"))
        if step.blind or step.target is not None:
            issues.append(_error(f"{path}.action", "assign_open", "an assignment is open and names no opponent"))
    if kind != "hero" or step.action not in ("pick", "assign"):
        return
    if step.action == "pick" and step.blind:
        issues.append(_error(f"{path}.blind", "pick_blind", "a blind hero pick has no collision rule yet"))
    if spec.character_uniqueness != "match":
        issues.append(
            _error(
                f"{path}.action",
                "pick_uniqueness_unsupported",
                f"{spec.name} may field a hero twice in a match; hero picks need a game that does not",
            )
        )
    if owner != "mix" and (step.member is not None or step.action == "assign"):
        issues.append(_error(path, "mix_only", "member picks and assignments run in pickup mixes only"))


# ── condition trees ─────────────────────────────────────────────────────────


def _validate_condition(
    node: Any,
    path: str,
    issues: list[Issue],
    *,
    context: str,
    kind: str,
    known_groups: set[str] | None,
    has_target: bool = False,
    depth: int = 1,
) -> None:
    if depth > MAX_TREE_DEPTH:
        issues.append(_error(path, "condition_too_deep", f"a condition tree is at most {MAX_TREE_DEPTH} levels deep"))
        return
    if not isinstance(node, dict):
        issues.append(_error(path, "condition_invalid", "a condition is an object"))
        return
    if not node:
        return

    keys = set(node)
    if keys & {"AND", "OR", "NOT"}:
        if len(keys) != 1:
            issues.append(_error(path, "condition_invalid", "a group node holds exactly one of AND, OR, NOT"))
            return
        operator = next(iter(keys))
        children = node[operator]
        if operator == "NOT":
            _validate_condition(
                children,
                f"{path}.NOT",
                issues,
                context=context,
                kind=kind,
                known_groups=known_groups,
                has_target=has_target,
                depth=depth + 1,
            )
            return
        if not isinstance(children, list) or not children:
            issues.append(_error(f"{path}.{operator}", "condition_invalid", f"{operator} needs a non-empty list"))
            return
        for index, child in enumerate(children):
            _validate_condition(
                child,
                f"{path}.{operator}[{index}]",
                issues,
                context=context,
                kind=kind,
                known_groups=known_groups,
                has_target=has_target,
                depth=depth + 1,
            )
        return

    if keys - {"type", "params"}:
        issues.append(_error(path, "condition_invalid", "a leaf node holds only type and params"))
        return
    leaf_type = node.get("type")
    spec = LEAVES.get(str(leaf_type))
    if spec is None:
        issues.append(_error(f"{path}.type", "unknown_leaf", f"unknown condition {leaf_type!r}"))
        return
    if context not in spec.contexts:
        issues.append(_error(path, "leaf_context", f"{spec.type} cannot be used in a {context} condition"))
        return
    if kind not in spec.kinds:
        issues.append(_error(path, "leaf_kind", f"{spec.type} does not apply to {kind} pick-ban"))
    if spec.requires_target and (context == "pool" or not has_target):
        issues.append(_error(path, "leaf_requires_target", f"{spec.type} needs a step that names a target"))
    params = node.get("params") or {}
    if not isinstance(params, dict):
        issues.append(_error(f"{path}.params", "condition_invalid", "params is an object"))
        return
    if context == "pool" and spec.relative and str(params.get("by")) != "any":
        issues.append(
            _error(f"{path}.params.by", "leaf_relative_in_pool", f"a pool filter can only read {spec.type} by 'any'")
        )
    _validate_params(spec.params, params, path, issues, known_groups=known_groups)


def _validate_params(
    specs: tuple[ParamSpec, ...],
    params: Mapping[str, Any],
    path: str,
    issues: list[Issue],
    *,
    known_groups: set[str] | None,
) -> None:
    declared = {spec.name for spec in specs}
    for name in params:
        if name not in declared:
            issues.append(_error(f"{path}.params.{name}", "unknown_param", f"unknown parameter {name!r}"))

    for spec in specs:
        param_path = f"{path}.params.{spec.name}"
        if spec.name not in params:
            if spec.required:
                issues.append(_error(param_path, "missing_param", f"parameter {spec.name!r} is required"))
            continue
        value = params[spec.name]
        if value is None:
            if not spec.nullable:
                issues.append(_error(param_path, "invalid_param", f"parameter {spec.name!r} cannot be null"))
            continue
        _validate_param_value(spec, value, param_path, issues, known_groups=known_groups)


def _validate_param_value(
    spec: ParamSpec,
    value: Any,
    path: str,
    issues: list[Issue],
    *,
    known_groups: set[str] | None,
) -> None:
    match spec.kind:
        case "enum":
            if spec.values is not None and str(value) not in spec.values:
                issues.append(_error(path, "invalid_param", f"expected one of {', '.join(spec.values)}"))
        case "int":
            if isinstance(value, bool) or not isinstance(value, int):
                issues.append(_error(path, "invalid_param", "expected an integer"))
                return
            if spec.min is not None and value < spec.min:
                issues.append(_error(path, "param_range", f"must be at least {spec.min}"))
            if spec.max is not None and value > spec.max:
                issues.append(_error(path, "param_range", f"must be at most {spec.max}"))
        case "bool":
            if not isinstance(value, bool):
                issues.append(_error(path, "invalid_param", "expected a boolean"))
        case "item_list":
            if not isinstance(value, list) or not value:
                issues.append(_error(path, "invalid_param", "expected a non-empty list of item ids"))
                return
            if any(isinstance(item, bool) or not isinstance(item, int) for item in value):
                issues.append(_error(path, "invalid_param", "item ids are integers"))
        case "group_list":
            if not isinstance(value, list) or not value:
                issues.append(_error(path, "invalid_param", "expected a non-empty list of groups"))
                return
            for group in value:
                _validate_group(group, path, issues, known_groups=known_groups)
        case "group":
            _validate_group(value, path, issues, known_groups=known_groups)


def _validate_group(value: Any, path: str, issues: list[Issue], *, known_groups: set[str] | None) -> None:
    if not isinstance(value, str) or not value.strip():
        issues.append(_error(path, "invalid_param", "expected a group name"))
        return
    if known_groups is not None and normalize_group(value) not in known_groups:
        issues.append(_error(path, "unknown_group", f"unknown group {value!r}"))


# ── warnings ────────────────────────────────────────────────────────────────


def _coverage_warnings(ruleset: Ruleset, *, kind: str) -> list[Issue]:
    """Rounds no phase covers, and previous-round actors on a round-1 phase."""
    from .compile import select_phase
    from .registry import RoundCtx

    issues: list[Issue] = []
    uncovered: list[int] = []
    for map_index in PREVIEW_MAPS:
        # Checked against both a long series and one ending here, so a phase
        # gated on `is_last_map` does not read as a hole.
        covered = any(
            select_phase(ruleset, RoundCtx(round=map_index, best_of=best_of, kind=kind)) is not None
            for best_of in (max(PREVIEW_MAPS), map_index)
        )
        if not covered:
            uncovered.append(map_index)
    if uncovered:
        rounds = ", ".join(str(index) for index in uncovered)
        issues.append(_warning("phases", "map_not_covered", f"no phase matches map {rounds}"))

    for index, phase in enumerate(ruleset.phases):
        if not _matches_round_one_only(phase, kind=kind):
            continue
        for step_index, step in enumerate(phase.steps):
            if step.actors in ("winner_prev", "loser_prev"):
                issues.append(
                    _warning(
                        f"phases[{index}].steps[{step_index}].actors",
                        "previous_round_on_first_map",
                        f"{step.actors} falls back to first/second on the opening map",
                    )
                )
    return issues


def _later_map_phases(ruleset: Ruleset, *, kind: str) -> list[Issue]:
    """Phases a flat map pool never runs.

    A flat pool resolves the phase map 1 selects, once, for the whole series
    (``resolve_round`` with ``round=None``), and the room closes after it. A
    phase only a later map selects is rules for a map-by-map series saved in
    the wrong mode: every match would stop after its first pick.
    """
    from .compile import select_phase
    from .registry import RoundCtx

    best_ofs = range(1, max(PREVIEW_MAPS) + 1)
    opening = {
        phase.id
        for best_of in best_ofs
        if (phase := select_phase(ruleset, RoundCtx(round=1, best_of=best_of, kind=kind))) is not None
    }
    later = {
        phase.id
        for best_of in best_ofs
        for round in range(2, best_of + 1)
        if (phase := select_phase(ruleset, RoundCtx(round=round, best_of=best_of, kind=kind))) is not None
    }
    return [
        _error(
            f"phases[{index}]",
            "phase_needs_map_by_map",
            f"phase {phase.id!r} only plays from map 2 on, but a shared pool settles the whole series "
            "in one run of the map-1 phase: use map-by-map mode",
        )
        for index, phase in enumerate(ruleset.phases)
        if phase.id in later - opening
    ]


def _matches_round_one_only(phase: Phase, *, kind: str) -> bool:
    from .compile import phase_matches
    from .registry import RoundCtx

    if not phase_matches(phase, RoundCtx(round=1, best_of=5, kind=kind)):
        return False
    return not any(phase_matches(phase, RoundCtx(round=round, best_of=5, kind=kind)) for round in range(2, 6))
