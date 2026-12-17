"""Tool result budget — prevents oversized tool outputs from consuming the context window."""

from __future__ import annotations

import logging
from collections.abc import Collection

from app.agent.services.nul_text import strip_nul
from app.primitives.messages import ToolMessage

logger = logging.getLogger(__name__)

MAX_SINGLE_TOOL_RESULT_CHARS = 50_000
MAX_TOOL_RESULTS_PER_TURN_CHARS = 200_000
PREVIEW_SIZE_CHARS = 2_000
#: 本批预算裁剪只动比这更长的结果（更短的裁了也省不出空间）。
BUDGET_TRIM_MIN_CHARS = PREVIEW_SIZE_CHARS * 2 + 100


def truncate_tool_result(content: str, tool_name: str = "") -> str:
    """Truncate a single tool result if it exceeds the per-tool limit.

    Preserves a head and tail preview with a truncation marker in between.
    """
    if len(content) <= MAX_SINGLE_TOOL_RESULT_CHARS:
        return content

    removed = len(content) - (PREVIEW_SIZE_CHARS * 2)
    head = content[:PREVIEW_SIZE_CHARS]
    tail = content[-PREVIEW_SIZE_CHARS:]
    label = f" ({tool_name})" if tool_name else ""
    marker = f"\n\n[... {removed:,} characters truncated{label} ...]\n\n"

    logger.info(
        "Truncated tool result%s: %d -> %d chars",
        label,
        len(content),
        len(head) + len(marker) + len(tail),
    )
    return head + marker + tail


def model_visible_overrides(raw: list[ToolMessage], budgeted: list[ToolMessage]) -> dict[str, str]:
    """被单条截断或本批预算裁剪过的结果：``tool_call_id`` → 模型实际看到的正文（转义前）。

    回放拿不到同批其他结果，无法重算预算，所以只把改过的那几条交给前端存下（方案 R1）。
    """
    overrides: dict[str, str] = {}
    for before, after in zip(raw, budgeted, strict=True):
        if isinstance(before.content, str) and isinstance(after.content, str) and before.content != after.content:
            overrides[str(after.tool_call_id)] = after.content
    return overrides


def replayed_tool_text(stored: str, model_content: str | None) -> str:
    """回放用的工具结果正文：优先模型当时看到的那份；旧数据没有时按单条截断规则重算。旧记录里的 NUL 一并剥掉。

    要原样透传的 Skill 结果（Q279）不超过 ``SKILL_MARKER_MAX_BYTES``，远小于单条上限，重算对它是空操作。
    """
    if model_content:
        return strip_nul(model_content)
    return strip_nul(truncate_tool_result(stored))


def enforce_tool_result_budget(
    tool_messages: list[ToolMessage],
    passthrough_ids: Collection[str] = (),
) -> list[ToolMessage]:
    """Apply per-tool and per-turn budget limits to tool result messages.

    Returns a new list with oversized results truncated.  Messages are
    processed largest-first when the aggregate budget is exceeded.
    ``passthrough_ids`` (verbatim Skill results, Q279) are neither truncated nor trimmed;
    they still count toward the batch total so the others give way to them.
    """
    results: list[ToolMessage] = []
    for tm in tool_messages:
        content = tm.content if isinstance(tm.content, str) else str(tm.content)
        if tm.tool_call_id in passthrough_ids:
            results.append(tm)
            continue
        truncated = truncate_tool_result(content)
        if truncated is not content:
            tm = ToolMessage(content=truncated, tool_call_id=tm.tool_call_id)
        results.append(tm)

    total_chars = sum(len(tm.content) for tm in results)
    if total_chars <= MAX_TOOL_RESULTS_PER_TURN_CHARS:
        return results

    indexed = sorted(enumerate(results), key=lambda x: len(x[1].content), reverse=True)
    overshoot = total_chars - MAX_TOOL_RESULTS_PER_TURN_CHARS

    for idx, tm in indexed:
        if overshoot <= 0:
            break
        if tm.tool_call_id in passthrough_ids:
            continue
        content = tm.content if isinstance(tm.content, str) else str(tm.content)
        if len(content) <= BUDGET_TRIM_MIN_CHARS:
            continue

        head_size = PREVIEW_SIZE_CHARS
        tail_size = PREVIEW_SIZE_CHARS
        removed = len(content) - (head_size + tail_size)
        marker = f"\n\n[... {removed:,} characters truncated (budget) ...]\n\n"
        new_content = content[:head_size] + marker + content[-tail_size:]

        saved = len(content) - len(new_content)
        overshoot -= saved
        results[idx] = ToolMessage(content=new_content, tool_call_id=tm.tool_call_id)

    logger.info(
        "Tool result budget enforced: %d messages, %d -> %d total chars",
        len(results),
        total_chars,
        sum(len(tm.content) for tm in results),
    )
    return results
