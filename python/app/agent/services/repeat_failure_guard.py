"""拦下本轮内与一次参数错误完全相同的重复调用。

参数错误是确定性的，原样重试必然再失败；模型看到同样的报错又容易再试一次，
形成空转。这里在执行前比对工具名与参数，命中就不执行，回执里带上上次的错误，
并明确要求改参数或换做法。只看 ``TOOL_ARGUMENTS_INVALID``：瞬时错误（网络、超时）
和"规则已刷新、请原样重试"这类可重试拒绝不在此列。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.tool_errors import TOOL_ARGUMENTS_INVALID
from app.primitives.messages import ToolMessage

REPEATED_FAILURE_PREVIOUS_MAX_CHARS = 600
REPEATED_FAILURE_MESSAGE = (
    "Error: 这次调用与本轮前面一次因参数错误失败的调用完全相同（工具和参数都一样），没有再执行。\n"
    "上次的错误：{previous}\n"
    "请先按上面的错误改正参数，或换用其他工具/做法；不要再原样重试。"
)


TURN_TOOL_RESULTS_START_KEY = "turn_tool_results_start"


def turn_tool_results(state: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """本轮的工具结果：可复用子代理续跑时 tool_results 带着上一轮的，起点之前的不算本轮。"""
    results = list(state.get("tool_results") or [])
    return results[int(state.get(TURN_TOOL_RESULTS_START_KEY) or 0) :]


def _signature(tool_name: str, tool_input: Any) -> str:
    return json.dumps([tool_name, tool_input], sort_keys=True, ensure_ascii=False, default=str)


def _failed_signatures(previous_results: Iterable[Mapping[str, Any]]) -> dict[str, str]:
    failed: dict[str, str] = {}
    for result in previous_results:
        if result.get("error_code") != TOOL_ARGUMENTS_INVALID:
            continue
        signature = _signature(str(result.get("tool_name") or ""), result.get("tool_input") or {})
        # 保留第一次的真实报错：被拦下的重复调用也带同一错误码，不能用它的回执覆盖。
        failed.setdefault(signature, str(result.get("output") or ""))
    return failed


def reject_repeated_argument_failures(
    calls: list[dict[str, Any]],
    previous_results: Iterable[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], list[tuple[ToolMessage, dict[str, Any]]]]:
    """返回 (照常执行的调用, 被拦下的重复调用及其结果)。"""
    failed = _failed_signatures(previous_results)
    if not failed:
        return calls, []
    allowed: list[dict[str, Any]] = []
    rejected: list[tuple[ToolMessage, dict[str, Any]]] = []
    for call in calls:
        tool_name = str(call.get("name") or "")
        tool_input = call.get("args") if isinstance(call.get("args"), dict) else {}
        previous = failed.get(_signature(tool_name, tool_input))
        if previous is None:
            allowed.append(call)
            continue
        call_id = str(call.get("id") or "")
        content = REPEATED_FAILURE_MESSAGE.format(previous=previous[:REPEATED_FAILURE_PREVIOUS_MAX_CHARS])
        rejected.append(
            (
                ToolMessage(content=content, tool_call_id=call_id),
                {
                    "tool_call_id": call_id,
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                    "output": content,
                    "success": False,
                    "duration_ms": 0,
                    "error_code": TOOL_ARGUMENTS_INVALID,
                },
            )
        )
    return allowed, rejected
