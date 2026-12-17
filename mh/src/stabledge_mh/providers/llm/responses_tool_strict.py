"""Anthropic tool ``strict`` → OpenAI Responses function tool ``strict``.

The two protocols disagree on the default:

* Anthropic Messages tools are **non-strict** unless the tool explicitly sets
  ``"strict": true``.
* OpenAI Responses function tools treat a missing ``strict`` as **strict**:
  upstreams that honour the default compile every ``parameters`` schema as a
  strict schema and reject the whole request with ``400 Invalid schema for
  'tools[i].parameters'`` (for example "Unsatisfiable schema") when a client
  schema is valid JSON Schema but not strict-compatible.

Every Anthropic → Responses converter therefore writes ``strict`` explicitly so
the caller's Anthropic semantics survive the bridge: ``True`` only when the
client tool asked for strict mode, ``False`` otherwise. This is a protocol
mapping rule; it never depends on a vendor, a runtime or a model name, and it
does not touch the ``parameters`` schema itself.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

RESPONSES_TOOL_KEY_STRICT = "strict"
"""Responses function tool field carrying the strict-schema flag."""


def responses_function_tool_strict(tool: Mapping[str, Any]) -> bool:
    """Return the Responses ``strict`` flag for one Anthropic tool definition.

    :param tool: Anthropic tool dict (``name`` / ``description`` /
        ``input_schema`` / optional ``strict``).
    :return: ``True`` only when the client tool explicitly set
        ``"strict": true``; ``False`` for a missing, ``null``, ``false`` or
        non-boolean value (Anthropic's non-strict default).
    """
    return tool.get(RESPONSES_TOOL_KEY_STRICT) is True


__all__ = ["RESPONSES_TOOL_KEY_STRICT", "responses_function_tool_strict"]
