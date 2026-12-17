"""跨对话插话的送达：另一条对话的 Agent 用 ``conversation(delivery="steer")`` 发来的信，在
``background_inbox`` 检查点（工具 → 思考之间）注入当前轮。

来信不是用户说的话：消息与普通来信轮同形——没有 body、不带 ``from=user``，foot 的 ``peer_message``
写 ``PEER_FOOT_GUIDE`` 加 Host 渲染好的 ``<peer-message>``（已转义伪造标签）。注入后按轮中送达外发
``midround_delivery_applied``（``system_origin=peer_message``，``delivery_id`` 是 Host 的认领 id）：
前端落一条来信段，Host 转发时据此把这批信结算为已送达。

团队、无人值守与远端渠道的轮次不接（``steer_accepted``）：信留在收件箱，流收尾时丢弃，Host 结算
时放回队列，按普通来信轮送达。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Optional

from app.agent import user_steer
from app.agent.nodes.midround_delivery import announce, build_peer_delivery
from app.agent.nodes.system_message import system_message
from app.agent.nodes.user_steer_inbox import steer_accepted
from app.agent.prompts.definition_keys import FOOT_PEER_MESSAGE
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage
from app.runtime.context import current_stream_id, current_thread_id

logger = logging.getLogger(__name__)

#: 多封信展示正文之间的分隔；与前端 ``PEER_BODY_SEPARATOR`` 一致（来信轮的 displayContent 同样拼）。
PEER_BODY_SEPARATOR = "\n\n---\n\n"
_BODY_KEY = "body"


def display_content(peer_messages: tuple[Mapping[str, Any], ...]) -> str:
    """界面展示原文：信件正文，与普通来信轮的 ``displayContent`` 同口径。"""
    bodies = [str(view.get(_BODY_KEY) or "") for view in peer_messages]
    return PEER_BODY_SEPARATOR.join(body for body in bodies if body) or " "


# config 注解只能写 Optional[RunnableConfig]（见 test_node_config_annotations）。
async def take_peer_steers(
    state: Mapping[str, Any],
    config: Optional[RunnableConfig] = None,  # noqa: UP045
) -> tuple[list[HumanMessage], dict[str, Any]]:
    """取出本条流挂起的 peer 插话：返回要注入的消息与要并进 state 的更新。"""
    thread_id = current_thread_id.get() or ""
    if not thread_id or not steer_accepted(state):
        return [], {}
    steers = user_steer.drain(thread_id, current_stream_id.get(), user_steer.KIND_PEER)
    if not steers:
        return [], {}
    # 延迟导入：工具层会反向引用节点层（子代理目录），模块级导入有循环风险。
    from app.tools.conversation_peer import PEER_FOOT_GUIDE

    messages: list[HumanMessage] = []
    update: dict[str, Any] = {}
    for steer in steers:
        foot_text = f"{PEER_FOOT_GUIDE}\n{steer.text}"
        message, seen_update = system_message({**state, **update}, FOOT_PEER_MESSAGE, foot_text)
        update.update(seen_update)
        content = display_content(steer.peer_messages)
        model_content = str(message.content)
        # 先记已注入再外发：Host 重投同一认领 id 时返回 already_applied，不会注入两次。
        user_steer.record_applied(thread_id, user_steer.AppliedSteer(steer.steer_id, content, model_content, None))
        messages.append(message)
        await announce(build_peer_delivery(steer.steer_id, content, model_content, steer.peer_messages), config)
    logger.info("peer steer injected thread=%s count=%d", thread_id, len(steers))
    return messages, update
