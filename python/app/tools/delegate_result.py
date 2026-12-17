"""子代理最终答案：取 report_result 汇报、回落末条消息，并按回传主上下文的预算截断。"""

from __future__ import annotations

import logging
from typing import Any

from app.tools.report_tool import REPORT_RESULT_TOOL_NAME, format_report

logger = logging.getLogger(__name__)
MAX_SUBAGENT_RESULT_CHARS = 12_000
SUBAGENT_RESULT_PREVIEW_CHARS = 5_000


def _bound_subagent_result(content: str) -> str:
    """Clamp a subagent's final answer to the main-context return budget.

    Keeps a head/tail preview so a runaway subagent cannot re-pollute the main
    context with the very bloat that delegation was meant to isolate.
    """
    if len(content) <= MAX_SUBAGENT_RESULT_CHARS:
        return content
    head = content[:SUBAGENT_RESULT_PREVIEW_CHARS]
    tail = content[-SUBAGENT_RESULT_PREVIEW_CHARS:]
    removed = len(content) - len(head) - len(tail)
    logger.info(
        "Bounded subagent result: %d -> %d chars (%d removed)",
        len(content),
        len(head) + len(tail),
        removed,
    )
    return (
        f"{head}\n\n[... 子代理输出过长，已截断 {removed:,} 字符；"
        "请要求子代理只返回结构化结论，或缩小子任务范围 ...]\n\n"
        f"{tail}"
    )


def _extract_report_result(messages: list) -> str:
    """从子图消息流提取最后一次 report_result 调用的结构化汇报。

    真相源是 AIMessage 的 tool_calls 入参(结构化),而非"最后一条消息"
    ——后者常是汇报后的寒暄式收尾。未找到调用或入参非法(缺 conclusion)
    返回空串,由调用方走末条消息回落路径。
    """
    for msg in reversed(messages):
        for tool_call in getattr(msg, "tool_calls", None) or []:
            if tool_call.get("name") == REPORT_RESULT_TOOL_NAME:
                return format_report(tool_call.get("args") or {})
    return ""


def final_subagent_answer(messages: list) -> str:
    """取子代理最终答案：优先 report_result，子代理未守协议时回落末条消息，并按回传预算截断。"""
    final_answer: Any = _extract_report_result(messages)
    if not final_answer and messages:
        last_msg = messages[-1]
        final_answer = getattr(last_msg, "content", str(last_msg))
    return _bound_subagent_result(final_answer if isinstance(final_answer, str) else str(final_answer))
