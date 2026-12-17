"""Visibility and worker-routing policy for translated graph events.

输入是总线事件 ``BusEvent``：子树判定看 ``scopes`` 里有没有 worker scope（取代 LC 的父链推断），
请求级字段读 ``merged_metadata()``，隐藏模型 run 看 ``data.hidden``（取代 tags）。
"""

from typing import Any, Final

from app.agent.eventbus.constants import (
    DATA_CONTINUATION,
    DATA_HIDDEN,
    KIND_MODEL_DELTA,
    KIND_MODEL_END,
    KIND_MODEL_START,
    META_SUBAGENT_CAPABILITY,
    META_SUBAGENT_INSTANCE_ID,
    META_WORKER_ID,
    WORKER_SCOPE_KINDS,
)
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.names import (
    CUSTOM_EVENT_CACHE_EPOCH,
    CUSTOM_EVENT_COMPACT_DONE,
    CUSTOM_EVENT_COMPACT_FAILED,
    CUSTOM_EVENT_COMPACT_STARTED,
    CUSTOM_EVENT_LLM_ATTEMPT_RETRACT,
    CUSTOM_EVENT_LLM_RETRY,
    CUSTOM_EVENT_MCP_APPROVAL_RELEASED,
    CUSTOM_EVENT_MCP_TOOL_FINISHED,
    CUSTOM_EVENT_MCP_TOOL_PROGRESS,
    CUSTOM_EVENT_MCP_TOOL_STARTED,
    CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED,
    CUSTOM_EVENT_MODEL_FAILOVER,
    CUSTOM_EVENT_NETWORK_RESTORED,
    CUSTOM_EVENT_NETWORK_WAIT,
    CUSTOM_EVENT_OUTPUT_LIMIT_REACHED,
    CUSTOM_EVENT_OUTPUT_LIMIT_STATUS,
    CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE,
    CUSTOM_EVENT_SKILL_RESULT_WITHHELD,
    CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING,
    CUSTOM_EVENT_TODO_UPDATE,
    CUSTOM_EVENT_TOOL_PERMISSION_GROUP,
    CUSTOM_EVENT_TOOL_PERMISSION_REQUEST,
    CUSTOM_EVENT_TOOL_PERMISSION_SETTLED,
    CUSTOM_EVENT_USAGE_UPDATE,
    CUSTOM_EVENT_USER_STEER_APPLIED,
    CUSTOM_EVENT_WORKER_DONE,
    CUSTOM_EVENT_WORKER_SPAWNED,
    CUSTOM_EVENT_WORKER_STATE,
    CUSTOM_EVENT_WORKER_THINKING,
    CUSTOM_EVENT_WORKER_TOKEN,
    CUSTOM_EVENT_WORKER_TOOL_RESULT,
    CUSTOM_EVENT_WORKER_TOOL_START,
)
from app.agent.services.mode_policy import TASK_BUILDER_ONLY_TOOLS
from app.tools.ask_user_source import SUBTREE_QUESTION_EVENTS, subtree_question_payload

from .sse import (
    SSE,
    STATUS_TEXT_PLANNING_TASK,
    STATUS_TEXT_REVIEWING_TASK,
    STATUS_TEXT_RUNNING_TOOLS,
    STATUS_TEXT_SUMMARIZING,
    STATUS_TEXT_THINKING,
    sse_frame,
)

