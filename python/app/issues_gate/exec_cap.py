"""外部任务执行封顶（Q315）的 sidecar 侧：认出工具调用属于哪类执行，先问宿主封顶。

判定全在宿主（``src-tauri/src/issues/exec_cap.rs``，经 ``/secure/issue/exec-gate`` 的类别 action），
这里不推断会话是不是外部任务。问不到（网络错误、超时、非 2xx、回包不认识）一律按拒绝处理
（fail-closed）；连不上、判定超时、任务库忙三种情况文案分开，后两种重试 1 次（:mod:`app.issues_gate.transport`）。这一层只是提前拦、把工具藏起来；真正的闸门在宿主各执行路由（每条都先过
``exec_cap::guard``）。拿不到会话 thread（不在任何会话里）时这里不拦，交给宿主路由按「缺 thread」规则判
（本机有已派出的外部任务时拒绝，没有时短路放行）。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Any, TypeVar

from app.agent.services.tool_protocol import TERMINAL_TOOL, canonical_tool_identity, deferred_target
from app.config import config
from app.issues_gate import transport
from app.issues_gate.constants import (
    CAP_DENIED_HINT,
    CAP_STORE_BUSY_DETAIL,
    CAP_TIMEOUT_DETAIL,
    CAP_UNREACHABLE_DETAIL,
    CAP_WHOLE_TOOL_CATEGORIES,
    EXEC_CAP_CATEGORY_MCP_CALL,
    EXEC_CAP_CATEGORY_ONESHOT,
    EXEC_CAP_CATEGORY_PERSISTENT,
    EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE,
    EXEC_CAP_CATEGORY_SCRIPT_PATH,
    EXEC_CAP_CATEGORY_SKILL_SCRIPT,
    EXEC_CAP_CATEGORY_TERMINAL_WRITE,
    EXEC_GATE_ROUTE,
    EXEC_GATE_TIMEOUT_SECONDS,
    FIELD_ALLOWED,
    FIELD_CODE,
    FIELD_MESSAGE,
    ISSUE_EXEC_CAP_DENIED,
    PLUGIN_WORKSPACE_INVOKE_ACTION,
    TERMINAL_SCRIPT_FIELD,
)
from app.issues_gate.tool_filter import filter_gated_tools
from app.issues_gate.transport_constants import FAILURE_TIMEOUT, ISSUE_GATE_STORE_BUSY
from app.mcp.constants import MCP_TOOL_PREFIX
from app.runtime.context import fs_scope_thread_id
from app.security_proxy.compat import loopback_client
from app.skills.constants import SKILL_ACTION_RUN_SCRIPT
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME
from app.tools.shell_schema import MODE_PERSISTENT, TERMINAL_ACTION_EXECUTE, TERMINAL_ACTION_WRITE

logger = logging.getLogger(__name__)

T = TypeVar("T")

#: 与测试 / skill 工具同名（``skill`` 工具的 ``run_script`` action）。
SKILL_TOOL_NAME = "skill"
TERMINAL_MODE_FIELD = "mode"


def _terminal_category(action: str, args: Mapping[str, Any]) -> str | None:
    if action == TERMINAL_ACTION_WRITE:
        return EXEC_CAP_CATEGORY_TERMINAL_WRITE
    if action != TERMINAL_ACTION_EXECUTE:
        return None
    if str(args.get(TERMINAL_SCRIPT_FIELD) or "").strip():
        return EXEC_CAP_CATEGORY_SCRIPT_PATH
    if str(args.get(TERMINAL_MODE_FIELD) or "") == MODE_PERSISTENT:
        return EXEC_CAP_CATEGORY_PERSISTENT
    return EXEC_CAP_CATEGORY_ONESHOT


def category_for_call(tool_name: str, tool_input: Any) -> str | None:
    """这次调用属于哪类受封顶约束的执行；不属于（文件读写、issue / cicd 通道等）返回 ``None``。"""
    args = tool_input if isinstance(tool_input, Mapping) else {}
    name, action = canonical_tool_identity(tool_name, args)
    target = deferred_target(args) if tool_name == CALL_DEFERRED_TOOL_NAME else None
    if target is not None:
        args = target[1]
    if name in CAP_WHOLE_TOOL_CATEGORIES:
        return CAP_WHOLE_TOOL_CATEGORIES[name]
    if name.startswith(MCP_TOOL_PREFIX):
        return EXEC_CAP_CATEGORY_MCP_CALL
    if name == TERMINAL_TOOL:
        return _terminal_category(action, args)
    if name == SKILL_TOOL_NAME and action == SKILL_ACTION_RUN_SCRIPT:
        return EXEC_CAP_CATEGORY_SKILL_SCRIPT
    if name == PLUGIN_WORKSPACE_TOOL_NAME and action == PLUGIN_WORKSPACE_INVOKE_ACTION:
        return EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE
    return None


def unreachable_message(category: str) -> str:
    return f"{ISSUE_EXEC_CAP_DENIED}: {CAP_UNREACHABLE_DETAIL}（{category}）"


def failure_message(category: str, failure: str | None) -> str:
    """问不到时的拒绝文案：判定超时与连不上分开。"""
    if failure == FAILURE_TIMEOUT:
        return f"{ISSUE_EXEC_CAP_DENIED}: {CAP_TIMEOUT_DETAIL}（{category}）"
    return unreachable_message(category)


def busy_message(category: str) -> str:
    return f"{ISSUE_EXEC_CAP_DENIED}: [{ISSUE_GATE_STORE_BUSY}] {CAP_STORE_BUSY_DETAIL}（{category}）"


async def _post(thread_id: str | None, category: str) -> Any:
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{EXEC_GATE_ROUTE}",
            json={"thread_id": thread_id or None, "action": category},
            timeout=EXEC_GATE_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise RuntimeError(f"HTTP {resp.status_code}")
    return resp.json()


def _verdict(data: Any, category: str) -> str | None:
    if not isinstance(data, dict) or not isinstance(data.get(FIELD_ALLOWED), bool):
        logger.warning("issues exec-cap unrecognized reply code=%s category=%s", ISSUE_EXEC_CAP_DENIED, category)
        return unreachable_message(category)
    if data[FIELD_ALLOWED]:
        return None
    message = str(data.get(FIELD_MESSAGE) or "").strip()
    if message:
        return message
    code = str(data.get(FIELD_CODE) or ISSUE_EXEC_CAP_DENIED)
    return f"{code}: {CAP_DENIED_HINT}（{category}）"


async def check(thread_id: str | None, category: str) -> str | None:
    """返回 ``None`` 表示放行，否则返回给模型看的拒绝文本。sidecar 不缓存，每次都问宿主。"""
    asked = await transport.ask(lambda: _post(thread_id, category), category)
    if asked.failure is not None:
        logger.warning(
            "issues exec-cap unreachable code=%s category=%s failure=%s error=%s",
            ISSUE_EXEC_CAP_DENIED,
            category,
            asked.failure,
            asked.error,
        )
        return failure_message(category, asked.failure)
    if transport.is_busy_reply(asked.reply):
        return busy_message(category)
    return _verdict(asked.reply, category)


async def exec_cap_block(tool_name: str, tool_input: Any) -> str | None:
    """调用层守门：属于受封顶约束的执行且宿主不放行时返回拒绝文本。"""
    category = category_for_call(tool_name, tool_input)
    thread_id = fs_scope_thread_id()
    if category is None or not thread_id:
        return None
    return await check(thread_id, category)


async def filter_exec_cap_tools(tools: Sequence[T]) -> list[T]:
    """列表层只过执行封顶这一道：去掉整个工具都属于被封顶类别的工具（浏览器、联网读取、插件 Worker、
    任务图、MCP）；问不到同样去掉。不在任何会话里时不过滤。

    拼工具列表时两道一起过用 :func:`app.issues_gate.tool_filter.filter_gated_tools`（只问宿主一次）。
    """
    return await filter_gated_tools(tools, indirect=False)
