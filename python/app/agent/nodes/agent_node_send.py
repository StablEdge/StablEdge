"""agent 节点发出一次主请求：写到输出上限的自动续写 / 降档（P-040c）包在重试与截断纠偏外面。

从 agent_node_invoke 拆出；前缀冲突换 epoch、兜底切换仍在 agent_node_invoke，每次发送都经这里。
"""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any

from app.agent.constants import RETRY_SOURCE_AGENT
from app.agent.llm_output_continuation import ContinuationScope, ainvoke_with_output_continuation
from app.agent.llm_truncation_repair import ainvoke_with_truncation_repair

if TYPE_CHECKING:
    from app.agent.nodes.agent_node_invoke import MainCall, MainCallContext


def continuation_scope(ctx: MainCallContext, call: MainCall) -> ContinuationScope:
    """续写 / 降档期间的环境；没给用量归属时按主对话、记在 ``ctx.thread_id`` 下。"""
    usage = ctx.usage
    if usage is None:
        return ContinuationScope(
            config=ctx.config, model_key=call.model_id, usage_thread_id=ctx.thread_id, event_fields=ctx.event_fields
        )
    return ContinuationScope(
        config=ctx.config,
        model_key=call.model_id,
        usage_thread_id=usage.thread_id,
        call_kind=usage.call_kind,
        usage_role=usage.role,
        event_fields=ctx.event_fields,
    )


async def send_main_call(ctx: MainCallContext, call: MainCall) -> Any:
    """发 *call*：每一段照旧瞬时重试、断网轮询与截断纠偏，撞输出上限时续写或降档。"""
    repair = partial(
        ainvoke_with_truncation_repair,
        source=RETRY_SOURCE_AGENT,
        config=ctx.config,
        thread_id=ctx.thread_id,
        model_key=call.model_id,
        structured_exhaustion=ctx.compacted,
        network_wait=True,
        rate_limit=ctx.rate_limit_policy(),
    )
    prepared = call.prepared
    return await ainvoke_with_output_continuation(
        repair, prepared.llm_with_tools, prepared.llm_messages, continuation_scope(ctx, call)
    )
