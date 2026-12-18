"""Generic capability fields of a listed model (P-005, MH capability fields r1).

Every layer (model discovery, the local capability table, provider presets and
the saved model entry) speaks one set of field names, so values move between
them without renaming:

========================== ============================== =====================
field                      value                          meaning
========================== ============================== =====================
``context_window``         int 1024..10M                  context length
``max_output_tokens``      int 1..1M                      output cap
``input_modalities``       [text|image|audio|video|file]  accepted input
``capabilities.tools``     bool                           function calling
``capabilities.vision``    bool                           image input
``capabilities.thinking``  bool                           has thinking
``capabilities.chat``      bool                           usable for chat (P-034)
``supports_thinking_disabled`` bool                       thinking can be off
``thinking_forced``        bool                           always thinks
``default_thinking``       bool                           on when not chosen
``thinking_efforts``       [ThinkingEffortOption]         effort menu
========================== ============================== =====================

Upstream answers are mapped onto these fields by data (``model_list.detail``
of a preset connection): dotted paths into the JSON plus four transforms.
Nothing here names a vendor.

Path syntax: ``a.b.c``. A segment is a key glob (``*`` = any key or any array
element, ``*\\.context_length`` = any key ending in ``.context_length``; write
``\\.`` for a literal dot inside a key) optionally followed by ``[n]`` indexes.
Several paths are tried in order; the first one giving a valid value wins.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from fnmatch import fnmatchcase
from typing import Any
from urllib.parse import quote

from stabledge_mh.config.llm_thinking_constants import (
    THINKING_EFFORTS_WIRE_FIELD_ALLOWED,
    THINKING_EFFORTS_WIRE_FIELD_TO_TYPE,
    THINKING_EFFORTS_WIRE_TYPE_INT,
)
from stabledge_mh.domain.models.thinking_efforts import (
    ThinkingEffortsValidationError,
    validate_thinking_efforts_payload,
)
from stabledge_mh.domain.models.thinking_switch import THINKING_SWITCH_FIELDS, Scalar, ThinkingSwitch

# ----- where a value came from (``sources`` of a discovered model) -----
SOURCE_USER = "user"
SOURCE_UPSTREAM = "upstream"
SOURCE_LOCAL_TABLE = "local_table"
SOURCE_PRESET_HINT = "preset_hint"
SOURCES: frozenset[str] = frozenset(
    {SOURCE_USER, SOURCE_UPSTREAM, SOURCE_LOCAL_TABLE, SOURCE_PRESET_HINT}
)
# ``models[].config`` keys about the values rather than values themselves:
# ``user_overrides`` lists the fields the user set by hand; ``field_sources``
# maps a field to one of ``SOURCES`` (the client's labels; never read at runtime).
ENTRY_USER_OVERRIDES = "user_overrides"
ENTRY_FIELD_SOURCES = "field_sources"
# Model-entry names of the function-calling (P-038) and chat (P-034) flags.
ENTRY_SUPPORTS_TOOLS = "supports_tools"
ENTRY_SUPPORTS_CHAT = "supports_chat"

# ----- field names -----
# The three flags every discovered model lists (``capabilities`` of a listed model).
CAPABILITY_KEYS: tuple[str, ...] = ("tools", "vision", "thinking")
# ``false`` = an LLM not meant for chat or titles (embedding, rerank, ...);
# unknown means usable. Listed only when known (P-034, 0.4.7).
CAPABILITY_CHAT = "chat"
CAPABILITY_PREFIX = "capabilities."
FIELD_CONTEXT_WINDOW = "context_window"
FIELD_MAX_OUTPUT_TOKENS = "max_output_tokens"
FIELD_INPUT_MODALITIES = "input_modalities"
FIELD_SUPPORTS_THINKING_DISABLED = "supports_thinking_disabled"
FIELD_THINKING_FORCED = "thinking_forced"
FIELD_DEFAULT_THINKING = "default_thinking"
FIELD_THINKING_EFFORTS = "thinking_efforts"
FIELD_TOOLS = CAPABILITY_PREFIX + "tools"
FIELD_VISION = CAPABILITY_PREFIX + "vision"
FIELD_THINKING = CAPABILITY_PREFIX + "thinking"
FIELD_CHAT = CAPABILITY_PREFIX + CAPABILITY_CHAT
# Mapping-only target: the name of the default effort level.
TARGET_EFFORT_DEFAULT = "thinking_efforts.default"

INT_RANGES: dict[str, tuple[int, int]] = {
    FIELD_CONTEXT_WINDOW: (1024, 10_000_000),
    FIELD_MAX_OUTPUT_TOKENS: (1, 1_000_000),
}
BOOL_FIELDS: frozenset[str] = frozenset(
    {CAPABILITY_PREFIX + name for name in CAPABILITY_KEYS}
    | {FIELD_CHAT}
    | {FIELD_SUPPORTS_THINKING_DISABLED, FIELD_THINKING_FORCED, FIELD_DEFAULT_THINKING}
)
CAPABILITY_FIELDS: frozenset[str] = (
    frozenset(INT_RANGES) | BOOL_FIELDS | {FIELD_INPUT_MODALITIES, FIELD_THINKING_EFFORTS}
)
# Model-entry names (Lite config, field table §0) of the shorthand flags.
FIELD_ALIASES: dict[str, str] = {
    ENTRY_SUPPORTS_TOOLS: FIELD_TOOLS,
    "is_multimodal": CAPABILITY_PREFIX + "vision",
    "has_thinking": CAPABILITY_PREFIX + "thinking",
    ENTRY_SUPPORTS_CHAT: FIELD_CHAT,
}
# Capability keys of a Lite model entry (``models[].config``); ``user_overrides``
# may only name these.
MODEL_ENTRY_FIELDS: frozenset[str] = frozenset(FIELD_ALIASES) | frozenset(
    name for name in CAPABILITY_FIELDS if not name.startswith(CAPABILITY_PREFIX)
)
INPUT_MODALITIES: frozenset[str] = frozenset({"text", "image", "audio", "video", "file"})
MODALITY_IMAGE = "image"

_THINKING_SWITCH_KEYS: frozenset[str] = frozenset({"field", "on", "off"})

# ----- transforms -----
OP_VALUE = "value"
OP_CONTAINS = "contains"
OP_EQUALS = "equals"
OP_SCALE = "scale"
OP_LEVELS = "levels"
_OP_KEYS: tuple[str, ...] = (OP_CONTAINS, OP_EQUALS, OP_SCALE, OP_LEVELS)
_RULE_KEYS: frozenset[str] = frozenset({"path", *_OP_KEYS})

PLACEHOLDER_ID = "{id}"
PLACEHOLDER_BASE_URL = "{base_url}"
_DETAIL_PLACEHOLDERS: frozenset[str] = frozenset({"base_url", "id"})
_DETAIL_METHODS: frozenset[str] = frozenset({"GET", "POST"})
_DETAIL_REQUEST_KEYS: frozenset[str] = frozenset({"method", "path", "body", "scope"})
# ``request.scope``: one call per model, or one call per service (``/props``)
# whose answer applies to every listed model.
SCOPE_MODEL = "model"
SCOPE_INSTANCE = "instance"
_DETAIL_SCOPES: frozenset[str] = frozenset({SCOPE_MODEL, SCOPE_INSTANCE})
# Level names that only turn thinking off / on (some option lists mix them in
# with the levels); the switch handles them, not the menu.
_SWITCH_LEVELS: frozenset[str] = frozenset({"none", "off", "on"})
_DETAIL_KEYS: frozenset[str] = frozenset({"request", "fields"})
_EFFORT_WIRE_KEYS: frozenset[str] = frozenset({"field", "type"})
_PLACEHOLDER_RE = re.compile(r"\{([^{}]*)\}")
_INDEX_RE = re.compile(r"\[(\d+)\]")
_SEGMENT_RE = re.compile(r"^(?P<key>[^\[\]]*)(?P<indexes>(?:\[\d+\])*)$")
_MAX_PATHS = 8
_MAX_PATH_LENGTH = 200
_MAX_LEVELS = 16

Warn = Callable[[str, str, str], None]


# ----- data -----


@dataclass(frozen=True, slots=True)
class EffortWire:
    """How a bare effort level name is sent upstream (``thinking_efforts[].wire``)."""

    field: str
    type: str

    def wire_for(self, level: str | int) -> dict[str, Any] | None:
        if self.type == THINKING_EFFORTS_WIRE_TYPE_INT:
            if isinstance(level, bool) or not isinstance(level, int):
                return None
        elif not isinstance(level, str):
            return None
        return {"type": self.type, "field": self.field, "value": level}

    def to_dict(self) -> dict[str, str]:
        return {"field": self.field, "type": self.type}


@dataclass(frozen=True, slots=True)
class FieldRule:
    """One ``fields`` entry: target field <- first valid of ``paths`` (after ``op``)."""

    target: str
    paths: tuple[tuple[str, ...], ...]
    op: str = OP_VALUE
    operand: Any = None


@dataclass(frozen=True, slots=True)
class DetailRequest:
    """Per-model detail call.

    :ivar path: ``/...`` relative to the provider's origin, or ``{base_url}/...``
        relative to its base address; ``{id}`` is the (escaped) model id. Never
        another host, never a query string.
    :ivar body: POST only; ``{id}`` inside strings is the model id.
    :ivar scope: ``model`` (one call per model) or ``instance`` (one call per
        service, no ``{id}``; the answer applies to every listed model).
    """

    method: str
    path: str
    body: Any = None
    scope: str = SCOPE_MODEL


@dataclass(frozen=True, slots=True)
class DetailSpec:
    """``model_list.detail`` in object form.

    :ivar request: ``None`` = the paths read the list item itself.
    """

    request: DetailRequest | None
    fields: tuple[FieldRule, ...]

    def to_view(self) -> dict[str, Any]:
        request = self.request
        return {
            "request": (
                None
                if request is None
                else {"method": request.method, "path": request.path, "scope": request.scope}
            ),
            "fields": sorted({rule.target for rule in self.fields}),
        }


def canonical_field(name: str) -> str:
    """``supports_tools`` -> ``capabilities.tools``; other names unchanged."""
    return FIELD_ALIASES.get(name, name)


def entry_is_multimodal(options: dict[str, Any]) -> bool | None:
    """Read saved or canonical table fields; missing evidence is not a denial."""
    flag = options.get("is_multimodal", options.get(FIELD_VISION))
    if isinstance(flag, bool):
        return flag
    modalities = options.get(FIELD_INPUT_MODALITIES)
    if not isinstance(modalities, list) or not modalities:
        return None
    return MODALITY_IMAGE in modalities


def entry_supports_chat(options: dict[str, Any]) -> bool:
    """``supports_chat`` of a model entry; only an explicit ``false`` says no (P-034)."""
    return options.get(ENTRY_SUPPORTS_CHAT) is not False


# ----- paths -----


def split_path(text: str) -> tuple[str, ...] | None:
    """Split on unescaped dots; ``None`` when the path is not well formed."""
    if not text or len(text) > _MAX_PATH_LENGTH or text.startswith("$"):
        return None
    segments: list[str] = []
    current: list[str] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\\" and index + 1 < len(text) and text[index + 1] == ".":
            current.append(".")
            index += 2
            continue
        if char == ".":
            segments.append("".join(current))
            current = []
        else:
            current.append(char)
        index += 1
    segments.append("".join(current))
    for segment in segments:
        match = _SEGMENT_RE.match(segment)
        if match is None or (not match.group("key") and not match.group("indexes")):
            return None
    return tuple(segments)


def _step(value: Any, segment: str) -> Iterator[Any]:
    match = _SEGMENT_RE.match(segment)
    if match is None:
        return
    key = match.group("key")
    indexes = [int(item) for item in _INDEX_RE.findall(match.group("indexes"))]
    if key:
        if isinstance(value, dict):
            if "*" in key or "?" in key:
                found = [item for name, item in value.items() if fnmatchcase(str(name), key)]
            else:
                found = [value[key]] if key in value else []
        elif isinstance(value, list) and key == "*":
            found = list(value)
        else:
            found = []
    else:
        found = [value]
    for item in found:
        current = item
        ok = True
        for position in indexes:
            if isinstance(current, list) and position < len(current):
                current = current[position]
            else:
                ok = False
                break
        if ok:
            yield current


def resolve(payload: Any, segments: tuple[str, ...]) -> Iterator[Any]:
    """Every value the path reaches, in document order."""
    values: list[Any] = [payload]
    for segment in segments:
        values = [found for value in values for found in _step(value, segment)]
        if not values:
            return iter(())
    return iter(values)


# ----- normalising one value -----


def normalize_value(target: str, value: Any) -> Any:
    """The value in the field's canonical form, or ``None`` when it does not fit."""
    if value is None:
        return None
    if target in INT_RANGES:
        if isinstance(value, bool) or not isinstance(value, int):
            return None
        low, high = INT_RANGES[target]
        return value if low <= value <= high else None
    if target in BOOL_FIELDS:
        return value if isinstance(value, bool) else None
    if target == FIELD_INPUT_MODALITIES:
        if not isinstance(value, list):
            return None
        names = [item.strip().lower() for item in value if isinstance(item, str)]
        unique = list(dict.fromkeys(name for name in names if name in INPUT_MODALITIES))
        return unique or None
    if target == FIELD_THINKING_EFFORTS:
        if not isinstance(value, list):
            return None
        try:
            return validate_thinking_efforts_payload(value)
        except ThinkingEffortsValidationError:
            return None
    if target == TARGET_EFFORT_DEFAULT:
        return value if isinstance(value, (str, int)) and not isinstance(value, bool) else None
    return None


