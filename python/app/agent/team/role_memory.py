"""``role_memory``：团队角色自己的长期记忆（宿主 ``team.db``），与用户的 ``memory`` 完全分开。

负责人用的那一份按本轮团队快照取角色 id；成员的那一份在派活时按成员 id 绑定。
模型填不了角色 id，宿主还会核对角色属于这条办公室对话的团队。
"""

from __future__ import annotations

import logging
from collections import OrderedDict
from collections.abc import Mapping
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.agent.team.constants import (
    MEMBER_INSTANCE_PREFIX,
    ROLE_MEMORY_PROMPT_CHARS,
    ROLE_MEMORY_ROUTE,
    ROLE_MEMORY_SNAPSHOT_CACHE,
    ROLE_MEMORY_TOOL_NAME,
)
from app.agent.team.member_scope import current_member
from app.agent.team.policy import team_from
from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import current_thread_id
from app.security_proxy.compat import loopback_client

logger = logging.getLogger(__name__)

_DESCRIPTION = (
    "你自己这个角色的长期记忆，只有你能看到，跨办公室保留。用来记下以后做同类工作还用得上的事："
    "用户的固定偏好、交付规范、踩过的坑。不要记一次性的任务细节。"
    "action：read 看全部；search 按关键词找（query）；get 看一条（memory_id）；append 新记一条（text，可带 tags）；"
    "update 改一条（memory_id、text、expected_revision）；forget 删一条（memory_id、expected_revision）。"
    "记之前先 search，已有同一件事就 update，不要重复记。"
)


class _RoleMemoryInput(BaseModel):
    action: Literal["read", "search", "get", "append", "update", "forget"]
    query: str = Field(default="", description="search 的关键词，空格分隔，全部命中才算")
    limit: int = Field(default=10, ge=1, le=50)
    memory_id: str = Field(default="", description="get / update / forget 的条目 id")
    text: str = Field(default="", description="append / update 的内容")
    tags: list[str] | None = Field(default=None, description="可选标签")
    expected_revision: int | None = Field(default=None, ge=1, description="update / forget 时当前的版本号")


class RoleMemoryError(RuntimeError):
    pass


