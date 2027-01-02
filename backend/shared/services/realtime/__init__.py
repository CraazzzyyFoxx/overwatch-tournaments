"""The realtime rail: one publication primitive, one invalidation vocabulary."""

from shared.services.realtime.emit import (
    INVALIDATION_EVENT_TYPE,
    DomainEvent,
    configure_realtime,
    emit,
    emit_visibility_changed,
    enqueue_invalidation_outbox,
)
from shared.services.realtime.resources import (
    MANIFEST_PATH,
    Resource,
    load_manifest,
    resource_generation,
    scope_kind_of,
)
from shared.services.realtime.scope import Scope, ScopeKind

__all__ = (
    "INVALIDATION_EVENT_TYPE",
    "MANIFEST_PATH",
    "DomainEvent",
    "Resource",
    "Scope",
    "ScopeKind",
    "configure_realtime",
    "emit",
    "emit_visibility_changed",
    "enqueue_invalidation_outbox",
    "load_manifest",
    "resource_generation",
    "scope_kind_of",
)
