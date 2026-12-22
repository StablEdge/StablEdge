"""本地 CLI 索引在 head 里的落点：``cli_index`` 键（:data:`CLI_INDEX_HEAD_PROVIDER`）。

值是「说明 + 按名称排序的可用 CLI」，不含时间戳或计数，登记不变就逐字不变、不重发；原来有、
现在没有时写清空；从来没有时不出该键。名单来自宿主 ``/secure/cli/index``（与能力页「已装载」同一个
筛选函数）。

- 调用一律经 terminal 工具、按 shell 授权档位审批；说明里不暗示任何免审批的途径；
- 登记了密钥环境变量名的，写出变量名并提示用 secret_env 注入（值从不进上下文）；
- npx 条目写出 invocation（``npx --yes [--ignore-scripts] <spec>``），首次调用会按需下载；
- 本机路径条目另写出登记的绝对路径：按名字调用靠 ``runtime/cli-bin`` 里的 ``.cmd`` shim，参数里有 cmd 会再解释的
  字符时会被改写，模型需要一个不经 shim 的写法；路径放在每行最后，超长时先被截掉的是它；
- 合计超过 :data:`CLI_INDEX_MAX_CHARS` 时截掉末尾条目并注明省略了几个。

macOS / Linux（mac 分支）：shim 是无扩展名的 ``#!/bin/sh`` + ``exec``（宿主 ``cli/shim_macos.rs``），参数原样透传，
没有 cmd 的二次解释；说明改用 :data:`_CLI_USAGE_NOTE_POSIX`（按 bash / zsh 正常加引号）。Windows 文案
:data:`_CLI_USAGE_NOTE_WINDOWS` 与 domode 逐字一致。按 ``sys.platform`` 在导入时定稿，进程内不变，head 不会因此重发。

宿主不可用（端口为 0）或本轮不是 Agent 模式（与 tool_search 的 CLI 条目共用
:func:`app.cli.visibility.cli_visible`）时 ``applies`` 为假、本轮不出值；取数失败时网关沿用上次成功的结果，
都没有时取值为空串（从未出过该键时不写任何东西），绝不让这一轮失败。
"""

from __future__ import annotations

import sys
from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.prompts.definition_keys import HEAD_CLI_INDEX
from app.agent.prompts.definition_providers import HeadProvider
from app.cli.constants import (
    CLI_INDEX_ELLIPSIS,
    CLI_INDEX_LINE_MAX_CHARS,
    CLI_INDEX_MAX_CHARS,
    NPX_INVOCATION_PREFIX,
    SECRET_ENV_TOOL_NAME,
    TERMINAL_TOOL_NAME,
)
from app.cli.gateway import CliIndexTool, cli_gateway
from app.cli.visibility import cli_visible
from app.runtime.context import current_thread_id

#: 0.4.7 P3（方案 §3.3 / §6.2）：带本人身份的平台 CLI 的真实审批口径（只出 zh-CN；cli_adapter 的检索说明共用）。
IDENTITY_CLI_NOTE_ZH = (
    "以用户本人账号登录的平台 CLI（办公 IM、审批、代码托管等）：本机对话里查询类命令直接执行，"
    "写操作（发消息、审批、改工单、非 GET 的 api 调用等）每次都会弹确认卡，不要加 --yes / -y 跳过 CLI 自己的确认；"
    "外部会话（IM 渠道、远程控制、外部任务）里这些 CLI 不可用，也不要尝试；不要读、打印或转发 CLI 的令牌和配置文件。"
)
_CLI_USAGE_NOTE_WINDOWS = (
    "These are the local command-line tools the user registered on this computer. "
    f"Run them only through the {TERMINAL_TOOL_NAME} tool, using the invocation shown; "
    "every command goes through the user's shell authorization level and may need approval, "
    "exactly like any other terminal command. "
    f"Where secret env names are listed, inject them with {TERMINAL_TOOL_NAME}'s secret_env parameter "
    f"(manage them with the {SECRET_ENV_TOOL_NAME} tool); never ask for or print their values. "
    "npx entries download the pinned package on first use. "
    "If a name is not found, or an argument contains characters cmd treats specially (& | < > ^ %), "
    "run the listed path instead. "
    "When a task involves a service or platform, check this list first; "
    "tool_search keywords also find these CLIs. "
    f"{IDENTITY_CLI_NOTE_ZH}"
)
#: macOS / Linux（mac 分支）：按名字调用经 ``#!/bin/sh`` shim 的 ``exec``，参数不会被再解释一次。
_CLI_USAGE_NOTE_POSIX = (
    "These are the local command-line tools the user registered on this computer. "
    f"Run them only through the {TERMINAL_TOOL_NAME} tool, using the invocation shown; "
    "every command goes through the user's shell authorization level and may need approval, "
    "exactly like any other terminal command. "
    f"Where secret env names are listed, inject them with {TERMINAL_TOOL_NAME}'s secret_env parameter "
    f"(manage them with the {SECRET_ENV_TOOL_NAME} tool); never ask for or print their values. "
    "npx entries download the pinned package on first use. "
    "If a name is not found, run the listed path instead (quote it if it contains spaces). "
    "Arguments reach the tool unchanged; quote them as you normally would in bash / zsh. "
    "When a task involves a service or platform, check this list first; "
    "tool_search keywords also find these CLIs. "
    f"{IDENTITY_CLI_NOTE_ZH}"
)


