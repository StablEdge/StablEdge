"""Write a declared :class:`ThinkingSwitch` into a request body (P-005).

Generic builders call :func:`apply_thinking_switch` after the matrix gate
(:func:`app.providers.llm.thinking_gating.gate_thinking`) has resolved the
thinking state. Pure functions; no vendor names.

Rules (fields r2 §4.2):

* thinking not specified (``vendor_default``) -> nothing is written;
* the model always thinks (``thinking_forced``) -> nothing is written, so
  servers that reject any switch parameter on such models keep working;
* on (``enabled`` / ``adaptive``) -> ``switch.on`` at ``switch.field``,
  unless an effort value already sits at that same path (the level wins);
* off (``disabled``) -> ``switch.off``; nothing when ``off`` is ``None``.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.thinking_switch import Scalar, ThinkingSwitch
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_ADAPTIVE,
    RESOLUTION_DISABLED,
    RESOLUTION_ENABLED,
)

SWITCH_WRITTEN_ON = "thinking_switch=on"
SWITCH_WRITTEN_OFF = "thinking_switch=off"
SWITCH_SKIPPED_FORCED = "thinking_switch skipped: thinking_forced"
SWITCH_SKIPPED_NO_OFF = "thinking_switch skipped: no off value"
SWITCH_SKIPPED_EFFORT = "thinking_switch skipped: effort at same path"
SWITCH_SKIPPED_CONFLICT = "thinking_switch skipped: path occupied by a non-object"

_ON_RESOLUTIONS: frozenset[str] = frozenset({RESOLUTION_ENABLED, RESOLUTION_ADAPTIVE})


def _split(path: str) -> list[str]:
    return [part for part in path.split(".") if part]


def path_is_set(body: dict[str, Any], path: str) -> bool:
    """Whether ``body`` already has a value at dotted ``path``."""
    node: Any = body
    for part in _split(path):
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    return True


def set_path(body: dict[str, Any], path: str, value: Scalar) -> bool:
    """Set dotted ``path`` in ``body``, creating objects on the way.

    Returns ``False`` (and writes nothing) when a non-object already sits
    on the way, so a value the builder put there is never clobbered.
    """
    parts = _split(path)
    if not parts:
        return False
    node: dict[str, Any] = body
    for part in parts[:-1]:
        child = node.get(part)
        if child is None:
            child = {}
            node[part] = child
        elif not isinstance(child, dict):
            return False
        node = child
    node[parts[-1]] = value
    return True


def apply_thinking_switch(
    body: dict[str, Any],
    switch: ThinkingSwitch | None,
    resolution: str,
    *,
    thinking_forced: bool,
) -> str | None:
    """Write the switch value for ``resolution``; returns an audit tag or ``None``."""
    if switch is None or resolution not in _ON_RESOLUTIONS | {RESOLUTION_DISABLED}:
        return None
    if thinking_forced:
        return SWITCH_SKIPPED_FORCED
    if resolution == RESOLUTION_DISABLED:
        if switch.off is None:
            return SWITCH_SKIPPED_NO_OFF
        if not set_path(body, switch.field, switch.off):
            return SWITCH_SKIPPED_CONFLICT
        return SWITCH_WRITTEN_OFF
    if path_is_set(body, switch.field):
        return SWITCH_SKIPPED_EFFORT
    if not set_path(body, switch.field, switch.on):
        return SWITCH_SKIPPED_CONFLICT
    return SWITCH_WRITTEN_ON


__all__ = [
    "SWITCH_SKIPPED_CONFLICT",
    "SWITCH_SKIPPED_EFFORT",
    "SWITCH_SKIPPED_FORCED",
    "SWITCH_SKIPPED_NO_OFF",
    "SWITCH_WRITTEN_OFF",
    "SWITCH_WRITTEN_ON",
    "apply_thinking_switch",
    "path_is_set",
    "set_path",
]
