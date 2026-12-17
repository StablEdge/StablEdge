"""agent 节点在调模型前确定本次请求所在的上下文周期，压缩后补发 head（方案 §5.2）。"""

from __future__ import annotations

from dataclasses import astuple
from typing import Any

from app.agent.context.compact_constants import (
    COMPACT_PAYLOAD_ACTIVE_SKILLS,
    COMPACT_PAYLOAD_REISSUE_HEAD,
    COMPACT_PAYLOAD_REISSUE_STATE,
)
from app.agent.context.context_cycle import mode_profile, resolve_context_cycle
from app.agent.nodes.definition_reissue import ReissuedHead, reissue_head_after_compact
from app.agent.prompts import build_system_snapshot
from app.agent.services.project_instruction_delivery import delivered_rulesets_reset
from app.primitives.messages import BaseMessage


async def enter_request_cycle(
    state: dict[str, Any],
    messages: list[BaseMessage],
    *,
    prompt_builder: Any,
    thread_id: str,
    standalone: bool,
    reissue: bool,
    skill_registry: Any = None,
) -> tuple[list[BaseMessage], dict[str, Any], ReissuedHead | None]:
    """返回要发出的消息、要并进 state 的更新（``context_cycle``、重置后的 ``definition_seen``）与补发记录。

    *state* 是节点的 effective_state，原地更新。*standalone* 为假（分叉、子代理）时不走周期。
    *reissue* 为真表示本次压缩把消息整体换掉了：先开好新周期，再按它重置 seen 并补发 head，
    补发消息随三条返回路径（正常回复、压缩后模型故障恢复）一并提交；补发记录随压缩 payload 交给前端。
    同时清掉项目指令的放行记录：送达过的规则块可能已压进摘要。
    """
    update: dict[str, Any] = {}
    cycle_enabled = getattr(prompt_builder, "cycle_enabled", None)
    if standalone and callable(cycle_enabled) and cycle_enabled(state):
        cycle = await resolve_context_cycle(
            thread_id=thread_id,
            messages=messages,
            current=state.get("context_cycle"),
            build_snapshot=lambda: astuple(build_system_snapshot(state, root_instructions=True)),
            profile=mode_profile(state),
        )
        if cycle is not None:
            state["context_cycle"] = update["context_cycle"] = cycle.to_payload()
    reissued: ReissuedHead | None = None
    if reissue:
        messages, seen_update, reissued = await reissue_head_after_compact(
            state, messages, skill_registry, thread_id=thread_id if standalone else ""
        )
        seen_update.update(delivered_rulesets_reset())
        state.update(seen_update)
        update.update(seen_update)
    return messages, update, reissued


def compact_persistence_fields(state: dict[str, Any], reissued: ReissuedHead | None) -> dict[str, Any]:
    """压缩 payload 里让前端下一轮重建出本轮发出历史的字段（非阻断式上下文压缩设计 §4.6）。

    补发的 head 全文与它的 definitionState：前端放回压缩时已有的最后一条之后，缓存前缀与下一轮的 head
    判定都从同一处接上；路径激活的技能：激活它们的工具调用已压进摘要，下一轮靠这份名单并回。
    """
    fields: dict[str, Any] = {COMPACT_PAYLOAD_ACTIVE_SKILLS: sorted(state.get("active_skills") or [])}
    if reissued is not None:
        fields[COMPACT_PAYLOAD_REISSUE_HEAD] = reissued.text
        fields[COMPACT_PAYLOAD_REISSUE_STATE] = reissued.state
    return fields
