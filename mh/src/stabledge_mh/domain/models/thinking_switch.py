"""Thinking on / off switch of a generic (compatible) provider type (P-005).

Data, not code: which request-body field turns thinking on or off, and the
values to write. Declared on a preset connection or on a Lite provider entry
and carried to the request builder through ``RelayContext.thinking_switch``.
Vendor-specific types handle their own switch in code and ignore this.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# Dotted request-body paths a generic type may write. Request-shape
# knowledge (what compatible servers read), not vendor names.
THINKING_SWITCH_FIELDS: frozenset[str] = frozenset(
    {
        "thinking.type",
        "enable_thinking",
        "think",
        "chat_template_kwargs.enable_thinking",
        "reasoning.enabled",
        "reasoning_effort",
    }
)

Scalar = str | int | bool


@dataclass(frozen=True, slots=True)
class ThinkingSwitch:
    """How thinking is turned on / off.

    :ivar field: dotted body path from :data:`THINKING_SWITCH_FIELDS`.
    :ivar on: value written when thinking is turned on.
    :ivar off: value written when thinking is turned off; ``None`` = the
        switch cannot turn thinking off (nothing is written).
    """

    field: str
    on: Scalar
    off: Scalar | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"field": self.field, "on": self.on, "off": self.off}


__all__ = ["THINKING_SWITCH_FIELDS", "Scalar", "ThinkingSwitch"]