VISIBLE_CHAIN_NODES = (
    "agent",
    "tools",
    "harness_start",
    "harness_review",
    "harness_end",
)
NODE_STATUS_LABELS = {
    "agent": STATUS_TEXT_THINKING,
    "tools": STATUS_TEXT_RUNNING_TOOLS,
    "harness_start": STATUS_TEXT_PLANNING_TASK,
    "harness_review": STATUS_TEXT_REVIEWING_TASK,
    "harness_end": STATUS_TEXT_SUMMARIZING,
}
HIDDEN_TOOL_EVENT_NAMES = {
    "ask_user",
    "artifact_report",
} | TASK_BUILDER_ONLY_TOOLS
PLUGIN_TOOL_EVENT_NAMES = frozenset({"plugin_workspace", "plugin_worker"})
HIDDEN_LLM_NODES = frozenset({"harness_start", "harness_review", "harness_end"})
# 节点内部的辅助模型调用（如上下文压缩摘要）和正文同在 agent 节点，只能按 run 的 hidden 标记区分。
_MODEL_EVENT_KINDS: Final = frozenset({KIND_MODEL_START, KIND_MODEL_DELTA, KIND_MODEL_END})
#: 子树事件没带 role 时 worker 帧的缺省 role。
WORKER_ROLE_DEFAULT: Final = "subagent"
_PAYLOAD_WORKER_ID: Final = "worker_id"
_PAYLOAD_INSTANCE_THREAD_ID: Final = "instance_thread_id"
_PAYLOAD_CAPABILITY: Final = "capability"
_PAYLOAD_ROLE: Final = "role"
WORKER_SCOPED_CUSTOM_EVENTS = {
    CUSTOM_EVENT_COMPACT_STARTED: SSE.WORKER_COMPACT_STARTED,
    CUSTOM_EVENT_COMPACT_DONE: SSE.WORKER_COMPACT_DONE,
    CUSTOM_EVENT_COMPACT_FAILED: SSE.WORKER_COMPACT_FAILED,
    CUSTOM_EVENT_CACHE_EPOCH: SSE.WORKER_CACHE_EPOCH,
    CUSTOM_EVENT_USAGE_UPDATE: SSE.WORKER_USAGE,
    # 子代理自己的进度清单：改成 worker 帧，前端挂到子任务卡片上，不写父对话的 todo_list。
    CUSTOM_EVENT_TODO_UPDATE: SSE.WORKER_TODO_UPDATE,
    CUSTOM_EVENT_LLM_RETRY: SSE.WORKER_LLM_RETRY,
    CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE: SSE.WORKER_RECOVERABLE_MODEL_FAILURE,
    CUSTOM_EVENT_MODEL_FAILOVER: SSE.WORKER_MODEL_FAILOVER,
    CUSTOM_EVENT_NETWORK_WAIT: SSE.WORKER_NETWORK_WAIT,
    CUSTOM_EVENT_NETWORK_RESTORED: SSE.WORKER_NETWORK_RESTORED,
}
#: 主对话里原样翻译为同名 SSE 帧的自定义事件（payload 不改写）。
PASSTHROUGH_CUSTOM_EVENTS = {
    CUSTOM_EVENT_LLM_RETRY: SSE.LLM_RETRY,
    CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE: SSE.RECOVERABLE_MODEL_FAILURE,
    CUSTOM_EVENT_MODEL_FAILOVER: SSE.MODEL_FAILOVER,
    CUSTOM_EVENT_NETWORK_WAIT: SSE.NETWORK_WAIT,
    CUSTOM_EVENT_NETWORK_RESTORED: SSE.NETWORK_RESTORED,
    CUSTOM_EVENT_USER_STEER_APPLIED: SSE.USER_STEER_APPLIED,
    CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED: SSE.MIDROUND_DELIVERY_APPLIED,
    CUSTOM_EVENT_SKILL_RESULT_WITHHELD: SSE.SKILL_RESULT_WITHHELD,
    CUSTOM_EVENT_MCP_TOOL_STARTED: SSE.MCP_TOOL_STARTED,
    CUSTOM_EVENT_MCP_TOOL_FINISHED: SSE.MCP_TOOL_FINISHED,
    CUSTOM_EVENT_MCP_TOOL_PROGRESS: SSE.MCP_TOOL_PROGRESS,
    CUSTOM_EVENT_MCP_APPROVAL_RELEASED: SSE.MCP_APPROVAL_RELEASED,
    # 首次铺沙箱持久授权的进度：payload 就是 `status` 帧的 `{"text": "@i18n:status.sandboxPreparing:<N>"}`。
    CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING: SSE.STATUS,
    CUSTOM_EVENT_TOOL_PERMISSION_GROUP: SSE.TOOL_PERMISSION_GROUP,
    CUSTOM_EVENT_TOOL_PERMISSION_SETTLED: SSE.TOOL_PERMISSION_SETTLED,
    # 写到输出上限时续写 / 降档重发的状态条（P-040c）：payload 同样是 `status` 帧的 `{"text": "@i18n:..."}`。
    CUSTOM_EVENT_OUTPUT_LIMIT_STATUS: SSE.STATUS,
    CUSTOM_EVENT_OUTPUT_LIMIT_REACHED: SSE.OUTPUT_LIMIT_REACHED,
}
#: 确认卡及其合卡事件：子树（同步 / 后台子代理、Team 成员）里发出时留在父流，附 worker 身份。
APPROVAL_CARD_EVENTS = {
    CUSTOM_EVENT_TOOL_PERMISSION_REQUEST: SSE.TOOL_PERMISSION_REQUEST,
    CUSTOM_EVENT_TOOL_PERMISSION_GROUP: SSE.TOOL_PERMISSION_GROUP,
    CUSTOM_EVENT_TOOL_PERMISSION_SETTLED: SSE.TOOL_PERMISSION_SETTLED,
}
WORKER_PASSTHROUGH_CUSTOM_EVENTS = {
    CUSTOM_EVENT_WORKER_SPAWNED,
    CUSTOM_EVENT_WORKER_DONE,
    CUSTOM_EVENT_WORKER_STATE,
    CUSTOM_EVENT_WORKER_THINKING,
    CUSTOM_EVENT_WORKER_TOKEN,
    CUSTOM_EVENT_WORKER_TOOL_START,
    CUSTOM_EVENT_WORKER_TOOL_RESULT,
}


