"""Automatic prompt-cache breakpoints for Messages bodies (wire rule).

Wire rule ``auto_cache_breakpoints``: an upstream that caches only the
prefixes a request marks gets two ``cache_control`` breakpoints when the
caller sent none:

* the front one on the last system block (on the last tool when there is no
  system). The upstream builds the prefix in the order tools -> system ->
  messages, so it covers the tools and the system prompt;
* the rolling one on the last cacheable block of the last message. The next
  turn's history starts with this request, so it reads what this one wrote.

A request that carries any breakpoint (top level, tool, system or message
block) is left as it is: the caller decides, and breakpoints with different
durations in the wrong order are rejected upstream. Inputs are never mutated;
the changed parts are copied. No vendor or model name appears here.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final

logger = logging.getLogger("model_hub.cache_breakpoints")

CACHE_CONTROL_KEY: Final[str] = "cache_control"
CACHE_CONTROL_TYPE_EPHEMERAL: Final[str] = "ephemeral"
# Block types the protocol lets carry a breakpoint (thinking blocks may not).
CACHEABLE_BLOCK_TYPES: Final[frozenset[str]] = frozenset(
    {"text", "image", "document", "tool_use", "tool_result"}
)

_TYPE_KEY: Final[str] = "type"
_TTL_KEY: Final[str] = "ttl"
_TEXT_TYPE: Final[str] = "text"
_TEXT_KEY: Final[str] = "text"
_CONTENT_KEY: Final[str] = "content"
_TOOL_RESULT_TYPE: Final[str] = "tool_result"
_BODY_SYSTEM: Final[str] = "system"
_BODY_TOOLS: Final[str] = "tools"
_BODY_MESSAGES: Final[str] = "messages"

SystemPart = str | list[Any] | None


@dataclass(frozen=True, slots=True)
class CacheBreakpointParts:
    """The prefix parts after :func:`add_cache_breakpoints`.

    :ivar added: breakpoints added (0, 1 or 2); 0 means the parts are the
        inputs, unchanged.
    """

    system: SystemPart
    tools: list[Any] | None
    messages: list[Any]
    added: int = 0


def _is_marked(value: Any) -> bool:
    return isinstance(value, Mapping) and value.get(CACHE_CONTROL_KEY) is not None


def _block_carries_marker(block: Any) -> bool:
    """A content block, or a block inside a ``tool_result``, carries a breakpoint."""
    if _is_marked(block):
        return True
    if isinstance(block, Mapping) and block.get(_TYPE_KEY) == _TOOL_RESULT_TYPE:
        inner = block.get(_CONTENT_KEY)
        if isinstance(inner, Sequence) and not isinstance(inner, str):
            return any(_is_marked(item) for item in inner)
    return False


def _blocks_carry_marker(blocks: Any) -> bool:
    if isinstance(blocks, Sequence) and not isinstance(blocks, str):
        return any(_block_carries_marker(block) for block in blocks)
    return False


def carries_cache_breakpoints(
    *,
    system: SystemPart,
    tools: Sequence[Any] | None,
    messages: Sequence[Any],
    top_level: Mapping[str, Any] | None,
) -> bool:
    """Whether the caller already placed any ``cache_control``.

    Looks where the protocol allows a breakpoint: the top level, each tool,
    system blocks, message content blocks and the blocks of a ``tool_result``.
    """
    if top_level is not None:
        return True
    if tools and any(_is_marked(tool) for tool in tools):
        return True
    if _blocks_carry_marker(system):
        return True
    return any(
        isinstance(message, Mapping) and _blocks_carry_marker(message.get(_CONTENT_KEY))
        for message in messages
    )


def _marker(ttl: str | None) -> dict[str, str]:
    """``ttl=None`` leaves the field out: the upstream's default duration applies."""
    if ttl is None:
        return {_TYPE_KEY: CACHE_CONTROL_TYPE_EPHEMERAL}
    return {_TYPE_KEY: CACHE_CONTROL_TYPE_EPHEMERAL, _TTL_KEY: ttl}


def _cacheable(block: Any) -> bool:
    if not isinstance(block, Mapping) or block.get(_TYPE_KEY) not in CACHEABLE_BLOCK_TYPES:
        return False
    # The protocol rejects a breakpoint on an empty text block.
    return block.get(_TYPE_KEY) != _TEXT_TYPE or bool(block.get(_TEXT_KEY))