def efforts_from_levels(levels: Any, wire: EffortWire | None) -> list[dict[str, Any]] | None:
    """``["low", "high"]`` -> a ``thinking_efforts`` menu.

    Each level's ``wire`` comes from the connection's ``effort_wire``; without
    one (or when the level does not fit its type) the option has ``wire: null``.
    Booleans and the names ``none`` / ``off`` / ``on`` are switch values, not levels.
    """
    if not isinstance(levels, list) or not levels or len(levels) > _MAX_LEVELS:
        return None
    options: list[dict[str, Any]] = []
    seen: set[str] = set()
    for level in levels:
        if isinstance(level, bool) or not isinstance(level, (str, int)):
            continue
        name = str(level).strip()
        if not name or name in seen or name.lower() in _SWITCH_LEVELS:
            continue
        seen.add(name)
        options.append(
            {
                "id": name,
                "display_name": name,
                "wire": wire.wire_for(level) if wire is not None else None,
                "is_default": False,
            }
        )
    return normalize_value(FIELD_THINKING_EFFORTS, options) if options else None


def mark_default(efforts: list[dict[str, Any]], default: Any) -> list[dict[str, Any]]:
    name = str(default).strip()
    if not any(option["id"] == name for option in efforts):
        return efforts
    return [{**option, "is_default": option["id"] == name} for option in efforts]


