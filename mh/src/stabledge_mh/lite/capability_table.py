"""Local capability table (P-005, MH capability fields r1 §3).

A JSON file maintained by Me and shipped outside the wheel; the sidecar finds
it through ``ME_MODEL_CAPABILITIES_PATH``::

    {
      "version": 1,
      "rules": [
        {"type": "general_completions", "id_pattern": "^some-model-.*$",
         "caps": {"context_window": 131072, "thinking_efforts": [...]}}
      ]
    }

* ``type``: a provider type of this core, or ``"*"`` for any; a retired type
  (``legacy_provider_types.yaml``) is read as its replacement, so
  the rule matches in file order together with rules of the new type;
* ``id_pattern``: regular expression, full match, case-insensitive;
* ``caps``: a subset of the generic fields (:mod:`app.lite.capability_fields`,
  model-entry aliases such as ``supports_tools`` accepted). ``thinking_efforts``
  is either the complete menu including each option's ``wire``, or just the
  level names (``["low", "high"]``, fields r3): those are expanded at lookup
  time with the matched provider's ``effort_wire``, like the ``levels``
  transform, so one rule fits every service that hosts the same model.

The first matching rule wins; rules are not merged. The table only fills
fields the upstream left empty (it ranks below the upstream, above preset
hints).

Faults never stop the core: no variable or no file -> skipped; unreadable,
not JSON, too big or an unknown ``version`` -> the whole file is ignored with a
warning; a bad ``type`` / ``id_pattern`` (or no usable field) -> that rule is
skipped with a warning; a value that does not fit its field -> only that field
is dropped with a warning, the rule's other fields still apply (P-034). The
generator (``scripts.captable``) stays strict and refuses such a value. Warnings
appear in ``GET /v1/config/status`` under ``capability_table``.

The file is re-read when its modification time or size changes, so Me can
update it without restarting the sidecar.
"""

from __future__ import annotations

import json
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.capability_fields import (
    CAPABILITY_FIELDS,
    FIELD_THINKING_EFFORTS,
    EffortWire,
    canonical_field,
    efforts_from_levels,
    normalize_value,
)
from stabledge_mh.lite.config_model import ISSUE_SEVERITY_WARNING, ConfigIssue

logger = get_logger("model_hub.lite.capability_table")

CAPABILITY_TABLE_ENV: Final[str] = "ME_MODEL_CAPABILITIES_PATH"
CAPABILITY_TABLE_VERSION: Final[int] = 1
CAPABILITY_TABLE_MAX_BYTES: Final[int] = 1024 * 1024
CAPABILITY_TABLE_MAX_RULES: Final[int] = 2000
ANY_TYPE: Final[str] = "*"
_PATTERN_MAX: Final[int] = 300
# ``meta`` (generator, sources, licence notices) and a rule's ``source`` /
# ``verified_at`` are provenance for people (fields r3 §3.1); never read.
_TOP_KEYS: frozenset[str] = frozenset({"version", "rules", "meta"})
_RULE_KEYS: frozenset[str] = frozenset({"type", "id_pattern", "caps", "source", "verified_at"})
# Internal key of a rule's caps: level names waiting for the provider's wire.
_EFFORT_LEVELS: Final[str] = "thinking_efforts.levels"


@dataclass(frozen=True, slots=True)
class CapabilityRule:
    type: str
    pattern: re.Pattern[str]
    caps: dict[str, Any]

    def matches(self, provider_type: str, model_id: str) -> bool:
        if self.type != ANY_TYPE and self.type != provider_type:
            return False
        return self.pattern.fullmatch(model_id) is not None


