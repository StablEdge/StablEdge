"""压缩后的附件：已加载技能与 Harness checkpoint（真相源，摘要不是）。

附件只取决于**当前** state：同步压缩在压缩当时生成；后台压缩的结果只缓存摘要正文，换入时再按
当时的 state 生成（非阻断式上下文压缩设计 §4.4），Complex 推进 todo 后不会注入过期 checkpoint。
"""

from __future__ import annotations

import json
from typing import Any

from app.agent.context.compact_constants import ATTACHMENTS_SEPARATOR, HARNESS_CHECKPOINT_MARKER
from app.agent.context.config import HARNESS_CHECKPOINT_MAX_CHARS
from app.agent.context.skill_attachments import build_skill_attachments
from app.agent.prompts.definition import escape_definition_tags
from app.agent.services.skill_runtime import skill_runtime_payload
from app.primitives.messages import BaseMessage, HumanMessage


def build_harness_checkpoint_message(state: dict[str, Any]) -> HumanMessage | None:
    """Render bounded deterministic recovery state; summaries are not the truth source."""
    if not state.get("harness"):
        return None
    checkpoint = state.get("current_todo_checkpoint")
    if not isinstance(checkpoint, dict):
        return None
    current_todo_id = str(checkpoint.get("todo_id") or "")
    payload = {
        "schema_version": state.get("harness_schema_version", 2),
        "plan_id": state.get("plan_id", ""),
        "current_todo_index": state.get("current_todo_index", 0),
        "checkpoint": checkpoint,
        "execution_todos": (state.get("execution_todos") or {}).get(current_todo_id, []),
        "review_feedback": state.get("review_feedback", ""),
    }
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    if len(text) > HARNESS_CHECKPOINT_MAX_CHARS:
        text = text[:HARNESS_CHECKPOINT_MAX_CHARS] + "…[checkpoint truncated]"
    return HumanMessage(
        content=(
            f"{HARNESS_CHECKPOINT_MARKER}\n"
            "The structured checkpoint below is the source of truth for the current Complex todo. "
            "Continue the same todo without skipping steps; after the self-check, call complete_current_todo.\n"
            f"{text}"
        )
    )


def attachments_text(attachments: list[BaseMessage]) -> str:
    """各附件正文用空行拼成一段，并转义分段标签（技能正文可能恰好写着这些标签）。

    发给模型的附件消息与 ``compact_done`` 的 ``attachments_text`` 都取自这里，前端下一轮把它原样
    重建成一条用户消息，两端逐字节一致（非阻断式上下文压缩设计 §4.6）。
    """
    parts = [msg.content if isinstance(msg.content, str) else str(msg.content) for msg in attachments]
    return escape_definition_tags(ATTACHMENTS_SEPARATOR.join(part for part in parts if part))


def post_compact_attachments(state: dict[str, Any], skill_registry: Any) -> list[BaseMessage]:
    """按 state 生成摘要之后的附件：技能重注入 + Harness checkpoint，合成至多一条用户消息。

    技能正文的真源是这里（``invoked_skills``）；补发 head 的 skills 键只描述路径激活但未加载的技能与
    allowed_tools，两者不重叠（``definition_reissue._current_head``）。
    """
    parts: list[BaseMessage] = build_skill_attachments(
        state.get("active_skills", []),
        skill_registry,
        invoked_skills=state.get("invoked_skills"),
    )
    harness_checkpoint = build_harness_checkpoint_message(state)
    if harness_checkpoint is not None:
        parts.append(harness_checkpoint)
    text = attachments_text(parts)
    return [HumanMessage(content=text)] if text else []


def skill_runtime_state(state: dict[str, Any]) -> list[dict[str, object]]:
    """``compact_done`` 的 ``skill_runtime_state``：与附件同一时刻的技能运行态。"""
    return skill_runtime_payload(state.get("invoked_skills"))