def _text_block(text: str, ttl: str | None) -> dict[str, Any]:
    return {_TYPE_KEY: _TEXT_TYPE, _TEXT_KEY: text, CACHE_CONTROL_KEY: _marker(ttl)}


def _mark_last_cacheable(blocks: list[Any], ttl: str | None) -> tuple[list[Any], bool]:
    """Copy of ``blocks`` with a breakpoint on the last cacheable block."""
    for index in range(len(blocks) - 1, -1, -1):
        block = blocks[index]
        if _cacheable(block):
            marked = list(blocks)
            marked[index] = {**block, CACHE_CONTROL_KEY: _marker(ttl)}
            return marked, True
    return blocks, False


def _mark_content(content: Any, ttl: str | None) -> tuple[Any, bool]:
    """System or message content: a non-empty string becomes one marked text block."""
    if isinstance(content, str):
        return ([_text_block(content, ttl)], True) if content else (content, False)
    if isinstance(content, list) and content:
        return _mark_last_cacheable(content, ttl)
    return content, False


def _mark_last_tool(tools: list[Any] | None, ttl: str | None) -> tuple[list[Any] | None, bool]:
    if not tools or not isinstance(tools[-1], Mapping):
        return tools, False
    marked = list(tools)
    marked[-1] = {**tools[-1], CACHE_CONTROL_KEY: _marker(ttl)}
    return marked, True


def _mark_last_message(messages: list[Any], ttl: str | None) -> tuple[list[Any], bool]:
    if not messages or not isinstance(messages[-1], Mapping):
        return messages, False
    last = messages[-1]
    content, changed = _mark_content(last.get(_CONTENT_KEY), ttl)
    if not changed:
        return messages, False
    marked = list(messages)
    marked[-1] = {**last, _CONTENT_KEY: content}
    return marked, True


def add_cache_breakpoints(
    *,
    system: SystemPart,
    tools: list[Any] | None,
    messages: list[Any],
    top_level: Mapping[str, Any] | None,
    ttl: str | None,
) -> CacheBreakpointParts:
    """Add the front and the rolling breakpoint unless the caller placed any.

    :param ttl: duration both breakpoints carry; ``None`` = upstream default.
    """
    unchanged = CacheBreakpointParts(system=system, tools=tools, messages=messages)
    if carries_cache_breakpoints(
        system=system, tools=tools, messages=messages, top_level=top_level
    ):
        return unchanged
    new_system, front = _mark_content(system, ttl)
    new_tools = tools
    if not front:
        new_tools, front = _mark_last_tool(tools, ttl)
    new_messages, tail = _mark_last_message(messages, ttl)
    added = int(front) + int(tail)
    if not added:
        return unchanged
    return CacheBreakpointParts(
        system=new_system, tools=new_tools, messages=new_messages, added=added
    )


def apply_cache_breakpoints_to_body(body: dict[str, Any], ttl: str | None) -> int:
    """:func:`add_cache_breakpoints` on a Messages body in place; returns how many."""
    messages = body.get(_BODY_MESSAGES)
    if not isinstance(messages, list):
        return 0
    top_level = body.get(CACHE_CONTROL_KEY)
    parts = add_cache_breakpoints(
        system=body.get(_BODY_SYSTEM),
        tools=body.get(_BODY_TOOLS),
        messages=messages,
        top_level=top_level if isinstance(top_level, Mapping) else None,
        ttl=ttl,
    )
    if not parts.added:
        return 0
    if parts.system is not None:
        body[_BODY_SYSTEM] = parts.system
    if parts.tools is not None:
        body[_BODY_TOOLS] = parts.tools
    body[_BODY_MESSAGES] = parts.messages
    return parts.added


def log_auto_breakpoints(
    *, added: int, model: str, ttl: str | None, trace_id: str | None, request_id: str | None
) -> None:
    """One line per call that got breakpoints; counts only, never content."""
    if not added:
        return
    logger.info(
        "prompt cache markers action=auto_injected count=%d ttl=%s model=%s "
        "trace_id=%s request_id=%s",
        added,
        ttl or "-",
        model,
        trace_id,
        request_id,
    )


__all__ = [
    "CACHEABLE_BLOCK_TYPES",
    "CACHE_CONTROL_KEY",
    "CACHE_CONTROL_TYPE_EPHEMERAL",
    "CacheBreakpointParts",
    "add_cache_breakpoints",
    "apply_cache_breakpoints_to_body",
    "carries_cache_breakpoints",
    "log_auto_breakpoints",
]
