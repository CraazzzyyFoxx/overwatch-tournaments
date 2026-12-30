"""Pure bracket generation: seeds in, a ``BracketSkeleton`` of pairings and advancement edges out.

Persisting a skeleton and moving results along its edges take a session, so they live in services.
"""

from shared.domain.bracket.engine import generate_bracket, placeholder_bracket, placeholder_seeds
from shared.domain.bracket.swiss import SwissPairingImpossibleError, SwissStanding, SwissThresholds, swiss_round
from shared.domain.bracket.template import (
    BracketTemplate,
    TemplateMatch,
    TemplateProblem,
    TemplateSlot,
    skeleton_to_template,
    template_to_skeleton,
    validate_template,
)
from shared.domain.bracket.types import AdvancementEdge, BracketSkeleton, Pairing

__all__ = (
    "AdvancementEdge",
    "BracketSkeleton",
    "BracketTemplate",
    "Pairing",
    "SwissPairingImpossibleError",
    "SwissStanding",
    "SwissThresholds",
    "TemplateMatch",
    "TemplateProblem",
    "TemplateSlot",
    "generate_bracket",
    "placeholder_bracket",
    "placeholder_seeds",
    "skeleton_to_template",
    "swiss_round",
    "template_to_skeleton",
    "validate_template",
)