def _apply_op(rule: FieldRule, raw: Any, wire: EffortWire | None) -> Any:
    if rule.op == OP_CONTAINS:
        if isinstance(raw, list):
            return rule.operand in raw
        return None
    if rule.op == OP_EQUALS:
        return raw == rule.operand
    if rule.op == OP_SCALE:
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            return None
        return int(round(raw * rule.operand))
    if rule.op == OP_LEVELS:
        return efforts_from_levels(raw, wire)
    return raw


def extract(payload: Any, rules: tuple[FieldRule, ...], wire: EffortWire | None) -> dict[str, Any]:
    """Field values the rules find in one upstream answer (only valid ones)."""
    values: dict[str, Any] = {}
    default: Any = None
    for rule in rules:
        if rule.target in values:
            continue
        for segments in rule.paths:
            found = next(
                (
                    value
                    for value in (
                        normalize_value(rule.target, _apply_op(rule, raw, wire))
                        for raw in resolve(payload, segments)
                    )
                    if value is not None
                ),
                None,
            )
            if found is not None:
                if rule.target == TARGET_EFFORT_DEFAULT:
                    default = found
                else:
                    values[rule.target] = found
                break
    efforts = values.get(FIELD_THINKING_EFFORTS)
    if efforts and default is not None:
        values[FIELD_THINKING_EFFORTS] = mark_default(efforts, default)
    return values