async def call_role_memory(thread_id: str, role_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    body = {"thread_id": thread_id, "role_id": role_id, **payload}
    async with loopback_client() as client:
        resp = await client.post(f"{config.rust_security_url.rstrip('/')}{ROLE_MEMORY_ROUTE}", json=body, timeout=15.0)
    if resp.is_error:
        raise RoleMemoryError(resp.text.strip() or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _line(entry: Mapping[str, Any]) -> str:
    tags = " ".join(f"#{tag}" for tag in entry.get("tags") or [])
    head = f"- [{entry.get('id')} · v{entry.get('revision')}] {entry.get('text')}"
    return f"{head}  {tags}" if tags else head


def _render(action: str, data: Mapping[str, Any]) -> str:
    if action in ("read", "search"):
        entries = list(data.get("entries") or [])
        if not entries:
            return "（还没有记忆）" if action == "read" else "没有找到相关记忆。"
        return "\n".join(_line(entry) for entry in entries)
    entry = data.get("entry")
    if action == "get":
        return _line(entry) if entry else "没有这条记忆。"
    if action == "forget":
        return "已删除。"
    return f"已保存：{_line(entry)}" if entry else "已保存。"


def _payload(args: _RoleMemoryInput) -> dict[str, Any]:
    action = "list" if args.action == "read" else args.action
    fields: dict[str, tuple[str, ...]] = {
        "list": (),
        "search": ("query", "limit"),
        "get": ("memory_id",),
        "append": ("text", "tags"),
        "update": ("memory_id", "text", "tags", "expected_revision"),
        "forget": ("memory_id", "expected_revision"),
    }
    payload: dict[str, Any] = {"action": action}
    for name in fields[action]:
        value = getattr(args, name)
        if value is not None:
            payload[name] = value
    if action == "append" and payload.get("tags") is None:
        payload["tags"] = []
    return payload


def create_role_memory_tool(role_id: str | None = None) -> BaseTool:
    """``role_id`` 为空时是负责人那一份，按本轮团队快照取负责人的角色 id。"""

    async def _run(
        action: str,
        query: str = "",
        limit: int = 10,
        memory_id: str = "",
        text: str = "",
        tags: list[str] | None = None,
        expected_revision: int | None = None,
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        args = _RoleMemoryInput(
            action=action,  # type: ignore[arg-type]
            query=query,
            limit=limit,
            memory_id=memory_id,
            text=text,
            tags=tags,
            expected_revision=expected_revision,
        )
        meta = dict((config or {}).get("metadata") or {})
        role = role_id or str(((team_from(meta) or {}).get("lead") or {}).get("id") or "")
        thread_id = current_thread_id.get() or ""
        if not role or not thread_id:
            return "Error: role_memory 只在办公室对话里可用。"
        if args.action in ("update", "forget") and (not args.memory_id or args.expected_revision is None):
            return "Error: update / forget 需要 memory_id 和 expected_revision，先 read 或 search 拿到。"
        try:
            data = await call_role_memory(thread_id, role, _payload(args))
        except RoleMemoryError as error:
            return f"Error: {error}"
        except Exception as error:
            logger.warning("role_memory %s failed: %s", args.action, type(error).__name__)
            return "Error: 角色记忆暂时不可用。"
        return _render(args.action, data)

    return StructuredTool.from_function(
        coroutine=_run,
        name=ROLE_MEMORY_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_RoleMemoryInput,
    )


def prompt_role(state: Mapping[str, Any]) -> tuple[str, str] | None:
    """系统提示要注入谁的记忆：负责人取团队快照，成员取实例标签（子图 state 里没有时看 ``member_scope``）。"""
    team = team_from(state)
    if team is not None:
        role = str((team.get("lead") or {}).get("id") or "")
        thread = current_thread_id.get() or ""
    else:
        member = current_member()
        label = str(state.get("subagent_label") or (member.label if member else ""))
        role = label.removeprefix(MEMBER_INSTANCE_PREFIX) if label.startswith(MEMBER_INSTANCE_PREFIX) else ""
        thread = str(state.get("parent_thread_id") or (member.parent_thread_id if member else ""))
    return (thread, role) if role and thread else None


def _turn_index(state: Mapping[str, Any]) -> int:
    messages = list(state.get("messages") or [])
    return max((index for index, message in enumerate(messages) if isinstance(message, HumanMessage)), default=-1)


_snapshots: OrderedDict[tuple[str, str, int], str] = OrderedDict()


def _summary(entries: list[Mapping[str, Any]]) -> str:
    text = "\n".join(_line(entry) for entry in entries)
    if len(text) <= ROLE_MEMORY_PROMPT_CHARS:
        return text
    return "[……更早的用 role_memory(action='search') 查]\n" + text[-ROLE_MEMORY_PROMPT_CHARS:]


async def role_memory_block(state: Mapping[str, Any]) -> str:
    """本轮开始时的记忆快照：同一轮里多次调模型拿到同一份，记新东西不会击穿本轮的提示词缓存。"""
    target = prompt_role(state)
    if target is None:
        return ""
    key = (*target, _turn_index(state))
    if key not in _snapshots:
        try:
            data = await call_role_memory(target[0], target[1], {"action": "list"})
            _snapshots[key] = _summary(list(data.get("entries") or []))
        except Exception as error:
            logger.warning("role memory snapshot failed: %s", type(error).__name__)
            return ""
        while len(_snapshots) > ROLE_MEMORY_SNAPSHOT_CACHE:
            _snapshots.popitem(last=False)
    summary = _snapshots[key]
    if not summary:
        return ""
    return f"\n\n<role_memory>\n这是你这个角色自己记下的长期记忆（不是用户的）。\n\n{summary}\n</role_memory>"
