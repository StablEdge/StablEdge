"""团队轮次的工具面：负责人按角色白名单收窄，普通轮次看不到团队工具；以及用户 @ 成员直达的轮次。

团队快照以 ``model_dump()`` 后的 dict 放在 state["team"]，并经 tool node 的 metadata 带给工具。
成员的工具面在 ``member_run.member_tools`` 里装配。
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.services.tool_protocol import READONLY_ACTIONS, canonical_tool_identity
from app.agent.team.constants import (
    CAPABILITY_OPERABLE,
    CAPABILITY_READONLY,
    DIRECT_CALL_PREFIX,
    EVENT_CANCELLED,
    EVENT_CONSULT,
    EVENT_DELIVERED,
    EVENT_FAILED,
    EVENT_QUESTION,
    EVENT_USER_MESSAGE,
    LEAD_EXTRA_TOOLS,
    MEMBER_INSTANCE_PREFIX,
    MEMBER_OWN_TOOLS,
    READONLY_FULL_TOOLS,
    ROLE_TOOL_GRANTS,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_ONLY_TOOLS,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.group_log import GROUP_LOG_KEY, build_group_log
from app.agent.team.member_scope import current_member
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_thread_id
from app.tools.action_restricted_tool import restrict_tool_actions

Grants = dict[str, frozenset[str] | None]

#: @ 直达的成员这样交回就结束这一轮（提问除外：轮到负责人回答）。
_DIRECT_DONE_EVENTS = frozenset({EVENT_DELIVERED, EVENT_FAILED, EVENT_CANCELLED})


def team_from(source: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """取当前 thread 的团队快照；普通轮次或跨 thread 污染为 None。"""
    payload = source or {}
    team = payload.get("team")
    if "team_thread_id" in payload:
        owner_thread_id = str(payload.get("team_thread_id") or "").strip()
        request_thread_id = str(current_thread_id.get() or "").strip()
        if not request_thread_id or owner_thread_id != request_thread_id:
            return None
    return team if isinstance(team, dict) and team.get("members") else None


def find_member(team: Mapping[str, Any], member: str) -> dict[str, Any] | None:
    """按 id 找成员，找不到再按名字找（模型偶尔会填名字）。"""
    members = list(team.get("members") or [])
    key = (member or "").strip()
    return next((m for m in members if m.get("id") == key), None) or next(
        (m for m in members if m.get("name") == key), None
    )


def role_grants(tool_ids: Iterable[str], capability: str = CAPABILITY_READONLY) -> Grants:
    """角色白名单 → 真实工具名与允许的 action（None 表示整个工具）；只读角色只拿只读动作。"""
    readonly = capability != CAPABILITY_OPERABLE
    grants: Grants = {}
    for tool_id in tool_ids:
        for name in ROLE_TOOL_GRANTS.get(tool_id, ()):
            restricted = readonly and name in READONLY_ACTIONS and name not in READONLY_FULL_TOOLS
            grants[name] = READONLY_ACTIONS[name] if restricted else None
    return grants


def _role_grants_of(role: Mapping[str, Any]) -> Grants:
    return role_grants(role.get("tools") or [], str(role.get("capability") or CAPABILITY_READONLY))


def lead_grants(team: Mapping[str, Any]) -> Grants:
    grants = _role_grants_of(team["lead"])
    grants.update({name: None for name in LEAD_EXTRA_TOOLS})
    return grants


def grant_tools(tools: Iterable[BaseTool], grants: Grants) -> list[BaseTool]:
    return [
        restrict_tool_actions(tool, actions) if actions is not None else tool
        for tool in tools
        if tool.name in grants
        for actions in (grants[tool.name],)
    ]


def is_member_run(source: Mapping[str, Any] | None) -> bool:
    """成员子图：工具 metadata 带着 ``team:<角色>`` 的实例标签；子图 state 里没有，看 ``member_scope``。"""
    member = current_member()
    label = str((source or {}).get("subagent_label") or (member.label if member else ""))
    return label.startswith(MEMBER_INSTANCE_PREFIX)


def _outside_tools(source: Mapping[str, Any] | None) -> frozenset[str]:
    """没有团队快照时要去掉的团队工具；成员保留自己那一份记忆与资料。"""
    return TEAM_ONLY_TOOLS - MEMBER_OWN_TOOLS if is_member_run(source) else TEAM_ONLY_TOOLS


def filter_team_tools(tools: list[BaseTool], state: Mapping[str, Any]) -> list[BaseTool]:
    """agent node bind 前调用：团队轮次只留负责人可用的工具，普通轮次去掉团队专用工具。"""
    team = team_from(state)
    if team is None:
        hidden = _outside_tools(state)
        return [tool for tool in tools if tool.name not in hidden]
    return grant_tools(tools, lead_grants(team))


def team_tool_block(tool_name: str, tool_input: Mapping[str, Any] | None, metadata: Mapping[str, Any]) -> str | None:
    """tool node 执行前的守门；返回拒绝原因，放行时为 None。"""
    team = team_from(metadata)
    if team is None:
        if tool_name in _outside_tools(metadata):
            return f"Error: {tool_name} 只在办公室对话里可用。"
        return None
    grants = lead_grants(team)
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    if canonical_name not in grants:
        return f"Error: {tool_name} 不在负责人「{team['lead'].get('name', '')}」的工具范围内。"
    allowed = grants[canonical_name]
    if allowed is not None and action not in allowed:
        return f"Error: {tool_name} 的 {action or '缺省'} 操作不在负责人的工具范围内。"
    return None


def _since_last_user(messages: list[Any]) -> list[Any]:
    for index in range(len(messages) - 1, -1, -1):
        if isinstance(messages[index], HumanMessage):
            return messages[index + 1 :]
    return list(messages)


def _call_ids(messages: list[Any], tool_name: str) -> set[str]:
    return {
        str(call.get("id") or "")
        for message in messages
        if isinstance(message, AIMessage)
        for call in message.tool_calls or []
        if call.get("name") == tool_name
    }


def _results(recent: list[Any], tool_name: str) -> list[ToolMessage]:
    call_ids = _call_ids(recent, tool_name)
    return [message for message in recent if isinstance(message, ToolMessage) and message.tool_call_id in call_ids]


def _payload(message: ToolMessage) -> dict[str, Any]:
    try:
        payload = json.loads(message.content) if isinstance(message.content, str) else {}
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {}


def _wait_events(state: Mapping[str, Any]) -> list[dict[str, Any]]:
    """这一轮 ``team_wait`` 交回的全部事件，按先后。"""
    recent = _since_last_user(list(state.get("messages") or []))
    return [
        event
        for message in _results(recent, TEAM_WAIT_TOOL_NAME)
        for event in _payload(message).get("events") or []
        if isinstance(event, dict)
    ]


def direct_members(team: Mapping[str, Any] | None) -> list[str]:
    """用户这一轮直接 @ 的成员 id，按 @ 的先后。"""
    return [str(member) for member in (team or {}).get("direct_member_ids") or [] if member]


def _is_direct_turn(team: Mapping[str, Any] | None) -> bool:
    return bool(direct_members(team) and str((team or {}).get("direct_task") or "").strip())


def _latest_wait(state: Mapping[str, Any]) -> dict[str, Any] | None:
    """上一步是 ``team_wait`` 时它交回的内容；上一步是别的（负责人自己说话、派活）时为 None。"""
    recent = _since_last_user(list(state.get("messages") or []))
    last_ai = next((m for m in reversed(recent) if isinstance(m, AIMessage)), None)
    if last_ai is None:
        return None
    wait_ids = {str(c.get("id") or "") for c in last_ai.tool_calls or [] if c.get("name") == TEAM_WAIT_TOOL_NAME}
    results = [m for m in recent if isinstance(m, ToolMessage) and m.tool_call_id in wait_ids]
    return _payload(results[-1]) if results else None


def _settled(event: Mapping[str, Any], members: list[str]) -> bool:
    """@ 多人时不用负责人过问的事件：直达成员打勾交付或被中止，以及成员之间的问答。"""
    kind = event.get("type")
    if kind == EVENT_CONSULT:
        return True
    if event.get("member") not in members:
        return False
    return kind == EVENT_CANCELLED or (kind == EVENT_DELIVERED and bool(event.get("ticked")))


def direct_refused(state: Mapping[str, Any]) -> bool:
    """代负责人派出的活有没派成的（成员正忙、可操作成员不在本地值守对话里等）。"""
    recent = _since_last_user(list(state.get("messages") or []))
    return any(
        message.tool_call_id.startswith(DIRECT_CALL_PREFIX) and "error" in _payload(message)
        for message in _results(recent, TEAM_MEMBER_TOOL_NAME)
    )


def direct_waited(state: Mapping[str, Any]) -> bool:
    """``team_wait`` 已经交回过直达成员的事件。"""
    members = direct_members(team_from(state))
    return any(event.get("member") in members for event in _wait_events(state))


def _auto_wait(state: Mapping[str, Any], members: list[str]) -> bool:
    """@ 多人、有人交回而其他人还在做，又没有要负责人处理的事：接着等，不调负责人模型。"""
    if len(members) < 2 or direct_refused(state):
        return False
    latest = _latest_wait(state)
    if latest is None or not latest.get("running"):
        return False
    events = [event for event in latest.get("events") or [] if isinstance(event, dict)]
    return all(_settled(event, members) for event in events)


def direct_dispatch_pending(state: Mapping[str, Any]) -> bool:
    """用户 @ 了成员：还没派出去时由 sidecar 代负责人派活；@ 多人时有人交回、其他人还在做就接着等。"""
    team = team_from(state)
    if not _is_direct_turn(team):
        return False
    if not _call_ids(_since_last_user(list(state.get("messages") or [])), TEAM_MEMBER_TOOL_NAME):
        return True
    return not direct_turn_done(state) and _auto_wait(state, direct_members(team))


def direct_dispatch_message(state: Mapping[str, Any]) -> AIMessage:
    """代负责人派出并等他们交回：任务就是用户原话，同一步里先逐个 ``team_member`` 再 ``team_wait``。"""
    call_id = f"{DIRECT_CALL_PREFIX}{uuid.uuid4().hex[:24]}"
    wait = {"name": TEAM_WAIT_TOOL_NAME, "id": f"{call_id}-wait", "args": {}}
    team = team_from(state) or {}
    if _call_ids(_since_last_user(list(state.get("messages") or [])), TEAM_MEMBER_TOOL_NAME):
        return AIMessage(content="", tool_calls=[wait])
    task = str(team.get("direct_task") or "")
    calls = [
        {"name": TEAM_MEMBER_TOOL_NAME, "id": f"{call_id}-{index}", "args": {"member": member, "task": task}}
        for index, member in enumerate(direct_members(team))
    ]
    return AIMessage(content="", tool_calls=[*calls, wait])


def direct_turn_done(state: Mapping[str, Any]) -> bool:
    """@ 直达的成员都已交回，这一轮结束。

    @ 一个人时交付、失败或被中止都算，提问或没派成功时交还负责人；@ 多人时有人提问、
    没打勾或失败，先交给负责人处理他那一张。
    """
    team = team_from(state)
    if not _is_direct_turn(team):
        return False
    members = direct_members(team)
    last: dict[str, dict[str, Any]] = {}
    for event in _wait_events(state):
        if event.get("member") in members and event.get("type") != EVENT_CONSULT:
            last[str(event["member"])] = event
    if any(last.get(member, {}).get("type") not in _DIRECT_DONE_EVENTS for member in members):
        return False
    if len(members) == 1:
        return True
    latest = _latest_wait(state)
    if latest is None:
        return False
    return all(_settled(event, members) for event in latest.get("events") or [] if isinstance(event, dict))


def member_question(state: Mapping[str, Any]) -> tuple[str, str] | None:
    """这一轮最近一次交回的是成员的提问时返回 (成员名, 问题)；负责人据此先回答他。"""
    events = [event for event in _wait_events(state) if event.get("type") not in (EVENT_USER_MESSAGE, EVENT_CONSULT)]
    if not events or events[-1].get("type") != EVENT_QUESTION:
        return None
    last = events[-1]
    return str(last.get("name") or last.get("member") or ""), str(last.get("question") or "")


def team_runtime_metadata(state: Mapping[str, Any]) -> dict[str, Any] | None:
    """tool node 写进 metadata 的团队快照。

    直接派活的原话只在第一次派出时带上；这一步有派活时附上群聊记录，供成员了解上下文。
    """
    team = team_from(state)
    if team is None:
        return None
    messages = list(state.get("messages") or [])
    delivered = bool(_results(_since_last_user(messages), TEAM_MEMBER_TOOL_NAME))
    snapshot = {**team, "direct_task": "" if delivered else str(team.get("direct_task") or "")}
    last = messages[-1] if messages else None
    if isinstance(last, AIMessage) and any(c.get("name") == TEAM_MEMBER_TOOL_NAME for c in last.tool_calls or []):
        snapshot[GROUP_LOG_KEY] = build_group_log(messages, team)
    return snapshot
