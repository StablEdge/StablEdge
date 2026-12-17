"""``tool_use`` / ``tool_result`` 配对预检（Anthropic Messages 协议）。

Anthropic 对会话历史的硬性规则（2026-09-10 日志中两条上游 400 原文）：

  * ``Each tool_use block must have a corresponding tool_result block in the
    next message``
  * ``Each tool_result block must have a corresponding tool_use block in the
    previous message``

这类错误此前只能在上游返回 400 后才暴露；流式场景下 HTTP 已经是 200，只能
以 SSE error 帧透传，客户端很难区分"我的请求体坏了"与"供应商挂了"。本模块
在调用供应商之前做同样的检查，命中时抛 ``INVALID_TOOL_HISTORY``（HTTP 400），
并在 ``upstream_error`` 里给出出错的消息下标与孤儿 ``tool_use_id``，方便客户端
定位是哪一轮历史被截断 / 拼接错了。

刻意保守：
  * 只检查 ``content`` 为块列表的消息；字符串 content 直接跳过
  * 最后一条 assistant 消息若带 ``tool_use`` 且后面没有消息，不判错（由上游决定）
  * 不改写请求，只报错
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

_ROLE_ASSISTANT = "assistant"
_ROLE_USER = "user"
_BLOCK_TOOL_USE = "tool_use"
_BLOCK_TOOL_RESULT = "tool_result"
_MAX_IDS_IN_MESSAGE = 5


def _block_ids(message: dict[str, Any], block_type: str, id_key: str) -> list[str]:
    content = message.get("content")
    if not isinstance(content, list):
        return []
    ids: list[str] = []
    for block in content:
        if not isinstance(block, dict) or block.get("type") != block_type:
            continue
        raw = block.get(id_key)
        if isinstance(raw, str) and raw:
            ids.append(raw)
    return ids


def find_tool_history_violations(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """返回配对破损列表（空列表表示合法）。

    每个元素形如 ``{"kind": "orphan_tool_use" | "orphan_tool_result",
    "message_index": int, "tool_use_ids": [...]}``。
    """
    violations: list[dict[str, Any]] = []
    for index, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        role = message.get("role")
        if role == _ROLE_ASSISTANT:
            tool_use_ids = _block_ids(message, _BLOCK_TOOL_USE, "id")
            if not tool_use_ids or index + 1 >= len(messages):
                continue
            next_message = messages[index + 1]
            answered = (
                set(_block_ids(next_message, _BLOCK_TOOL_RESULT, "tool_use_id"))
                if isinstance(next_message, dict)
                else set()
            )
            missing = [tool_id for tool_id in tool_use_ids if tool_id not in answered]
            if missing:
                violations.append(
                    {
                        "kind": "orphan_tool_use",
                        "message_index": index,
                        "tool_use_ids": missing,
                    }
                )
        elif role == _ROLE_USER:
            result_ids = _block_ids(message, _BLOCK_TOOL_RESULT, "tool_use_id")
            if not result_ids:
                continue
            previous = messages[index - 1] if index > 0 else None
            available = (
                set(_block_ids(previous, _BLOCK_TOOL_USE, "id"))
                if isinstance(previous, dict) and previous.get("role") == _ROLE_ASSISTANT
                else set()
            )
            orphan = [tool_id for tool_id in result_ids if tool_id not in available]
            if orphan:
                violations.append(
                    {
                        "kind": "orphan_tool_result",
                        "message_index": index,
                        "tool_use_ids": orphan,
                    }
                )
    return violations


def validate_tool_history(messages: list[dict[str, Any]]) -> None:
    """校验配对；破损时抛 ``ValidationException(INVALID_TOOL_HISTORY, 400)``。"""
    violations = find_tool_history_violations(messages)
    if not violations:
        return
    first = violations[0]
    ids = ", ".join(first["tool_use_ids"][:_MAX_IDS_IN_MESSAGE])
    if first["kind"] == "orphan_tool_use":
        summary = (
            f"messages.{first['message_index']}: tool_use ids were found without "
            f"tool_result blocks immediately after: {ids}. Each tool_use block must "
            "have a corresponding tool_result block in the next message."
        )
    else:
        summary = (
            f"messages.{first['message_index']}: unexpected tool_use_id found in "
            f"tool_result blocks: {ids}. Each tool_result block must have a "
            "corresponding tool_use block in the previous message."
        )
    exc = ValidationException(
        f"invalid tool history (rejected locally before any provider call): {summary}",
        code=ErrorCodeEnum.INVALID_TOOL_HISTORY,
        status_code=400,
    )
    exc.upstream_error = {
        "category": "local_precheck",
        "violations": violations[:20],
        "violation_count": len(violations),
    }
    raise exc
