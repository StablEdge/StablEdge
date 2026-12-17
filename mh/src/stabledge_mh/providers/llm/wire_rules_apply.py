"""Apply declared :class:`WireRules` to a generic builder's request body.

Shared by the generic Chat Completions / Messages / Responses builders. Each
helper is a no-op for ``rules is None`` or a key left at its default, so a
call without declared rules keeps today's payload byte-for-byte. Returned
strings are audit tags for the builder's ``_ignored_fields``.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.wire_rules import (
    TOOL_CHOICE_AUTO,
    TOOL_CHOICE_NAMED,
    TOOL_CHOICE_NONE,
    TOOL_CHOICE_REQUIRED,
    WireRules,
)
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_ADAPTIVE,
    RESOLUTION_DISABLED,
    RESOLUTION_ENABLED,
)
from stabledge_mh.providers.llm.thinking_switch_wire import set_path

_ON_RESOLUTIONS: frozenset[str] = frozenset({RESOLUTION_ENABLED, RESOLUTION_ADAPTIVE})

# Chat Completions string values and Messages ``tool_choice.type`` values
# -> the generic tool-choice kind.
_TOOL_CHOICE_KIND: dict[str, str] = {
    "auto": TOOL_CHOICE_AUTO,
    "none": TOOL_CHOICE_NONE,
    "required": TOOL_CHOICE_REQUIRED,
    "any": TOOL_CHOICE_REQUIRED,
    "function": TOOL_CHOICE_NAMED,
    "tool": TOOL_CHOICE_NAMED,
}

AUDIT_THINKING_EXTRA_CONFLICT = "wire_rules thinking extra skipped: path occupied"


def thinking_is_on(resolution: str) -> bool:
    return resolution in _ON_RESOLUTIONS


def apply_thinking_extras(
    body: dict[str, Any], rules: WireRules | None, resolution: str
) -> list[str]:
    """Merge ``thinking_on_extra`` / ``thinking_off_extra`` for ``resolution``."""
    if rules is None:
        return []
    if resolution in _ON_RESOLUTIONS:
        pairs = rules.thinking_on_extra
    elif resolution == RESOLUTION_DISABLED:
        pairs = rules.thinking_off_extra
    else:
        return []
    audits: list[str] = []
    for path, value in pairs:
        if not set_path(body, path, value):
            audits.append(f"{AUDIT_THINKING_EXTRA_CONFLICT} ({path})")
    return audits


def drop_request_fields(body: dict[str, Any], rules: WireRules | None) -> list[str]:
    """Remove the declared top-level fields (and ``metadata`` when it is dropped)."""
    if rules is None:
        return []
    names = list(rules.drop_request_fields)
    if rules.drops_metadata:
        names.append("metadata")
    audits: list[str] = []
    for name in names:
        if name in body:
            body.pop(name)
            audits.append(f"{name} (wire_rules: dropped)")
    return audits


def tool_choice_kind(value: Any) -> str | None:
    """Generic kind of a Chat Completions or Messages ``tool_choice`` value."""
    if isinstance(value, str):
        return _TOOL_CHOICE_KIND.get(value)
    if isinstance(value, dict):
        return _TOOL_CHOICE_KIND.get(str(value.get("type") or ""))
    return None


def restrict_tool_choice(
    value: Any, rules: WireRules | None, *, auto_value: Any
) -> tuple[Any, str | None]:
    """``auto_value`` (plus an audit tag) when the upstream does not accept ``value``'s kind."""
    if rules is None or rules.tool_choice_allowed is None or value is None:
        return value, None
    kind = tool_choice_kind(value)
    if kind is None or rules.allows_tool_choice(kind):
        return value, None
    return auto_value, f"tool_choice={kind} -> auto (wire_rules: tool_choice_allowed)"


__all__ = [
    "AUDIT_THINKING_EXTRA_CONFLICT",
    "apply_thinking_extras",
    "drop_request_fields",
    "restrict_tool_choice",
    "thinking_is_on",
    "tool_choice_kind",
]