# ----- rendering a detail request -----


def render_detail_url(
    request: DetailRequest, *, base_url: str, origin: str, model_id: str
) -> str | None:
    """The detail URL; ``None`` for an id that would step out of the path (``..``).

    ``/`` stays as it is (``vendor/model`` ids address nested paths); every
    other reserved character is escaped.
    """
    if model_id.startswith("/") or ".." in model_id.split("/"):
        return None
    path = request.path.replace(PLACEHOLDER_ID, quote(model_id, safe="/"))
    if path.startswith(PLACEHOLDER_BASE_URL):
        return base_url.strip().rstrip("/") + path[len(PLACEHOLDER_BASE_URL) :]
    return origin + path


def render_detail_body(body: Any, model_id: str) -> Any:
    if isinstance(body, str):
        return body.replace(PLACEHOLDER_ID, model_id)
    if isinstance(body, dict):
        return {key: render_detail_body(value, model_id) for key, value in body.items()}
    if isinstance(body, list):
        return [render_detail_body(value, model_id) for value in body]
    return body


# ----- loading (preset YAML / capability table) -----


def _allowed_ops(target: str) -> frozenset[str]:
    if target in BOOL_FIELDS:
        return frozenset({OP_VALUE, OP_CONTAINS, OP_EQUALS})
    if target in INT_RANGES:
        return frozenset({OP_VALUE, OP_SCALE})
    if target == FIELD_THINKING_EFFORTS:
        return frozenset({OP_VALUE, OP_LEVELS})
    return frozenset({OP_VALUE})