@dataclass(frozen=True, slots=True)
class CapabilityTable:
    """Loaded rules plus what went wrong while loading.

    :ivar path: the configured file; ``None`` when the variable is not set.
    :ivar loaded: ``True`` when the file was read and accepted (it may still
        have skipped rules, see ``warnings``).
    """

    rules: tuple[CapabilityRule, ...] = ()
    path: str | None = None
    loaded: bool = False
    warnings: tuple[ConfigIssue, ...] = ()

    def lookup(
        self, provider_type: str, model_id: str, wire: EffortWire | None = None
    ) -> dict[str, Any]:
        """Field values of the first matching rule (a copy); ``{}`` when none matches.

        Level-name shorthand is expanded here with ``wire`` (the provider's
        ``effort_wire``; ``None`` gives options with ``wire: null``).
        """
        for rule in self.rules:
            if rule.matches(provider_type, model_id):
                caps = dict(rule.caps)
                levels = caps.pop(_EFFORT_LEVELS, None)
                if levels is not None:
                    efforts = efforts_from_levels(levels, wire)
                    if efforts is not None:
                        caps[FIELD_THINKING_EFFORTS] = efforts
                return caps
        return {}


EMPTY_TABLE = CapabilityTable()


class _Loader:
    def __init__(self) -> None:
        self._warnings: list[ConfigIssue] = []

    def _warn(self, path: str, message: str, rule: str) -> None:
        self._warnings.append(
            ConfigIssue(path, None, message, rule, severity=ISSUE_SEVERITY_WARNING)
        )

    def _ignored(self, path: str | None, message: str, rule: str) -> CapabilityTable:
        self._warn("", f"capability table ignored: {message}", rule)
        return CapabilityTable(path=path, loaded=False, warnings=tuple(self._warnings))

    def load(self, text: str, path: str | None) -> CapabilityTable:
        try:
            data = json.loads(text)
        except ValueError as exc:
            return self._ignored(path, f"not valid JSON ({exc.__class__.__name__})", "syntax")
        if not isinstance(data, dict):
            return self._ignored(path, "must be a JSON object", "type")
        if data.get("version") != CAPABILITY_TABLE_VERSION:
            return self._ignored(path, f"expected version {CAPABILITY_TABLE_VERSION}", "enum")
        for key in data:
            if key not in _TOP_KEYS:
                self._warn(f"/{key}", f"unknown field '{key}' ignored", "unknown")
        raw_rules = data.get("rules")
        if not isinstance(raw_rules, list):
            return self._ignored(path, "'rules' must be a list", "type")
        if len(raw_rules) > CAPABILITY_TABLE_MAX_RULES:
            return self._ignored(path, f"more than {CAPABILITY_TABLE_MAX_RULES} rules", "limit")
        rules = [
            rule
            for index, raw in enumerate(raw_rules)
            if (rule := self._rule(raw, f"/rules/{index}")) is not None
        ]
        return CapabilityTable(
            rules=tuple(rules), path=path, loaded=True, warnings=tuple(self._warnings)
        )

    def _rule(self, raw: Any, path: str) -> CapabilityRule | None:
        """One rule; a bad match condition skips it, a bad value drops only that field."""
        if not isinstance(raw, dict):
            self._warn(path, "rule must be an object; skipped", "type")
            return None
        for key in raw:
            if key not in _RULE_KEYS:
                self._warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
        provider_type = raw.get("type")
        if not isinstance(provider_type, str) or not provider_type.strip():
            self._warn(f"{path}/type", 'a provider type or "*" is required; skipped', "required")
            return None
        text = raw.get("id_pattern")
        if not isinstance(text, str) or not text or len(text) > _PATTERN_MAX:
            self._warn(
                f"{path}/id_pattern", f"a regular expression of 1-{_PATTERN_MAX} chars", "type"
            )
            return None
        try:
            pattern = re.compile(text, re.IGNORECASE)
        except re.error as exc:
            self._warn(f"{path}/id_pattern", f"invalid pattern: {exc}; skipped", "format")
            return None
        caps = self._caps(raw.get("caps"), f"{path}/caps")
        if caps is None:
            return None
        return CapabilityRule(type=_current_type(provider_type.strip()), pattern=pattern, caps=caps)

    def _caps(self, raw: Any, path: str) -> dict[str, Any] | None:
        if not isinstance(raw, dict) or not raw:
            self._warn(path, "must be a non-empty object; rule skipped", "type")
            return None
        caps: dict[str, Any] = {}
        for name, value in raw.items():
            target = canonical_field(str(name))
            if target not in CAPABILITY_FIELDS:
                self._warn(f"{path}/{name}", f"unknown field '{name}' ignored", "unknown")
                continue
            if value is None:
                continue  # null = not known; leaves the field to the next layer
            if target == FIELD_THINKING_EFFORTS and _is_level_names(value):
                if efforts_from_levels(value, None) is None:
                    self._warn(f"{path}/{name}", "no usable level name; field ignored", "type")
                    continue
                caps[_EFFORT_LEVELS] = list(value)
                continue
            normalised = normalize_value(target, value)
            if normalised is None:
                self._warn(f"{path}/{name}", "value does not fit the field; field ignored", "type")
                continue
            caps[target] = normalised
        if not caps:
            self._warn(path, "no usable field; rule skipped", "empty")
            return None
        return caps


