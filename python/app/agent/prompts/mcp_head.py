"""本地 MCP 的服务器级索引与使用说明（MCP 设计 §12.3、§12.5）在提示词里的两个落点。

- 周期管线：head 的 ``mcp`` 键（:data:`MCP_HEAD_PROVIDER`）。值是「说明 + 按名称排序的服务器索引」，
  不含时间戳或计数，服务器不变就逐字不变、不重发；原来有、现在没有时写清空；从来没有时不出该键。
  轮内每批工具结果后由 :data:`MCP_TOOL_RESULT_PROVIDER` 重算，变了就写成 reminder（即时生效）。
- 非周期管线（团队负责人等 system 覆盖之外的旧管线）：追加在 system 末尾、所有静态段之后
  （:func:`mcp_system_section`），只在有可用服务器时出现。

宿主不可用或本轮不是 Agent Lite / Complex（三处都走 ``mcp_visible``，与 CLI 的 ``cli_index`` 同口径）时都不出值；索引取数失败时网关沿用上次成功的结果，避免模型误以为服务器全没了。
服务器 ``instructions`` 不进这里（作为 tool_search 结果的附注）。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.prompts.definition_keys import HEAD_MCP
from app.agent.prompts.definition_providers import TOOL_RESULT, HeadProvider
from app.runtime.context import current_thread_id

_SECTION_TITLE = "## External MCP servers"


def _mcp_visible(ctx: Mapping[str, Any]) -> bool:
    from app.agent.services.mcp_adapter import mcp_visible

    return mcp_visible(ctx)


async def mcp_index_value(thread_id: str) -> str:
    """服务器索引文本；宿主不可用、取数失败或没有服务器时为空串。"""
    if not thread_id:
        return ""
    from app.agent.services.mcp_adapter import mcp_gateway
    from app.mcp.index_prompt import server_index_text

    servers = await mcp_gateway().index(thread_id)
    return server_index_text(servers) if servers else ""


async def _head_value(_ctx: Mapping[str, Any]) -> str:
    return await mcp_index_value(str(current_thread_id.get() or ""))


#: head 的 ``mcp`` 键；宿主不可用或不是 Agent 模式时 ``applies`` 为假、本轮不出值（模型看到的保持原样）。
#: ctx 的 ``chat_mode`` / ``focus`` 由 ``prepare_invocation`` 填写；团队与 Task Builder 不走 head。
MCP_HEAD_PROVIDER = HeadProvider(key=HEAD_MCP, compute=_head_value, applies=_mcp_visible)


def _in_turn_applies(ctx: Mapping[str, Any]) -> bool:
    # 没有对话 id 时取值是空串，会被当成「服务器全没了」写清空；轮内宁可不出值。
    # ctx 由 definition_reminder 按 ``mode_metadata_from_state`` 从 state 取。
    return bool(current_thread_id.get()) and _mcp_visible(ctx)


#: 轮内同一个 ``mcp`` 键：每批工具结果后重算，设置页启停 / 删除 / 新增服务器后写成 reminder
#: （网关按宿主 ``catalog_version`` 让索引缓存失效）。值与轮初一致，没变就不写。
MCP_TOOL_RESULT_PROVIDER = HeadProvider(
    key=HEAD_MCP, compute=_head_value, events=frozenset({TOOL_RESULT}), applies=_in_turn_applies
)


async def mcp_system_section(state: Mapping[str, Any], tool_names: Iterable[str]) -> str:
    """非周期管线 system 末尾的 MCP 段；本轮用不了 MCP 或没有可用服务器时为空串。

    用不了指：工具集里没有 ``call_deferred_tool``（子代理、Task Builder），或检索与执行守门会拒绝
    （Chat / Plan / 专注模式、办公室团队）——这时写索引只会让模型去调一个必然被拒的工具。
    """
    from app.agent.services.ability_visibility import mode_metadata_from_state
    from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

    if CALL_DEFERRED_TOOL_NAME not in set(tool_names) or not _mcp_visible(mode_metadata_from_state(state)):
        return ""
    text = await mcp_index_value(str(current_thread_id.get() or ""))
    return f"\n\n{_SECTION_TITLE}\n{text}" if text else ""
