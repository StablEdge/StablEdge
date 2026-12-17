"""Request / response wire rules of a generic (compatible) provider type (T5).

Data, not code: how one compatible upstream differs from the protocol
baseline the generic builders follow (output-limit field name, thinking
history echo, extra switch fields, ...). Declared on a preset connection or
a Lite provider / model entry (``wire_rules``) and carried to the builders
through ``RelayContext.wire_rules``. Every key is optional and its default is
today's behaviour, so ``None`` (or an empty object) changes nothing. No
vendor or model name appears here.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, fields, replace
from typing import Any, Final

from stabledge_mh.domain.models.thinking_switch import Scalar

Issue = Callable[[str, str, str], None]

MAX_TOKENS_FIELD_MAX_TOKENS: Final[str] = "max_tokens"
MAX_TOKENS_FIELD_MAX_COMPLETION_TOKENS: Final[str] = "max_completion_tokens"
MAX_TOKENS_FIELDS: Final[frozenset[str]] = frozenset(
    {MAX_TOKENS_FIELD_MAX_TOKENS, MAX_TOKENS_FIELD_MAX_COMPLETION_TOKENS}
)

REASONING_HISTORY_DROP: Final[str] = "drop"
REASONING_HISTORY_ECHO: Final[str] = "echo"
REASONING_HISTORY_VALUES: Final[frozenset[str]] = frozenset(
    {REASONING_HISTORY_DROP, REASONING_HISTORY_ECHO}
)

METADATA_PASSTHROUGH: Final[str] = "passthrough"
METADATA_DROP: Final[str] = "drop"
METADATA_VALUES: Final[frozenset[str]] = frozenset({METADATA_PASSTHROUGH, METADATA_DROP})

USAGE_CACHE_STANDARD: Final[str] = "standard"
USAGE_CACHE_EXTENDED: Final[str] = "extended"
USAGE_CACHE_VALUES: Final[frozenset[str]] = frozenset({USAGE_CACHE_STANDARD, USAGE_CACHE_EXTENDED})

TOOL_CHOICE_AUTO: Final[str] = "auto"
TOOL_CHOICE_NONE: Final[str] = "none"
TOOL_CHOICE_REQUIRED: Final[str] = "required"
TOOL_CHOICE_NAMED: Final[str] = "named"
TOOL_CHOICE_KINDS: Final[frozenset[str]] = frozenset(
    {TOOL_CHOICE_AUTO, TOOL_CHOICE_NONE, TOOL_CHOICE_REQUIRED, TOOL_CHOICE_NAMED}
)

THINKING_TYPE_ADAPTIVE: Final[str] = "adaptive"
THINKING_TYPE_ENABLED: Final[str] = "enabled"
THINKING_TYPE_DISABLED: Final[str] = "disabled"
THINKING_TYPES: Final[frozenset[str]] = frozenset(
    {THINKING_TYPE_ADAPTIVE, THINKING_TYPE_ENABLED, THINKING_TYPE_DISABLED}
)

# Chat Completions finish reasons a ``finish_reason_map`` may target (the
# generic converter maps these onto Messages stop reasons).
FINISH_REASON_TARGETS: Final[frozenset[str]] = frozenset(
    {"stop", "length", "tool_calls", "content_filter"}
)

# Dotted request-body path: identifiers joined by dots, at most 4 levels.
_PATH_RE: Final[re.Pattern[str]] = re.compile(
    r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,3}$"
)
_NAME_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_MAX_ITEMS: Final[int] = 32
_MAX_TEXT: Final[int] = 64

# Top-level body fields a builder must always keep.
PROTECTED_FIELDS: Final[frozenset[str]] = frozenset({"model", "messages", "input", "stream"})


def is_body_path(value: object) -> bool:
    """A dotted request-body path (``a.b``), identifiers only."""
    return isinstance(value, str) and bool(_PATH_RE.match(value))


@dataclass(frozen=True, slots=True)
class WireRules:
    """How one compatible upstream deviates from the protocol baseline.

    :ivar max_tokens_field: output-limit field of Chat Completions bodies;
        ``None`` = ``max_completion_tokens`` (baseline).
    :ivar reasoning_history: ``echo`` sends earlier assistant thinking back as
        ``reasoning_content``; ``None`` / ``drop`` = baseline (dropped).
    :ivar reasoning_placeholder_on_tool_calls: with thinking on and history
        echoed, an assistant tool-call turn without thinking gets a one-space
        ``reasoning_content`` (some servers reject the turn otherwise).
    :ivar thinking_on_extra: ``(path, value)`` pairs merged into the body when
        the declared switch turns thinking on.
    :ivar thinking_off_extra: the same when it turns thinking off.
    :ivar sampling_policy_applies: Chat Completions bodies also follow the
        model's ``sampling_policy`` (baseline: only Messages builders do).
    :ivar reasoning_effort_passthrough: ``False`` drops a caller
        ``reasoning_effort`` the model has no menu for.
    :ivar metadata_forwarding: ``drop`` keeps ``metadata`` off the wire.
    :ivar drop_request_fields: top-level body fields removed before sending.
    :ivar tool_choice_allowed: tool-choice kinds the upstream accepts; any
        other kind falls back to ``auto`` (audited). ``None`` = all.
    :ivar usage_cache_fields: ``extended`` reads cache hits of non-stream
        answers the way stream answers are read (all known shapes).
    :ivar thinking_types: ``thinking.type`` values a Messages upstream
        accepts; ``None`` = baseline mapping.
    :ivar effort_without_explicit_thinking: send the menu effort also when
        thinking is on by default or forced (no explicit ``thinking``).
    :ivar finish_reason_map: upstream finish reason -> standard Chat
        Completions reason (Chat Completions upstreams only).
    :ivar strict_tool_schemas: Messages bodies get tools in the protocol's
        strict shape: root ``oneOf`` / ``anyOf`` / ``allOf`` of an
        ``input_schema`` flattened, root ``type: object``, ``$defs`` dropped,
        ``tool_choice`` normalized. Baseline: tools are sent as given.
    :ivar auto_cache_breakpoints: Messages bodies without any
        ``cache_control`` get two prompt-cache breakpoints (end of the
        system prompt or the tools, end of the last message), for upstreams
        that cache only marked prefixes. Baseline: markers are the caller's.
    """

    max_tokens_field: str | None = None
    reasoning_history: str | None = None
    reasoning_placeholder_on_tool_calls: bool = False
    thinking_on_extra: tuple[tuple[str, Scalar], ...] = ()
    thinking_off_extra: tuple[tuple[str, Scalar], ...] = ()
    sampling_policy_applies: bool = False
    reasoning_effort_passthrough: bool = True
    metadata_forwarding: str | None = None
    drop_request_fields: tuple[str, ...] = ()
    tool_choice_allowed: tuple[str, ...] | None = None
    usage_cache_fields: str | None = None
    thinking_types: tuple[str, ...] | None = None
    effort_without_explicit_thinking: bool = False
    finish_reason_map: tuple[tuple[str, str], ...] = ()
    strict_tool_schemas: bool = False
    auto_cache_breakpoints: bool = False

    @property
    def echoes_reasoning(self) -> bool:
        return self.reasoning_history == REASONING_HISTORY_ECHO

    @property
    def drops_metadata(self) -> bool:
        return self.metadata_forwarding == METADATA_DROP

    @property
    def extended_cache_usage(self) -> bool:
        return self.usage_cache_fields == USAGE_CACHE_EXTENDED

    def allows_tool_choice(self, kind: str) -> bool:
        return self.tool_choice_allowed is None or kind in self.tool_choice_allowed

    def finish_reason(self, raw: str | None) -> str | None:
        """Mapped unified reason of ``raw``; ``None`` when not mapped."""
        if raw is None:
            return None
        for source, target in self.finish_reason_map:
            if source == raw:
                return target
        return None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for item in fields(self):
            value = getattr(self, item.name)
            if value == item.default:
                continue
            if item.name in ("thinking_on_extra", "thinking_off_extra", "finish_reason_map"):
                out[item.name] = dict(value)
            elif isinstance(value, tuple):
                out[item.name] = list(value)
            else:
                out[item.name] = value
        return out


WIRE_RULE_KEYS: Final[frozenset[str]] = frozenset(item.name for item in fields(WireRules))


def merge_wire_rules(
    base: WireRules | None,
    override: WireRules | None,
    explicit: Collection[str] = (),
) -> WireRules | None:
    """``override``'s non-default keys win over ``base`` (model over connection).

    Keys named in ``explicit`` (written in the override's own object) win even
    at their default value, so an entry can turn a connection's key back off.
    """
    if override is None:
        return base
    if base is None:
        return override
    changes = {
        item.name: getattr(override, item.name)
        for item in fields(WireRules)
        if getattr(override, item.name) != item.default or item.name in explicit
    }
    return replace(base, **changes)


def _enum(value: Any, allowed: frozenset[str], path: str, issue: Issue) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or value not in allowed:
        issue(path, f"must be one of {sorted(allowed)}", "enum")
        return None
    return value


def _flag(value: Any, path: str, issue: Issue, default: bool) -> bool:
    if value is None:
        return default
    if not isinstance(value, bool):
        issue(path, "must be true or false", "type")
        return default
    return value


def _names(
    value: Any, path: str, issue: Issue, allowed: frozenset[str] | None = None
) -> tuple[str, ...] | None:
    if value is None:
        return None
    if not isinstance(value, list) or len(value) > _MAX_ITEMS:
        issue(path, f"must be a list of at most {_MAX_ITEMS} names", "type")
        return None
    out: list[str] = []
    for index, item in enumerate(value):
        ok = isinstance(item, str) and (
            item in allowed if allowed is not None else bool(_NAME_RE.match(item))
        )
        if not ok:
            hint = f"one of {sorted(allowed)}" if allowed is not None else "a field name"
            issue(f"{path}/{index}", f"must be {hint}", "enum")
            continue
        if item not in out:
            out.append(item)
    return tuple(out)


def _scalar_map(value: Any, path: str, issue: Issue) -> tuple[tuple[str, Scalar], ...]:
    if value is None:
        return ()
    if not isinstance(value, Mapping) or len(value) > _MAX_ITEMS:
        issue(path, f"must be an object of at most {_MAX_ITEMS} body paths", "type")
        return ()
    out: list[tuple[str, Scalar]] = []
    for key, item in value.items():
        if not is_body_path(key) or str(key).split(".")[0] in PROTECTED_FIELDS:
            issue(f"{path}/{key}", "must be a dotted body path", "pattern")
            continue
        too_long = isinstance(item, str) and len(item) > _MAX_TEXT
        if not isinstance(item, (str, int, bool)) or too_long:
            issue(f"{path}/{key}", "must be a string, integer or boolean", "type")
            continue
        out.append((str(key), item))
    return tuple(out)


def _reason_map(value: Any, path: str, issue: Issue) -> tuple[tuple[str, str], ...]:
    if value is None:
        return ()
    if not isinstance(value, Mapping) or len(value) > _MAX_ITEMS:
        issue(path, f"must be an object of at most {_MAX_ITEMS} reasons", "type")
        return ()
    out: list[tuple[str, str]] = []
    for key, item in value.items():
        if not isinstance(key, str) or not key or len(key) > _MAX_TEXT:
            issue(f"{path}/{key}", "must be a non-empty reason", "type")
            continue
        if item not in FINISH_REASON_TARGETS:
            issue(f"{path}/{key}", f"must be one of {sorted(FINISH_REASON_TARGETS)}", "enum")
            continue
        out.append((key, str(item)))
    return tuple(out)


def parse_wire_rules(value: Any, path: str, issue: Issue) -> WireRules | None:
    """Parse a ``wire_rules`` object; a bad key is reported and left at its default.

    ``None`` (absent / null) gives ``None``; unknown keys are reported.
    """
    if value is None:
        return None
    if not isinstance(value, Mapping):
        issue(path, "must be an object", "type")
        return None
    for key in value:
        if key not in WIRE_RULE_KEYS:
            issue(f"{path}/{key}", f"unknown key; known: {sorted(WIRE_RULE_KEYS)}", "unknown")
    drop = _names(value.get("drop_request_fields"), f"{path}/drop_request_fields", issue) or ()
    kept_drop = tuple(name for name in drop if name not in PROTECTED_FIELDS)
    if len(kept_drop) != len(drop):
        issue(f"{path}/drop_request_fields", f"cannot drop {sorted(PROTECTED_FIELDS)}", "conflict")
    return WireRules(
        max_tokens_field=_enum(
            value.get("max_tokens_field"), MAX_TOKENS_FIELDS, f"{path}/max_tokens_field", issue
        ),
        reasoning_history=_enum(
            value.get("reasoning_history"),
            REASONING_HISTORY_VALUES,
            f"{path}/reasoning_history",
            issue,
        ),
        reasoning_placeholder_on_tool_calls=_flag(
            value.get("reasoning_placeholder_on_tool_calls"),
            f"{path}/reasoning_placeholder_on_tool_calls",
            issue,
            False,
        ),
        thinking_on_extra=_scalar_map(
            value.get("thinking_on_extra"), f"{path}/thinking_on_extra", issue
        ),
        thinking_off_extra=_scalar_map(
            value.get("thinking_off_extra"), f"{path}/thinking_off_extra", issue
        ),
        sampling_policy_applies=_flag(
            value.get("sampling_policy_applies"), f"{path}/sampling_policy_applies", issue, False
        ),
        reasoning_effort_passthrough=_flag(
            value.get("reasoning_effort_passthrough"),
            f"{path}/reasoning_effort_passthrough",
            issue,
            True,
        ),
        metadata_forwarding=_enum(
            value.get("metadata_forwarding"),
            METADATA_VALUES,
            f"{path}/metadata_forwarding",
            issue,
        ),
        drop_request_fields=kept_drop,
        tool_choice_allowed=_names(
            value.get("tool_choice_allowed"),
            f"{path}/tool_choice_allowed",
            issue,
            TOOL_CHOICE_KINDS,
        ),
        usage_cache_fields=_enum(
            value.get("usage_cache_fields"),
            USAGE_CACHE_VALUES,
            f"{path}/usage_cache_fields",
            issue,
        ),
        thinking_types=_names(
            value.get("thinking_types"), f"{path}/thinking_types", issue, THINKING_TYPES
        ),
        effort_without_explicit_thinking=_flag(
            value.get("effort_without_explicit_thinking"),
            f"{path}/effort_without_explicit_thinking",
            issue,
            False,
        ),
        finish_reason_map=_reason_map(
            value.get("finish_reason_map"), f"{path}/finish_reason_map", issue
        ),
        strict_tool_schemas=_flag(
            value.get("strict_tool_schemas"), f"{path}/strict_tool_schemas", issue, False
        ),
        auto_cache_breakpoints=_flag(
            value.get("auto_cache_breakpoints"),
            f"{path}/auto_cache_breakpoints",
            issue,
            False,
        ),
    )


__all__ = [
    "FINISH_REASON_TARGETS",
    "MAX_TOKENS_FIELDS",
    "MAX_TOKENS_FIELD_MAX_COMPLETION_TOKENS",
    "MAX_TOKENS_FIELD_MAX_TOKENS",
    "METADATA_DROP",
    "METADATA_PASSTHROUGH",
    "PROTECTED_FIELDS",
    "REASONING_HISTORY_DROP",
    "REASONING_HISTORY_ECHO",
    "THINKING_TYPES",
    "THINKING_TYPE_ADAPTIVE",
    "THINKING_TYPE_DISABLED",
    "THINKING_TYPE_ENABLED",
    "TOOL_CHOICE_AUTO",
    "TOOL_CHOICE_KINDS",
    "TOOL_CHOICE_NAMED",
    "TOOL_CHOICE_NONE",
    "TOOL_CHOICE_REQUIRED",
    "USAGE_CACHE_EXTENDED",
    "USAGE_CACHE_STANDARD",
    "WIRE_RULE_KEYS",
    "WireRules",
    "is_body_path",
    "merge_wire_rules",
    "parse_wire_rules",
]
