"""压缩成功后主模型故障的恢复 payload 与状态提交。"""

from __future__ import annotations

from typing import Any

from app.agent.context.tokens import estimate_messages_tokens
from app.agent.llm_retry import LLMRetryExhausted
from app.agent.model_failover import failover_attempts
from app.agent.runtime.constants import REMOVE_ALL_MESSAGES
from app.primitives.messages import RemoveMessage

#: 兜底模型都试过仍失败。
FALLBACK_REASON_EXHAUSTED = "fallback_models_exhausted"
#: 没有可用的兜底候选（链为空且可用清单取不到 / 已全部试过）。
FALLBACK_REASON_NO_CANDIDATE = "no_fallback_candidate"


def recoverable_failure_payload(
    exc: LLMRetryExhausted,
    *,
    thread_id: str,
    model_key: str,
) -> dict[str, Any]:
    """构造仅含安全展示错误的 recoverable_model_failure payload。

    ``fallback_attempted`` 如实反映本次是否已尝试过兜底模型（见 ``model_failover``）。
    """
    fallback_models = failover_attempts(exc)
    return {
        "thread_id": thread_id,
        "model_key": model_key,
        "source": exc.source,
        "compacted": True,
        "error": {
            "type": exc.error_type,
            "message": f"模型服务暂时不可用（{exc.error_type}）",
            "retryable": True,
        },
        "recommended_actions": ["retry_original", "continue_with_selected_model"],
        "fallback_attempted": bool(fallback_models),
        "fallback_models": fallback_models,
        "fallback_reason": FALLBACK_REASON_EXHAUSTED if fallback_models else FALLBACK_REASON_NO_CANDIDATE,
    }


def build_recoverable_compact_update(
    current_messages: list,
    iteration: int,
) -> dict[str, Any]:
    """只提交 authoritative handoff，不伪造模型回复。"""
    return {
        "messages": [RemoveMessage(id=REMOVE_ALL_MESSAGES), *current_messages],
        "iteration": iteration + 1,
        "last_api_usage": {},
        "last_usage_message_index": -1,
        "context_token_estimate": estimate_messages_tokens(current_messages),
        "recoverable_model_failure": True,
    }
