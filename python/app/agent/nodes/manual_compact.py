"""用户主动压缩：这一轮只压缩上下文，压完就结束，不调用主模型。

请求侧由 ``MessageRequest.compact_only`` 带入、写成 ``AgentState.manual_compact``；
不追加 HumanMessage，入口直进 agent 节点。压缩本身和自动压缩走同一条
``_maybe_compact`` → cache 边界裁决 → ``compact_done`` 事件，前端照常落 summary 段，
所以跨轮生效、cache epoch 推进都与自动压缩一致；这里只负责收尾。
能启动后台任务时（``manual_background_compact``）本轮不改写历史（``compacted=False``），
摘要轮后经 worker 通道送达；启动不了才当轮同步压缩。
"""

from __future__ import annotations

from typing import Any

from app.agent.context.tokens import emit_usage_update, estimate_messages_tokens
from app.agent.nodes.agent_subagent_catalog import worker_event_fields
from app.agent.runtime.constants import REMOVE_ALL_MESSAGES
from app.agent.state import AgentState
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage, RemoveMessage

ROLE_AGENT = "agent"
ROLE_EXECUTOR = "agent/executor"


def is_manual_compact(state: AgentState | dict[str, Any], *, is_subagent: bool, forked: bool) -> bool:
    """只有主对话的主动压缩轮才走这条路；子代理与上下文 Fork 一律按普通轮处理。"""
    return bool(state.get("manual_compact")) and not is_subagent and not forked


async def finish_manual_compact(
    *,
    state: AgentState | dict[str, Any],
    current_messages: list[BaseMessage],
    compacted: bool,
    engine: LLMEngine,
    model_id: str,
    config: RunnableConfig | None,
) -> dict[str, Any]:
    """提交压缩后的消息并发一帧用量，不伪造模型回复。

    用量环靠 ``usage_update`` 更新；没有模型调用就没有真实 usage，这里按压缩后的消息估算，
    并清掉旧锚点，下一轮真实 usage 回来后自然覆盖。
    """
    context_tokens = estimate_messages_tokens(current_messages)
    profile = await engine.get_model_profile(model_id)
    await emit_usage_update(
        context_tokens=context_tokens,
        context_window=int(profile.get("context_window", 200_000)),
        model_key=model_id,
        compacted=compacted,
        role=ROLE_EXECUTOR if state.get("harness") else ROLE_AGENT,
        event_fields=worker_event_fields(state, config),
        config=config,
    )
    update: dict[str, Any] = {
        "iteration": int(state.get("iteration", 0)) + 1,
        "context_token_estimate": context_tokens,
    }
    if compacted:
        update["messages"] = [RemoveMessage(id=REMOVE_ALL_MESSAGES), *current_messages]
        update["last_api_usage"] = {}
        update["last_usage_message_index"] = -1
    return update