def subtree_custom_frame(
    custom_name: str,
    payload: dict[str, Any],
    worker_fields: dict[str, str],
    metadata: dict[str, Any],
) -> str | None:
    """子树自定义事件在父对话里的帧；不在白名单里的返回 None（由调用方按默认拒绝处理）。

    审批与提问卡必须留在父流供用户处理，携带 worker 身份；提问卡另带来源字段。
    """
    if custom_name in APPROVAL_CARD_EVENTS:
        return sse_frame(APPROVAL_CARD_EVENTS[custom_name], **{**payload, **worker_fields})
    if custom_name in SUBTREE_QUESTION_EVENTS:
        return sse_frame(SSE.ASK_USER_QUESTION, **subtree_question_payload(payload, worker_fields, metadata))
    if custom_name in WORKER_SCOPED_CUSTOM_EVENTS:
        return sse_frame(WORKER_SCOPED_CUSTOM_EVENTS[custom_name], **{**payload, **worker_fields})
    return None


#: ``token_retract.scope``：撤回整次尝试（正文 / 思考 / 工具调用段）；缺省只撤回正文与思考（plugin_guard）。
TOKEN_RETRACT_SCOPE_ATTEMPT = "attempt"


def attempt_retract_frame(custom_name: str, node: str, model_iteration_id: str, retractable: bool) -> str | None:
    """主 agent 节点某次模型尝试作废（``llm_attempt_retract``）时撤回该次迭代的帧；其余情况返回 None。

    事件在失败那次调用之后、下一次 ``model_start`` 之前派发，此刻的 *model_iteration_id* 就是失败的那次。
    只发给声明 ``retractable_text`` 的消费方（与 plugin_guard 撤回同一前提）；子代理事件在调用前已被拦下。
    """
    if custom_name != CUSTOM_EVENT_LLM_ATTEMPT_RETRACT or node != "agent":
        return None
    if not retractable or not model_iteration_id:
        return None
    return sse_frame(SSE.TOKEN_RETRACT, model_iteration_id=model_iteration_id, scope=TOKEN_RETRACT_SCOPE_ATTEMPT)


