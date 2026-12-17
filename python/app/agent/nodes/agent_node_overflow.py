"""agent 节点外层：上下文真超长时压缩后重跑一次节点（规则见 ``context/overflow_compact``）。

agent_node 已到行数上限，不在里面改：graph 用 ``make_overflow_agent_node`` 建节点，它在 ``make_agent_node`` 外面包这一层。
"""

import logging
from collections.abc import Awaitable, Callable
from typing import Any, Optional

from app.agent.context.compact import COMPACT_PAYLOAD_REASON, CUSTOM_EVENT_COMPACT_FAILED
from app.agent.context.overflow_compact import (
    OverflowCompactFailed,
    OverflowCompactRequested,
    overflow_scope,
    with_overflow_plan,
    without_compaction,
)
from app.agent.nodes.agent_node import make_agent_node
from app.agent.nodes.agent_node_background_compact import cancel_background_compact
from app.agent.nodes.agent_node_support import _emit_compact_event
from app.agent.nodes.agent_subagent_catalog import worker_event_fields
from app.primitives.config import RunnableConfig

logger = logging.getLogger(__name__)

AgentNode = Callable[..., Awaitable[dict]]


def make_overflow_agent_node(*args: Any, **kwargs: Any) -> AgentNode:
    """``make_agent_node`` 加超长压缩重跑这一层；参数原样转交。"""
    return with_overflow_compact(make_agent_node(*args, **kwargs))


def with_overflow_compact(node: AgentNode) -> AgentNode:
    """第一次调用撞上超长（``OverflowCompactRequested``）时，带压缩计划重跑一次。

    重跑里压缩失败（``OverflowCompactFailed``）时记告警、发压缩失败事件，再用原 state 带「不压缩」计划跑一次，
    让超长照常落到兜底切换；重跑里再超长同样交给兜底切换（账上已有这个模型）。
    """

    # 不能加 postponed annotations：LangGraph 只按 `Optional[RunnableConfig]` 注入 config（见 test_node_config_annotations）。
    async def agent_node(
        state: Any,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict:
        with overflow_scope():
            try:
                return await node(state, config)
            except OverflowCompactRequested as request:
                plan = request.plan
            logger.info("retrying agent node after compacting %s to %d tokens", plan.model_id, plan.context_window)
            # 同步压缩会改写历史；还在跑的后台压缩结果作废，别等它换入。
            cancel_background_compact(state, config)
            try:
                return await node(with_overflow_plan(state, plan), config)
            except OverflowCompactFailed as failed:
                reason = failed.reason
            logger.warning(
                "overflow compaction failed for %s (%s); falling back to model failover", plan.model_id, reason
            )
            # 压缩开始帧已经发出：补一帧失败，前端收起「正在压缩」卡片。
            await _emit_compact_event(
                CUSTOM_EVENT_COMPACT_FAILED,
                {COMPACT_PAYLOAD_REASON: reason, **worker_event_fields(state, config)},
                config,
            )
            return await node(with_overflow_plan(state, without_compaction(plan)), config)

    return agent_node
