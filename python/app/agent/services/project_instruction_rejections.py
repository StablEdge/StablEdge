"""项目指令预检拦下工具调用时的回执：拒绝结果的形状、刷新提示的文案与新规则全文的挂载位置。

预检（`project_instruction_preflight`）只决定拦不拦、拦哪些；回执怎么写放在这里，两边各自保持在
单一职责内。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.project_instruction_delivery import REFRESHED_RULES_TAG, refreshed_rules_block
from app.primitives.messages import ToolMessage

PROJECT_INSTRUCTIONS_REFRESH_REQUIRED = "PROJECT_INSTRUCTIONS_REFRESH_REQUIRED"
PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED = "PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED"

Rejection = tuple[ToolMessage, dict[str, Any]]

_REFRESH_DETAIL = (
    f"目标路径适用的项目指令已刷新，全文见本批第一条被预检拦下的结果末尾的 <{REFRESHED_RULES_TAG}>；"
    "受新规则管辖目录里的写操作和命令未执行，同批读操作已照常执行。"
    "无需另行读取 AGENTS.md；请遵守新规则后使用原参数重新调用。retryable=true"
)
_REFRESH_RETRY_INSTRUCTION = (
    f"新规则全文在 <{REFRESHED_RULES_TAG}> 里，无需另行读取 AGENTS.md；"
    "请遵守新规则后使用原参数重新调用，不要自动重放写操作。"
)


def rejected_calls(
    calls: list[dict[str, Any]],
    *,
    code: str,
    detail: str,
    retryable: bool = False,
    retry_instruction: str = "",
) -> list[Rejection]:
    rejected = []
    content = f"{code}: {detail}"
    for call in calls:
        call_id = str(call.get("id") or "")
        tool_name = str(call.get("name") or "")
        tool_input = call.get("args") if isinstance(call.get("args"), dict) else {}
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
                    "error_code": code,
                    "retryable": retryable,
                    "retry_instruction": retry_instruction,
                },
            )
        )
    return rejected


def failed_rejections(calls: list[dict[str, Any]], failed: dict[int, str]) -> list[Rejection]:
    return [
        rejection
        for index in sorted(failed)
        for rejection in rejected_calls(
            [calls[index]], code=PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED, detail=failed[index]
        )
    ]


def refresh_rejections(
    calls: list[dict[str, Any]],
    surviving: list[dict[str, Any]],
    failed: list[Rejection],
    rules: str,
) -> list[Rejection]:
    """规则刷新时整批的回执：未失败的调用要求按新规则重调，与失败回执按调用顺序合并。"""
    refresh = rejected_calls(
        surviving,
        code=PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
        detail=_REFRESH_DETAIL,
        retryable=True,
        retry_instruction=_REFRESH_RETRY_INSTRUCTION,
    )
    # 规则全文挂在按调用顺序排第一的拦截结果上，与 tool_node 的结果排序一致。
    position = {str(call.get("id") or ""): index for index, call in enumerate(calls)}
    combined = sorted(
        refresh + failed,
        key=lambda item: position.get(str(item[1].get("tool_call_id") or ""), len(position)),
    )
    return _with_refreshed_rules(combined, rules)


def _with_refreshed_rules(rejected: list[Rejection], rules: str) -> list[Rejection]:
    """新规则写进第一条预检拦截结果：system 周期内不变，规则随工具结果留在历史里。"""
    text = rules.strip()
    if not text or not rejected:
        return rejected
    message, result = rejected[0]
    content = f"{message.content}\n\n{refreshed_rules_block(text)}"
    first = (
        message.model_copy(update={"content": content}),
        {**result, "output": content},
    )
    return [first, *rejected[1:]]
