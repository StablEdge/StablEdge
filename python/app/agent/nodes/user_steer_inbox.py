"""主对话运行中插话的送达：在 ``background_inbox`` 检查点（工具 → 思考之间）作为用户消息注入。

插话是用户说的话，和普通用户消息走同一条 Definition 管线：body 是用户原文（经
``compose_message`` 转义），head 只写本条有就发的 ``time`` 与 ``from=user``，foot 的
``user_steer`` 说明这是运行中补充。消息注入后外发 ``user_steer_applied``，前端据此把排队项
换成一条独立的用户段并让后续回答换新 turn，落库顺序与模型看到的一致：工具结果 → 插话 → 回答。

团队、无人值守与远端渠道的轮次不接插话（前端也不会发）；万一收到就留在收件箱，
流收尾时随 done 帧的 ``unconsumed_steer_ids`` 还给前端，按普通排队消息发。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Optional

from app.agent import user_steer
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_USER_STEER_APPLIED
from app.agent.nodes.system_message import FOOT_USER_STEER, legacy_system_text
from app.agent.prompts.definition import SEEN_STATE_KEY, compose_message, decide_head
from app.agent.prompts.definition_keys import FROM_USER, HEAD_FROM, HEAD_TIME
from app.agent.services.mode_policy import is_remote_surface
from app.agent.services.unattended_policy import current_unattended
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage
from app.runtime.context import current_stream_id, current_thread_id

logger = logging.getLogger(__name__)

USER_STEER_FOOT_NOTE = (
    "The user added this while you were running; it is not a new task. Do not redo finished work; "
    "adjust your next steps with it. When it conflicts with earlier requests, this one wins."
)


def steer_accepted(state: Mapping[str, Any]) -> bool:
    """只有主对话的前台轮次接插话：团队、无人值守、远端渠道照旧在轮末按普通消息发。"""
    if state.get("team") is not None or current_unattended.get():
        return False
    return not is_remote_surface(str(state.get("surface") or ""))


def build_steer_message(state: Mapping[str, Any], steer: user_steer.PendingSteer) -> user_steer.AppliedSteer:
    """一条插话发给模型的全文与它的 definitionState（与轮初用户消息同形）。"""
    seen = state.get(SEEN_STATE_KEY)
    if not isinstance(seen, Mapping):
        model_content = legacy_system_text(FOOT_USER_STEER, steer.text)
        return user_steer.AppliedSteer(steer.steer_id, steer.text, model_content, None)
    from app.api.agent.definition_message import time_value

    decision = decide_head({HEAD_TIME: time_value(), HEAD_FROM: FROM_USER}, seen)
    model_content = compose_message(
        head=decision.entries, body=steer.text, foot={FOOT_USER_STEER: USER_STEER_FOOT_NOTE}
    )
    return user_steer.AppliedSteer(steer.steer_id, steer.text, model_content, decision.state)


async def _announce(applied: user_steer.AppliedSteer, config: RunnableConfig | None) -> None:
    # 帧没发出去也不影响注入（dispatch 失败静默）：前端收尾时按 steer_id 查询已注入记录补写。
    await dispatch(CUSTOM_EVENT_USER_STEER_APPLIED, applied.payload())


# config 注解只能写 Optional[RunnableConfig]（见 test_node_config_annotations）：本模块启用了
# postponed annotations，注解在运行时是字符串，LangGraph 的注入白名单不认 `RunnableConfig | None`。
# 它由 background_inbox 节点显式透传 config，首参同为 state，按节点同一房规写。
async def take_user_steers(
    state: Mapping[str, Any],
    config: Optional[RunnableConfig] = None,  # noqa: UP045
) -> list[HumanMessage]:
    """取出本条流挂起的插话，记下已注入并外发帧；没有插话或本轮不接插话时为空。"""
    thread_id = current_thread_id.get() or ""
    if not thread_id or not steer_accepted(state):
        return []
    steers = user_steer.drain(thread_id, current_stream_id.get())
    messages: list[HumanMessage] = []
    for steer in steers:
        applied = build_steer_message(state, steer)
        # 先记已注入再外发：帧丢了也能按 steer_id 查到，不会被前端当成没送达而重发。
        user_steer.record_applied(thread_id, applied)
        messages.append(HumanMessage(content=applied.model_content))
        await _announce(applied, config)
    if steers:
        logger.info("user steer injected thread=%s count=%d", thread_id, len(steers))
    return messages