def _usage_note_for(platform: str) -> str:
    """按平台取说明：Windows 是 domode 原文，其余是 POSIX 版。"""
    return _CLI_USAGE_NOTE_WINDOWS if platform == "win32" else _CLI_USAGE_NOTE_POSIX


CLI_USAGE_NOTE = _usage_note_for(sys.platform)
_SEPARATOR = ": "
_RUN_LABEL = "run `{invocation}`"
_ENV_LABEL = "secret env: {names}"
_PATH_LABEL = "path `{path}`"
_PART_SEPARATOR = "; "
_OMITTED = "- ({count} more not shown)"


def _clip(text: str) -> str:
    flat = " ".join(text.split())
    if len(flat) <= CLI_INDEX_LINE_MAX_CHARS:
        return flat
    return flat[: CLI_INDEX_LINE_MAX_CHARS - len(CLI_INDEX_ELLIPSIS)] + CLI_INDEX_ELLIPSIS


def _line(tool: CliIndexTool) -> str:
    parts: list[str] = []
    if tool.summary:
        parts.append(tool.summary)
    # 普通条目的 invocation 就是可执行文件名，与名字相同时不重复写；npx 条目总写出完整调用。
    if tool.invocation.startswith(NPX_INVOCATION_PREFIX) or tool.invocation != tool.name:
        parts.append(_RUN_LABEL.format(invocation=tool.invocation))
    if tool.secret_env_names:
        parts.append(_ENV_LABEL.format(names=", ".join(tool.secret_env_names)))
    if tool.path and tool.path != tool.invocation:
        parts.append(_PATH_LABEL.format(path=tool.path))
    body = _PART_SEPARATOR.join(parts)
    return _clip(f"- {tool.name}{_SEPARATOR}{body}" if body else f"- {tool.name}")


def cli_index_text(tools: Iterable[CliIndexTool]) -> str:
    """有可用 CLI 时返回「说明 + 索引」；没有时为空串。按名称排序，同名只留第一条。"""
    rows: list[str] = []
    seen: set[str] = set()
    for tool in sorted(tools, key=lambda t: t.name):
        if tool.name not in seen:
            seen.add(tool.name)
            rows.append(_line(tool))
    if not rows:
        return ""
    budget = CLI_INDEX_MAX_CHARS - len(CLI_USAGE_NOTE) - 1
    kept: list[str] = []
    used = 0
    for index, row in enumerate(rows):
        remaining = len(rows) - index - 1
        reserve = len(_OMITTED.format(count=len(rows))) + 1 if remaining else 0
        if used + len(row) + 1 + reserve > budget:
            break
        kept.append(row)
        used += len(row) + 1
    omitted = len(rows) - len(kept)
    if omitted:
        kept.append(_OMITTED.format(count=omitted))
    return "\n".join([CLI_USAGE_NOTE, *kept])


async def cli_index_value(thread_id: str) -> str:
    """索引文本；宿主不可用、取数失败或没有可用 CLI 时为空串。"""
    if not thread_id:
        return ""
    tools = await cli_gateway().index(thread_id)
    return cli_index_text(tools) if tools else ""


async def _head_value(_ctx: Mapping[str, Any]) -> str:
    try:
        return await cli_index_value(str(current_thread_id.get() or ""))
    except Exception:  # noqa: BLE001 - 索引只是提示，任何意外都不能让这一轮失败
        return ""


#: head 的 ``cli_index`` 键；宿主不可用或不是 Agent 模式时 ``applies`` 为假、本轮不出值（模型看到的保持原样）。
#: ctx 的 ``chat_mode`` 由 ``prepare_invocation`` 填写；团队与 Task Builder 不走 head。
CLI_INDEX_HEAD_PROVIDER = HeadProvider(key=HEAD_CLI_INDEX, compute=_head_value, applies=cli_visible)
