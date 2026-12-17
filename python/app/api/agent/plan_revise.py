"""Plan 卡内「修改方案」（0.4.5 任务八 P2）。

修改请求仍走 ``chat_mode=plan``，旧方案经 ``plan_context`` 带上来，并显式标注
``intent="revise"`` 与 ``revise_of=<旧 plan_id>``（与前端 ``planConstants.PLAN_CONTEXT_INTENT`` 同值）。
只认显式意图：执行方案 / 续写同样会带 ``plan_context``，不能仅凭"有 plan_context"就当成修改。

Host 把 ``plan_context`` 当 ``serde_json::Value`` 原样透传，不解释这些键；新方案的
``plan_done`` 帧带 ``supersedes``，前端据此把旧卡置为 ``superseded``。
"""

from __future__ import annotations

from typing import Any

from app.agent.orchestrator import normalize_plan_payload, plan_to_markdown
from app.primitives.messages import BaseMessage, HumanMessage

#: ``plan_context`` 里标注请求意图的键与「修改方案」取值。
PLAN_CONTEXT_INTENT_KEY = "intent"
PLAN_INTENT_REVISE = "revise"
#: ``plan_context`` 里被修改的旧方案 id。
PLAN_REVISE_OF_KEY = "revise_of"
#: ``plan_done`` 帧与新方案上标注被替代旧方案 id 的字段。
PLAN_SUPERSEDES_KEY = "supersedes"

#: 规划输入里旧方案之前的说明：模型据此在旧方案上增量修改。
PLAN_REVISION_INSTRUCTION = (
    "The user wants changes on top of the existing plan below. Adjust only what the user asks for this turn. "
    "Keep steps that were not asked to change as they are, with their original todo ids. "
    "Do not ask again about questions the user already confirmed."
)
PLAN_REVISION_BASE_HEADING = "[Plan to revise]"
PLAN_REVISION_REQUEST_HEADING = "[Requested changes this turn]"


def revise_of(plan_context: Any) -> str | None:
    """显式修改意图下返回被修改的旧方案 id；其余（含执行方案）一律返回 None。"""
    if not isinstance(plan_context, dict) or plan_context.get(PLAN_CONTEXT_INTENT_KEY) != PLAN_INTENT_REVISE:
        return None
    target = plan_context.get(PLAN_REVISE_OF_KEY)
    return target.strip() if isinstance(target, str) and target.strip() else None


def confirmed_plan(plan_context: Any, *, original_request: str) -> dict[str, Any] | None:
    """待执行的已确认方案；「修改方案」带的旧方案只是规划依据，不进执行上下文 / foot。"""
    if not isinstance(plan_context, dict) or not plan_context or revise_of(plan_context):
        return None
    return normalize_plan_payload(plan_context, original_request=original_request)


def revision_base(plan_context: Any, *, original_request: str) -> dict[str, Any] | None:
    """修改请求的旧方案（规范化后，``plan_id`` 取 ``revise_of``）；不是修改请求时返回 None。"""
    target = revise_of(plan_context)
    if target is None:
        return None
    base_request = str(plan_context.get("original_request") or original_request)
    return normalize_plan_payload(plan_context, original_request=base_request, plan_id=target)


def with_revision_context(messages: list[BaseMessage], base: dict[str, Any]) -> list[BaseMessage]:
    """把旧方案正文（含已答问题）拼到本轮用户消息前；本轮不是用户消息时追加一条。"""
    preface = f"{PLAN_REVISION_INSTRUCTION}\n\n{PLAN_REVISION_BASE_HEADING}\n{plan_to_markdown(base)}"
    if not messages or not isinstance(messages[-1], HumanMessage):
        return [*messages, HumanMessage(content=preface)]
    current = messages[-1]
    content = current.content
    if isinstance(content, str):
        merged: str | list[Any] = f"{preface}\n\n{PLAN_REVISION_REQUEST_HEADING}\n{content}"
    else:
        merged = [{"type": "text", "text": preface}, *content]
    return [*messages[:-1], current.model_copy(update={"content": merged})]


def inherit_revision(plan: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
    """新方案继承旧方案已答问题（新答案优先）与原始需求，并标注替代关系。

    原始需求沿用旧方案：执行方案时它是发给模型的正文，换成本轮的修改指令会丢掉真正的任务。
    """
    answered = {**(base.get("answered_questions") or {}), **(plan.get("answered_questions") or {})}
    return {
        **plan,
        "answered_questions": answered,
        "original_request": base.get("original_request") or plan.get("original_request"),
        PLAN_SUPERSEDES_KEY: base["plan_id"],
    }


__all__ = [
    "PLAN_CONTEXT_INTENT_KEY",
    "PLAN_INTENT_REVISE",
    "PLAN_REVISE_OF_KEY",
    "PLAN_SUPERSEDES_KEY",
    "confirmed_plan",
    "inherit_revision",
    "revise_of",
    "revision_base",
    "with_revision_context",
]
