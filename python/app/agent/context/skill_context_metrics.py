"""Content-free Skill metrics for the existing cache/context audit channel."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from app.agent.skill_identity import is_skill_tool
from app.primitives.messages import AIMessage, BaseMessage, ToolMessage


@dataclass(frozen=True, slots=True)
class SkillContextMetrics:
    skill_system_chars: int = 0
    skill_tool_message_chars: int = 0
    duplicate_skill_count: int = 0


def _content_chars(content: object) -> int:
    """Count user-visible text in LangChain content blocks, excluding wire syntax."""
    if isinstance(content, str):
        return len(content)
    if isinstance(content, Mapping):
        text = content.get("text")
        if isinstance(text, str):
            return len(text)
        return _content_chars(content.get("content")) if "content" in content else 0
    if isinstance(content, Sequence) and not isinstance(content, bytes | bytearray):
        return sum(_content_chars(item) for item in content)
    return 0


def compute_skill_context_metrics(
    messages: list[BaseMessage],
    *,
    skill_system_chars: int = 0,
    system_skill_names: frozenset[str] | set[str] = frozenset(),
) -> SkillContextMetrics:
    """Count Skill context without copying any Skill body into audit metadata."""
    pending_calls: dict[str, tuple[bool, str]] = {}
    tool_chars = 0
    tool_skill_names: set[str] = set()
    for message in messages:
        if isinstance(message, AIMessage):
            for call in message.tool_calls:
                call_id = str(call.get("id") or "")
                if not call_id:
                    continue
                is_skill = is_skill_tool(call.get("name"))
                args = call.get("args") or {}
                pending_calls[call_id] = (
                    is_skill,
                    str(args.get("skill_name") or "") if is_skill else "",
                )
            continue
        if not isinstance(message, ToolMessage):
            continue
        matched = pending_calls.pop(str(message.tool_call_id or ""), None)
        if matched is None or not matched[0]:
            continue
        skill_name = matched[1]
        tool_chars += _content_chars(message.content)
        if skill_name:
            tool_skill_names.add(skill_name)

    return SkillContextMetrics(
        skill_system_chars=max(0, int(skill_system_chars)),
        skill_tool_message_chars=tool_chars,
        duplicate_skill_count=len(set(system_skill_names) & tool_skill_names),
    )
