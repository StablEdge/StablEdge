"""办公室群聊记录：给成员派活时附上他上次接活之后群里的新消息。

记录从负责人线程的消息里还原：用户发言（含中途发言）、负责人发言、负责人的派活与补充要求、成员交回的结果，
以及成员之间的一问一答。
成员的工作过程不在里面，只有交回的结论。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.agent.team.constants import (
    DIRECT_CALL_PREFIX,
    EVENT_CONSULT,
    EVENT_DELIVERED,
    EVENT_QUESTION,
    EVENT_USER_MESSAGE,
    GROUP_LOG_ENTRY_CHARS,
    GROUP_LOG_MAX_ENTRIES,
    GROUP_LOG_TOTAL_CHARS,
    GROUP_USER_SPEAKER,
    MEMBER_ACTION_STEER,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_WAIT_TOOL_NAME,
)
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

GROUP_LOG_KEY = "group_log"


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = [
            str(block.get("text") or "") for block in content if isinstance(block, dict) and block.get("type") == "text"
        ]
        return "\n".join(part for part in parts if part).strip()
    return ""


def _entry(entry_id: str, speaker: str, text: str, *, member: str = "", to: str = "") -> dict[str, str]:
    return {"id": entry_id, "speaker": speaker, "member": member, "to": to, "text": text[:GROUP_LOG_ENTRY_CHARS]}


def _member_result(message: ToolMessage, names: Mapping[str, str], lead: str) -> dict[str, str] | None:
    try:
        payload = json.loads(message.content) if isinstance(message.content, str) else {}
    except ValueError:
        return None
    if not isinstance(payload, dict) or not payload.get("ok") or not (payload.get("answer") or payload.get("question")):
        return None
    member = str(payload.get("member") or "")
    speaker = str(payload.get("name") or names.get(member) or member)
    question = str(payload.get("question") or "")
    text = f"@{lead} {question}" if question else str(payload.get("answer") or "")
    return _entry(str(message.id or ""), speaker, text, member=member)


def _wait_entries(message: ToolMessage, names: Mapping[str, str], lead: str) -> list[dict[str, str]]:
    """``team_wait`` 交回的成员交付、提问与用户的中途发言。"""
    try:
        payload = json.loads(message.content) if isinstance(message.content, str) else {}
    except ValueError:
        return []
    entries: list[dict[str, str]] = []
    events = payload.get("events") if isinstance(payload, dict) else None
    for index, event in enumerate(events or []):
        if not isinstance(event, dict):
            continue
        entry_id = f"{message.tool_call_id}:{index}"
        member = str(event.get("member") or "")
        speaker = str(event.get("name") or names.get(member) or member)
        if event.get("type") == EVENT_USER_MESSAGE:
            entries.append(_entry(entry_id, GROUP_USER_SPEAKER, str(event.get("text") or "")))
        elif event.get("type") == EVENT_QUESTION:
            entries.append(_entry(entry_id, speaker, f"@{lead} {event.get('question') or ''}", member=member))
        elif event.get("type") == EVENT_DELIVERED and event.get("summary"):
            entries.append(_entry(entry_id, speaker, str(event.get("summary")), member=member))
        elif event.get("type") == EVENT_CONSULT:
            asker, answerer = str(event.get("from") or ""), str(event.get("to") or "")
            to_name = str(event.get("to_name") or names.get(answerer) or answerer)
            entries.append(
                _entry(
                    f"{entry_id}:q",
                    str(event.get("from_name") or names.get(asker) or asker),
                    f"@{to_name} {event.get('question') or ''}",
                    member=asker,
                )
            )
            entries.append(_entry(f"{entry_id}:a", to_name, str(event.get("answer") or ""), member=answerer))
    return entries


def _dispatch_text(args: Mapping[str, Any], names: Mapping[str, str]) -> tuple[str, str]:
    to = str(args.get("member") or "")
    prefix = "补充要求：" if args.get("action") == MEMBER_ACTION_STEER else ""
    return to, f"@{names.get(to, to)} {prefix}{args.get('task') or ''}".strip()


def build_group_log(messages: list[Any], team: Mapping[str, Any]) -> list[dict[str, str]]:
    """按时间顺序还原群聊，只保留最近若干条。"""
    lead = str((team.get("lead") or {}).get("name") or "负责人")
    names = {str(m.get("id")): str(m.get("name") or m.get("id")) for m in team.get("members") or []}
    call_ids: set[str] = set()
    wait_ids: set[str] = set()
    entries: list[dict[str, str]] = []
    for message in messages:
        message_id = str(getattr(message, "id", "") or "")
        if isinstance(message, HumanMessage):
            if text := _text(message.content):
                entries.append(_entry(message_id, GROUP_USER_SPEAKER, text))
        elif isinstance(message, AIMessage):
            if text := _text(message.content):
                entries.append(_entry(message_id, lead, text))
            for call in message.tool_calls or []:
                call_id = str(call.get("id") or "")
                if call.get("name") == TEAM_WAIT_TOOL_NAME:
                    wait_ids.add(call_id)
                if call.get("name") != TEAM_MEMBER_TOOL_NAME:
                    continue
                call_ids.add(call_id)
                if call_id.startswith(DIRECT_CALL_PREFIX):
                    continue
                to, text = _dispatch_text(call.get("args") if isinstance(call.get("args"), dict) else {}, names)
                entries.append(_entry(call_id, lead, text, to=to))
        elif isinstance(message, ToolMessage) and message.tool_call_id in wait_ids:
            entries.extend(_wait_entries(message, names, lead))
        elif isinstance(message, ToolMessage) and message.tool_call_id in call_ids:
            # 第 1 期的派活是阻塞的，结论直接在 team_member 的结果里。
            if result := _member_result(message, names, lead):
                entries.append(result)
    return entries[-GROUP_LOG_MAX_ENTRIES:]


def group_context(log: list[dict[str, str]], member_id: str, seen_id: str, task: str) -> tuple[str, str]:
    """返回 (附在任务前的群聊新消息, 这次看到的最后一条 id)。

    跳过成员自己的发言、派给他的活，以及与这次任务原文相同的用户发言（@ 直达时就是任务本身）。
    """
    ids = [entry.get("id") for entry in log]
    start = ids.index(seen_id) + 1 if seen_id and seen_id in ids else 0
    fresh = [
        entry
        for entry in log[start:]
        if entry.get("member") != member_id
        and entry.get("to") != member_id
        and not (
            entry.get("speaker") == GROUP_USER_SPEAKER and entry.get("text") == task.strip()[:GROUP_LOG_ENTRY_CHARS]
        )
    ]
    lines: list[str] = []
    total = 0
    for entry in reversed(fresh):
        line = f"- {entry.get('speaker')}：{entry.get('text')}"
        if total + len(line) > GROUP_LOG_TOTAL_CHARS:
            break
        lines.append(line)
        total += len(line)
    newest = str(ids[-1] or seen_id) if ids else seen_id
    if not lines:
        return "", newest
    return "## 群聊里的新消息（你上次接活之后）\n" + "\n".join(reversed(lines)), newest