def is_hidden_llm_run(event: BusEvent) -> bool:
    """该模型事件是否来自不该外发的辅助调用；非模型事件一律返回 False。"""
    return event.kind in _MODEL_EVENT_KINDS and bool(event.data.get(DATA_HIDDEN))


def in_worker_subtree(event: BusEvent) -> bool:
    """事件是否发自子代理 / 团队成员的子树（run 栈里有 worker scope）。"""
    return event.in_scope(WORKER_SCOPE_KINDS) is not None


def is_continuation_start(event: BusEvent) -> bool:
    """写到输出上限后续写调用（P-040c）的模型 start（``data.continuation``，由 ``continuation_call`` 标记）。

    续写接在前文后面、同属当前迭代：start 整条跳过，不新开 model_iteration、不清插件门控缓冲（缓冲里是同一份
    回答的前半段）；正文帧照常放行。合成回复的 id 取第一段，压缩切点锚点不需要续写那次的 run_id。
    """
    return event.kind == KIND_MODEL_START and bool(event.data.get(DATA_CONTINUATION))


def hidden_kw(name: str) -> dict[str, bool]:
    """Mark dedicated-UI tool events as hidden."""
    return {"hidden": True} if name in HIDDEN_TOOL_EVENT_NAMES else {}


def drop_hidden_tool_delta(evt: dict[str, Any], hidden_indices: set[int], hidden_ids: set[str]) -> bool:
    """隐藏工具的 ``tool_delta``：首帧只报名称与 id（参数置空、带 hidden），其后的参数增量丢弃。

    首帧必须发：前端按 delta 到达顺序建 tool_call 段，隐藏工具若等 ``tool_start`` 才建段，
    并行批次里它就排到后面，回放的 tool_calls 顺序与运行态不同（缓存前缀断开）。
    参数由 ``tool_start`` 补齐，半截 JSON 不外发。返回 True 表示该帧不外发。
    """
    index = evt.get("index", 0)
    call_id = str(evt.get("id") or "")
    name = str(evt.get("name") or "")
    if name in HIDDEN_TOOL_EVENT_NAMES:
        hidden_indices.add(index)
        if call_id:
            hidden_ids.add(call_id)
        evt.update(args="", hidden=True)
        return False
    if name:
        # 新的可见调用占了这个槽位（下一次迭代 index 从 0 重排）：不能沿用上一个隐藏工具的标记。
        hidden_indices.discard(index)
        return False
    return index in hidden_indices or bool(call_id and call_id in hidden_ids)


def subagent_custom_event(event: BusEvent, metadata: dict[str, Any]) -> tuple[bool, dict[str, str]]:
    """Identify child-tree custom events and normalize routing fields.

    *metadata* 是调用方已算好的 ``event.merged_metadata()``。
    """
    payload = event.data
    worker_id = str(metadata.get(META_WORKER_ID) or payload.get(_PAYLOAD_WORKER_ID) or "")
    instance_thread_id = str(metadata.get(META_SUBAGENT_INSTANCE_ID) or payload.get(_PAYLOAD_INSTANCE_THREAD_ID) or "")
    capability = str(metadata.get(META_SUBAGENT_CAPABILITY) or payload.get(_PAYLOAD_CAPABILITY) or "").strip().lower()
    return bool(in_worker_subtree(event) or worker_id or instance_thread_id), {
        _PAYLOAD_WORKER_ID: worker_id,
        _PAYLOAD_INSTANCE_THREAD_ID: instance_thread_id,
        _PAYLOAD_ROLE: str(payload.get(_PAYLOAD_ROLE) or WORKER_ROLE_DEFAULT),
        _PAYLOAD_CAPABILITY: capability,
    }
