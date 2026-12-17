"""``tool_search`` 里的本地 MCP 条目（设计 §12.4）：``select:mcp__…`` 取完整定义，其余关键词走宿主检索，
``server:<名>`` 前缀只搜一个服务器。

宿主不可用或本轮模式不适用时不追加任何条目，输出与接入前逐字一致。调用与审批见 ``mcp_adapter``。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.mcp_adapter import mcp_gateway, mcp_thread_id, mcp_visible
from app.mcp.catalog_format import definition_entries, search_entries
from app.mcp.constants import KIND_BUILTIN, KIND_FIELD, SERVER_QUERY_PREFIX
from app.mcp.naming import is_mcp_tool_name

_SELECT_PREFIX = "select:"
_SELECT_SPLIT = ","


def _select_names(query: str) -> list[str] | None:
    text = query.strip()
    if not text.lower().startswith(_SELECT_PREFIX):
        return None
    names = (name.strip() for part in text[len(_SELECT_PREFIX) :].split(_SELECT_SPLIT) for name in part.split())
    return [name for name in dict.fromkeys(names) if is_mcp_tool_name(name)]


def _server_filter(query: str) -> tuple[str, str]:
    text = query.strip()
    if not text.lower().startswith(SERVER_QUERY_PREFIX):
        return "", text
    server, _, rest = text[len(SERVER_QUERY_PREFIX) :].strip().partition(" ")
    return server.strip(), rest.strip()


async def mcp_search_entries(query: str, metadata: Mapping[str, Any]) -> list[dict[str, Any]]:
    """``tool_search`` 里追加的 MCP 条目；不可用、不适用或没有结果时为空列表。"""
    if not mcp_visible(metadata):
        return []
    thread_id = mcp_thread_id(metadata)
    names = _select_names(query)
    if names is not None:
        return definition_entries(await mcp_gateway().describe(thread_id, names)) if names else []
    server, text = _server_filter(query)
    if not text and not server:
        return []
    return search_entries(await mcp_gateway().search(thread_id, text, server))


def is_server_query(query: str, metadata: Mapping[str, Any]) -> bool:
    """``server:<名>`` 检索只搜 MCP，不再按关键词匹配内置工具；MCP 不可用时照旧按关键词检索。"""
    return query.strip().lower().startswith(SERVER_QUERY_PREFIX) and mcp_visible(metadata)


def with_builtin_kind(builtin: list[dict[str, Any]], mcp: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """有 MCP 条目时给内置条目标 ``kind=builtin`` 以便区分；没有时原样返回，输出与接入前逐字一致。"""
    if not mcp:
        return builtin
    return [{**entry, KIND_FIELD: KIND_BUILTIN} for entry in builtin]