def _current_type(provider_type: str) -> str:
    """A retired type's replacement, so rules written for it still match.

    Entries of the retired type are read as the replacement type, and the
    rule's ``id_pattern`` keeps it to the same models.
    """
    if provider_type == ANY_TYPE:
        return provider_type
    # Imported here: both modules load presets, which import this module's peers.
    from stabledge_mh.lite.config_loader import llm_runtime_types
    from stabledge_mh.lite.legacy_types import legacy_target

    if provider_type in llm_runtime_types():
        return provider_type
    target = legacy_target(provider_type)
    return target.type if target is not None else provider_type


def _is_level_names(value: Any) -> bool:
    """A non-empty list of bare level names (no option objects)."""
    return (
        isinstance(value, list)
        and bool(value)
        and all(isinstance(item, (str, int)) and not isinstance(item, bool) for item in value)
    )


def load_capability_table(text: str, path: str | None = None) -> CapabilityTable:
    """Validate a capability table document; never raises for content problems."""
    return _Loader().load(text, path)


class CapabilityTableSource:
    """The table named by ``ME_MODEL_CAPABILITIES_PATH``, re-read when the file changes."""

    def __init__(self, env_name: str = CAPABILITY_TABLE_ENV) -> None:
        self._env_name = env_name
        self._lock = threading.Lock()
        self._stamp: tuple[str, int, int] | None = None
        self._table = EMPTY_TABLE

    def current(self) -> CapabilityTable:
        configured = os.environ.get(self._env_name, "").strip()
        if not configured:
            return EMPTY_TABLE
        file = Path(configured)
        try:
            stat = file.stat()
        except OSError:
            # Not there (yet): skipped silently, as documented.
            return CapabilityTable(path=configured)
        stamp = (configured, stat.st_mtime_ns, stat.st_size)
        with self._lock:
            if stamp == self._stamp:
                return self._table
            table = self._read(file, configured, stat.st_size)
            self._stamp, self._table = stamp, table
        if table.warnings:
            logger.warning(
                "capability table %s loaded with %d warning(s)", file.name, len(table.warnings)
            )
        return table

    @staticmethod
    def _read(file: Path, configured: str, size: int) -> CapabilityTable:
        if size > CAPABILITY_TABLE_MAX_BYTES:
            return _Loader()._ignored(
                configured, f"larger than {CAPABILITY_TABLE_MAX_BYTES} bytes", "limit"
            )
        try:
            text = file.read_text(encoding="utf-8-sig")
        except (OSError, UnicodeDecodeError) as exc:
            return _Loader()._ignored(configured, f"unreadable ({exc.__class__.__name__})", "io")
        return load_capability_table(text, configured)


_SOURCE = CapabilityTableSource()


def capability_table() -> CapabilityTable:
    """The process-wide table (environment variable, cached by file stamp)."""
    return _SOURCE.current()


def capability_table_status(table: CapabilityTable) -> dict[str, Any]:
    """What ``GET /v1/config/status`` reports about the local capability table."""
    return {
        "configured": table.path is not None,
        "loaded": table.loaded,
        "rules": len(table.rules),
        "warnings": [issue.to_dict() for issue in table.warnings],
    }


__all__ = [
    "ANY_TYPE",
    "CAPABILITY_TABLE_ENV",
    "CAPABILITY_TABLE_MAX_BYTES",
    "CAPABILITY_TABLE_VERSION",
    "EMPTY_TABLE",
    "CapabilityRule",
    "CapabilityTable",
    "CapabilityTableSource",
    "capability_table",
    "capability_table_status",
    "load_capability_table",
]