def _paths(value: Any, path: str, warn: Warn) -> tuple[tuple[str, ...], ...] | None:
    texts = [value] if isinstance(value, str) else value
    if not isinstance(texts, list) or not texts or len(texts) > _MAX_PATHS:
        warn(path, f"must be a path or a list of 1-{_MAX_PATHS} paths; ignored", "type")
        return None
    result: list[tuple[str, ...]] = []
    for index, text in enumerate(texts):
        segments = split_path(text) if isinstance(text, str) else None
        if segments is None:
            warn(f"{path}/{index}", "not a dotted path (a.b.*.c); ignored", "format")
            continue
        result.append(segments)
    return tuple(result) or None


def parse_field_rule(target: str, value: Any, path: str, warn: Warn) -> FieldRule | None:
    target = canonical_field(target)
    if target not in CAPABILITY_FIELDS and target != TARGET_EFFORT_DEFAULT:
        warn(path, f"unknown field '{target}'; ignored", "unknown")
        return None
    if not isinstance(value, dict):
        paths = _paths(value, path, warn)
        return None if paths is None else FieldRule(target=target, paths=paths)
    for key in value:
        if key not in _RULE_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    ops = [key for key in _OP_KEYS if key in value]
    if len(ops) > 1:
        warn(path, "at most one of contains / equals / scale / levels; ignored", "conflict")
        return None
    op = ops[0] if ops else OP_VALUE
    if op not in _allowed_ops(target):
        warn(f"{path}/{op}", f"'{op}' does not apply to '{target}'; ignored", "enum")
        return None
    operand = value.get(op)
    if op == OP_SCALE and (
        isinstance(operand, bool) or not isinstance(operand, (int, float)) or operand <= 0
    ):
        warn(f"{path}/scale", "must be a positive number; ignored", "type")
        return None
    if op == OP_LEVELS and operand is not True:
        warn(f"{path}/levels", "must be true; ignored", "type")
        return None
    paths = _paths(value.get("path"), f"{path}/path", warn)
    if paths is None:
        return None
    return FieldRule(target=target, paths=paths, op=op, operand=operand)


