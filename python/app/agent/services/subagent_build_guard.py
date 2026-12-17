"""可写子代理不许跑构建：构建、打包与依赖安装由主 Agent 合并到自己的工作树后统一执行。

2026-10-26 Internal 实测：几个可写子代理在各自的沙箱工作树里同时跑构建，每个工作树各生成
一份 target / node_modules / 安装包，把本机硬盘写满。子代理只改代码、跑轻量检查（pytest、ruff、
vitest、tsc、eslint、cargo fmt），把需要构建验证的命令写进汇报，由主 Agent 合并后自己构建。

在 tool_node 执行前拦截（与 ``gate_context_fork_calls`` 同形）：命中的调用直接回拒绝结果、不执行。
只看 terminal 的 ``command``（execute）与 ``input``（向常驻终端写入）；``script_path`` 执行的脚本
看不到内容，靠提示词约束。
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from app.agent.services.tool_protocol import TERMINAL_TOOL
from app.primitives.messages import ToolMessage
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE

SUBAGENT_BUILD_FORBIDDEN = "subagent_build_forbidden"
#: terminal 里会被执行的文本参数：execute 的命令、write 写进常驻终端的输入。
TERMINAL_COMMAND_FIELDS = ("command", "input")

_JS_RUNNER = r"(?:npm|pnpm|yarn|bun)"
#: 构建 / 编译 / 打包 / 依赖安装命令。只拦会生成大量产物的命令，轻量检查放行。
BUILD_COMMAND_PATTERNS: tuple[str, ...] = (
    # cargo 编译类子命令（含别名 b / c / t / r）；cargo fmt、cargo metadata 放行。
    r"\bcargo(?:\.exe)?\s+(?:\+\S+\s+)?(?:build|b|check|c|clippy|test|t|run|r|bench|doc|install|nextest|tauri)\b",
    # 项目里 cargo 一律经 run-cargo.mjs 调用；只放行 fmt。
    r"run-cargo\.mjs\b(?!\s+fmt\b)",
    rf"\b{_JS_RUNNER}\s+(?:run\s+)?(?:build|bundle|package|dist|release|tauri)\b",
    rf"\b{_JS_RUNNER}\s+run\s+(?:test:rust|test:e2e|check:all|check:release)\b",
    rf"\b{_JS_RUNNER}\s+(?:install|i|ci|add)\b",
    r"\btauri(?:\.cmd)?\s+(?:build|dev|bundle)\b",
    r"\b(?:vite|next|nuxt|webpack|rollup)\s+build\b",
    r"\b(?:pyinstaller|makensis|msbuild|electron-builder)\b",
    r"\bdotnet\s+(?:build|publish|pack)\b",
    r"\bgo\s+(?:build|install)\b",
    r"\b(?:mvn|mvnw|gradle|gradlew)(?:\.cmd|\.bat)?\b",
    r"\bcmake\s+--build\b",
    # 发版、打包与签名脚本（stabledge_desktop/scripts）。
    r"\b(?:release|publish-release|check-bundle|sign-main-before-bundle|package-[\w-]+)\.mjs\b",
)
_BUILD_COMMAND_RE = re.compile("|".join(f"(?:{pattern})" for pattern in BUILD_COMMAND_PATTERNS), re.IGNORECASE)

SUBAGENT_BUILD_FORBIDDEN_MESSAGE = (
    "子代理禁止运行构建、编译、打包或依赖安装命令（命中：{hit}）。多个子代理各自构建会把磁盘写满。"
    "请只改代码并运行轻量检查（pytest、ruff、vitest、tsc、eslint、cargo fmt），"
    "提交改动后在汇报里写明需要构建验证的命令，由主 Agent 合并到自己的工作树后统一构建。"
)


def build_command_hit(tool_name: str, args: Mapping[str, Any]) -> str | None:
    """terminal 调用命中构建命令时返回命中的片段，否则 None。"""
    if tool_name != TERMINAL_TOOL:
        return None
    for field in TERMINAL_COMMAND_FIELDS:
        text = args.get(field)
        if isinstance(text, str) and (match := _BUILD_COMMAND_RE.search(text)):
            return match.group(0).strip()
    return None


def gate_subagent_build_calls(
    calls: list[dict[str, Any]],
    capability: str,
) -> tuple[list[dict[str, Any]], list[tuple[ToolMessage, dict[str, Any]]]]:
    """与 ``tool_execution.gate_tool_calls`` 同形：可写子代理的构建命令直接回拒绝结果，主 Agent 不受影响。"""
    if capability.strip().lower() != SUBAGENT_CAPABILITY_OPERABLE:
        return calls, []
    allowed: list[dict[str, Any]] = []
    denied: list[tuple[ToolMessage, dict[str, Any]]] = []
    for call in calls:
        name = str(call.get("name") or "")
        args = call.get("args") if isinstance(call.get("args"), Mapping) else {}
        hit = build_command_hit(name, args)
        if hit is None:
            allowed.append(call)
            continue
        call_id = str(call.get("id") or "")
        content = json.dumps(
            {"error": {"code": SUBAGENT_BUILD_FORBIDDEN, "message": SUBAGENT_BUILD_FORBIDDEN_MESSAGE.format(hit=hit)}},
            ensure_ascii=False,
        )
        result = {
            "tool_call_id": call_id,
            "tool_name": name,
            "tool_input": args,
            "output": content,
            "success": False,
            "duration_ms": 0,
        }
        denied.append((ToolMessage(content=content, tool_call_id=call_id, name=name), result))
    return allowed, denied
