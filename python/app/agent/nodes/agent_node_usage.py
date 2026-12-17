"""主请求回复后的用量阶段：校准字符估算、发布 ``usage_update`` 并落用量日志。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.context.config import DEFAULT_CONTEXT_WINDOW
from app.agent.context.token_calibration import record_calibration
from app.agent.context.tokens import (
    context_tokens_from_usage,
    emit_usage_update,
    token_count_with_estimation,
)
from app.agent.context.usage_log import CALL_KIND_AGENT, CALL_KIND_EXECUTOR, record_call_usage
from app.agent.nodes.agent_subagent_catalog import worker_event_fields
from app.agent.state import AgentState
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig

#: ``usage_update.role``：子代理的主请求（主对话的两种角色与 ``CALL_KIND_AGENT`` / ``CALL_KIND_EXECUTOR`` 同值）。
USAGE_ROLE_SUBAGENT = "subagent"


@dataclass(frozen=True, slots=True)
class UsageLabels:
    """一次主请求的用量归属：用量日志写哪个线程、算哪类调用，``usage_update`` 带什么 role。"""

    thread_id: str
    call_kind: str
    role: str


def usage_labels(state: Mapping[str, Any], subagent: Mapping[str, str], effective_thread_id: str) -> UsageLabels:
    """主请求与它的续写段（P-040c）共用的用量归属。"""
    call_kind = CALL_KIND_EXECUTOR if state.get("harness") else CALL_KIND_AGENT
    is_subagent = bool(subagent.get("instance_thread_id") or subagent.get("worker_id"))
    return UsageLabels(
        thread_id=effective_thread_id,
        call_kind=call_kind,
        role=USAGE_ROLE_SUBAGENT if is_subagent else call_kind,
    )


async def _finalize_agent_usage(
    *,
    update: dict,
    state: AgentState,
    current_messages: list,
    response: Any,
    engine: LLMEngine,
    model_id: str,
    compacted: bool,
    effective_thread_id: str,
    subagent: dict[str, str],
    config: RunnableConfig | None,
) -> None:
    """Publish and persist token usage using the canonical context anchor.

    先用本次与上次主请求的真实用量更新校准比例（``token_calibration``）：只有主请求走这里，摘要请求不参与。
    """
    ratio = record_calibration(
        update,
        state,
        current_messages,
        model_id=model_id,
        compacted=compacted,
        namespace=effective_thread_id,
    )
    if update.get("last_api_usage"):
        anchor_usage = update["last_api_usage"]
        anchor_idx = update.get("last_usage_message_index", -1)
    elif not compacted:
        anchor_usage = state.get("last_api_usage") or {}
        anchor_idx = state.get("last_usage_message_index", -1)
    else:
        anchor_usage, anchor_idx = {}, -1

    context_tokens = token_count_with_estimation(
        [*current_messages, response],
        anchor_usage,
        anchor_idx,
        ratio,
    )
    profile = await engine.get_model_profile(model_id)
    context_window = profile.get("context_window", DEFAULT_CONTEXT_WINDOW)
    labels = usage_labels(state, subagent, effective_thread_id)
    await emit_usage_update(
        context_tokens=context_tokens,
        context_window=context_window,
        model_key=model_id,
        compacted=compacted,
        call_tokens=context_tokens_from_usage(update.get("last_api_usage")),
        role=labels.role,
        event_fields=worker_event_fields(state, config),
        config=config,
    )
    record_call_usage(
        thread_id=labels.thread_id,
        turn=state.get("iteration", 0),
        model_key=model_id,
        usage=update.get("last_api_usage"),
        context_window=context_window,
        call_kind=labels.call_kind,
    )