def parse_effort_wire(value: Any, path: str, warn: Warn) -> EffortWire | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        warn(path, "must be a mapping {field, type}; ignored", "type")
        return None
    for key in value:
        if key not in _EFFORT_WIRE_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    wire_field = value.get("field")
    if wire_field not in THINKING_EFFORTS_WIRE_FIELD_ALLOWED:
        warn(
            f"{path}/field",
            f"must be one of {sorted(THINKING_EFFORTS_WIRE_FIELD_ALLOWED)}; ignored",
            "enum",
        )
        return None
    expected = THINKING_EFFORTS_WIRE_FIELD_TO_TYPE[str(wire_field)]
    wire_type = value.get("type", expected)
    if wire_type != expected:
        warn(f"{path}/type", f"'{wire_field}' takes type '{expected}'; ignored", "enum")
        return None
    return EffortWire(field=str(wire_field), type=expected)


def _scalar(value: Any) -> bool:
    return isinstance(value, (str, int, bool)) and not (isinstance(value, str) and not value)


def _switch_key(key: Any) -> Any:
    """YAML 1.1 (PyYAML) reads the bare keys ``on`` / ``off`` as booleans.

    A JSON round trip of such a mapping turns them into ``"true"`` /
    ``"false"``; a switch has no other keys, so both forms mean on / off.
    """
    if key is True or (isinstance(key, str) and key.lower() == "true"):
        return "on"
    if key is False or (isinstance(key, str) and key.lower() == "false"):
        return "off"
    return key


def parse_thinking_switch(value: Any, path: str, warn: Warn) -> ThinkingSwitch | None:
    """``{field, on, off}``; ``off`` missing or ``null`` = cannot be turned off."""
    if value is None:
        return None
    if not isinstance(value, dict):
        warn(path, "must be a mapping {field, on, off}; ignored", "type")
        return None
    value = {_switch_key(key): item for key, item in value.items()}
    for key in value:
        if key not in _THINKING_SWITCH_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    switch_field = value.get("field")
    if switch_field not in THINKING_SWITCH_FIELDS:
        warn(f"{path}/field", f"must be one of {sorted(THINKING_SWITCH_FIELDS)}; ignored", "enum")
        return None
    on, off = value.get("on"), value.get("off")
    if not _scalar(on):
        warn(f"{path}/on", "must be a boolean, string or integer; ignored", "type")
        return None
    if off is not None and not _scalar(off):
        warn(f"{path}/off", "must be a boolean, string, integer or null; ignored", "type")
        return None
    if off is not None and off == on and type(off) is type(on):
        warn(f"{path}/off", "'off' equals 'on'; ignored", "conflict")
        return None
    return ThinkingSwitch(field=str(switch_field), on=on, off=off)


def _detail_request(value: Any, path: str, warn: Warn) -> DetailRequest | None:
    if not isinstance(value, dict):
        warn(path, "must be a mapping {method, url, body}", "type")
        return None
    for key in value:
        if key not in _DETAIL_REQUEST_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    method = str(value.get("method", "GET")).upper()
    if method not in _DETAIL_METHODS:
        warn(f"{path}/method", f"must be one of {sorted(_DETAIL_METHODS)}", "enum")
        return None
    target = value.get("path")
    if not isinstance(target, str) or not (
        (target.startswith("/") and not target.startswith("//"))
        or target.startswith(PLACEHOLDER_BASE_URL + "/")
    ):
        warn(f"{path}/path", "must start with / (origin) or {base_url}/", "format")
        return None
    names = _PLACEHOLDER_RE.findall(target)
    if (
        set(names) - _DETAIL_PLACEHOLDERS
        or names.count("base_url") > int(target.startswith(PLACEHOLDER_BASE_URL))
        or any(mark in target for mark in ("?", "#", "://", "\\", ".."))
    ):
        warn(f"{path}/path", "only a leading {base_url} and {id}; no query or host", "format")
        return None
    body = value.get("body")
    if body is not None and (method != "POST" or not isinstance(body, dict)):
        warn(f"{path}/body", "a mapping, and only for POST", "type")
        return None
    scope = value.get("scope", SCOPE_MODEL)
    if scope not in _DETAIL_SCOPES:
        warn(f"{path}/scope", f"must be one of {sorted(_DETAIL_SCOPES)}", "enum")
        return None
    if scope == SCOPE_INSTANCE and (PLACEHOLDER_ID in target or PLACEHOLDER_ID in repr(body)):
        warn(f"{path}/scope", "an instance-wide call cannot use {id}", "conflict")
        return None
    return DetailRequest(method=method, path=target, body=body, scope=str(scope))


