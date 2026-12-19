"""本地 CLI 接进 ``tool_search`` 的转接点：把已登记、可用的 CLI 作为检索条目追加在结果末尾。

CLI 不是可调用的工具：条目只告诉模型「有这个命令、怎么写」，真正运行仍经 terminal 工具、
按用户的 shell 授权档位审批（:data:`CLI_SEARCH_USAGE`）。可见性与 head 的 ``cli_index`` 共用
:func:`app.cli.visibility.cli_visible`；数据复用 ``cli_gateway().index``（按对话缓存，不做轮内刷新）。
宿主不可用、不适用或取数失败时返回空列表，``tool_search`` 的输出与接入前逐字一致。
"""

from __future__ import annotations

import sys
from collections.abc import Mapping
from typing import Any

from app.cli.constants import CLI_ENTRY_KIND, CLI_SEARCH_MAX_RESULTS, TERMINAL_TOOL_NAME
from app.cli.gateway import CliIndexTool, cli_gateway
from app.cli.search import search_cli
from app.cli.visibility import cli_visible
from app.runtime.context import current_thread_id

#: 每条 CLI 条目的用法说明：只经 terminal、按 shell 授权档位审批，不暗示任何免审批途径。
_CLI_SEARCH_USAGE_WINDOWS = (
    f"Local CLI, not a tool: run it with the {TERMINAL_TOOL_NAME} tool using the invocation "
    "(or the path, if the name is not found or an argument contains & | < > ^ %); "
    "it is approved per the user's shell authorization level. "
    # 0.4.7 P3：带本人身份的平台 CLI 的口径（与 cli_head.IDENTITY_CLI_NOTE_ZH 一致，只出 zh-CN）。
    "以用户本人账号登录的平台 CLI：查询直接执行，写操作每次弹确认卡；"
    "外部会话里不可用，也不要尝试；不要读取或打印它的令牌和配置。"
)
#: macOS / Linux（mac 分支）：shim 是 ``#!/bin/sh`` + ``exec``，没有 cmd 的二次解释，参数按 bash / zsh 正常加引号。
_CLI_SEARCH_USAGE_POSIX = (
    f"Local CLI, not a tool: run it with the {TERMINAL_TOOL_NAME} tool using the invocation "
    "(or the path, if the name is not found); quote arguments as you normally would in bash / zsh; "
    "it is approved per the user's shell authorization level. "
    # 0.4.6 合并：本人身份平台 CLI 的口径与平台无关，照 Windows 版带上（逐字同上）。
    "以用户本人账号登录的平台 CLI：查询直接执行，写操作每次弹确认卡；"
    "外部会话里不可用，也不要尝试；不要读取或打印它的令牌和配置。"
)


def _search_usage_for(platform: str) -> str:
    """按平台取用法说明：Windows 是 domode 原文，其余是 POSIX 版。"""
    return _CLI_SEARCH_USAGE_WINDOWS if platform == "win32" else _CLI_SEARCH_USAGE_POSIX


CLI_SEARCH_USAGE = _search_usage_for(sys.platform)
_THREAD_ID_KEY = "thread_id"
_PATH_KEY = "path"


def cli_entry(tool: CliIndexTool) -> dict[str, Any]:
    """检索结果里的一条 CLI：``{name, kind, summary, invocation, [path,] secret_env_names, usage}``。

    ``path`` 只在宿主给了绝对路径时出现（本机路径条目），npx 条目的形状不变。
    """
    entry: dict[str, Any] = {
        "name": tool.name,
        "kind": CLI_ENTRY_KIND,
        "summary": tool.summary,
        "invocation": tool.invocation,
    }
    if tool.path:
        entry[_PATH_KEY] = tool.path
    entry["secret_env_names"] = list(tool.secret_env_names)
    entry["usage"] = CLI_SEARCH_USAGE
    return entry


async def cli_search_entries(query: str, metadata: Mapping[str, Any]) -> list[dict[str, Any]]:
    """``tool_search`` 里追加的 CLI 条目；不可用、不适用、取数失败或没有命中时为空列表。"""
    if not cli_visible(metadata):
        return []
    thread_id = str(metadata.get(_THREAD_ID_KEY) or current_thread_id.get() or "")
    if not thread_id:
        return []
    tools = await cli_gateway().index(thread_id)
    if not tools:
        return []
    return [cli_entry(tool) for tool in search_cli(tools, query, CLI_SEARCH_MAX_RESULTS)]