def parse_detail(value: Any, path: str, warn: Warn) -> DetailSpec | None:
    """Object form of ``model_list.detail``; ``None`` (with a warning) when unusable."""
    if not isinstance(value, dict):
        warn(path, "must be a mapping {request, fields}", "type")
        return None
    for key in value:
        if key not in _DETAIL_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    request = None
    if value.get("request") is not None:
        request = _detail_request(value["request"], f"{path}/request", warn)
        if request is None:
            return None
    rules = parse_field_rules(value.get("fields"), f"{path}/fields", warn)
    if not rules:
        return None
    return DetailSpec(request=request, fields=rules)


def parse_field_rules(value: Any, path: str, warn: Warn) -> tuple[FieldRule, ...]:
    """A ``fields`` mapping (target field -> path or paths); bad entries dropped with a warning.

    Shared by ``model_list.detail.fields`` and the catalog-wide
    ``model_list_defaults.fields``; an empty result means nothing usable.
    """
    if not isinstance(value, dict) or not value:
        warn(path, "must be a non-empty mapping field -> path(s)", "required")
        return ()
    rules: list[FieldRule] = []
    for target, raw in value.items():
        rule = parse_field_rule(str(target), raw, f"{path}/{target}", warn)
        if rule is not None:
            rules.append(rule)
    return tuple(rules)


__all__ = [
    "BOOL_FIELDS",
    "CAPABILITY_CHAT",
    "CAPABILITY_FIELDS",
    "CAPABILITY_KEYS",
    "CAPABILITY_PREFIX",
    "ENTRY_FIELD_SOURCES",
    "ENTRY_SUPPORTS_CHAT",
    "ENTRY_SUPPORTS_TOOLS",
    "ENTRY_USER_OVERRIDES",
    "FIELD_ALIASES",
    "FIELD_CHAT",
    "FIELD_CONTEXT_WINDOW",
    "FIELD_DEFAULT_THINKING",
    "FIELD_INPUT_MODALITIES",
    "FIELD_MAX_OUTPUT_TOKENS",
    "FIELD_SUPPORTS_THINKING_DISABLED",
    "FIELD_THINKING",
    "FIELD_THINKING_EFFORTS",
    "FIELD_THINKING_FORCED",
    "FIELD_TOOLS",
    "FIELD_VISION",
    "INPUT_MODALITIES",
    "INT_RANGES",
    "MODALITY_IMAGE",
    "MODEL_ENTRY_FIELDS",
    "OP_LEVELS",
    "PLACEHOLDER_BASE_URL",
    "PLACEHOLDER_ID",
    "SOURCES",
    "SOURCE_LOCAL_TABLE",
    "SOURCE_PRESET_HINT",
    "SOURCE_UPSTREAM",
    "SCOPE_INSTANCE",
    "SCOPE_MODEL",
    "SOURCE_USER",
    "TARGET_EFFORT_DEFAULT",
    "THINKING_SWITCH_FIELDS",
    "DetailRequest",
    "DetailSpec",
    "EffortWire",
    "FieldRule",
    "Scalar",
    "ThinkingSwitch",
    "canonical_field",
    "efforts_from_levels",
    "entry_is_multimodal",
    "entry_supports_chat",
    "extract",
    "mark_default",
    "normalize_value",
    "parse_detail",
    "parse_effort_wire",
    "parse_field_rule",
    "parse_field_rules",
    "parse_thinking_switch",
    "render_detail_body",
    "render_detail_url",
    "resolve",
    "split_path",
]
