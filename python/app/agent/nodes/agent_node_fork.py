"""agent 节点里上下文 Fork 的两个接入点：子执行线续写冻结请求，主对话冻结本次请求。"""

from __future__ import annotations

from typing import Any

from app.agent.context.cache_boundary import build_cache_snapshot
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context_fork import FrozenParentRequest, remember_parent_request
from app.agent.nodes.agent_node_request import _prepare_agent_request
from app.agent.nodes.agent_subagent_catalog import insert_available_subagents_message
from app.agent.nodes.prepared_request import PreparedRequest
from app.llm.proxy.context import current_cache_affinity, current_conversation_id, current_request_purpose
from app.primitives.messages import AIMessage, BaseMessage, SystemMessage


def prepare_forked_request(frozen: FrozenParentRequest, messages: list[BaseMessage]) -> PreparedRequest:
    """与 ``_prepare_agent_request`` 同形的返回值；system、工具、模型参数始终沿用父请求。

    父历史还未被压缩时，前缀原样用父请求发出的那份（含当时插入的子代理目录），首轮命中父缓存；
    压缩之后与父对话一样，把同一条目录插回最近一条用户消息之前。
    """
    if frozen.prefix_intact(messages):
        wire_history = [*frozen.wire_history, *messages[len(frozen.history) :]]
    else:
        wire_history = insert_available_subagents_message(messages, frozen.catalog_message)
    snapshot = build_cache_snapshot(messages=wire_history, **frozen.snapshot_inputs)
    llm_messages = [SystemMessage(content=frozen.system_content), *wire_history]
    return PreparedRequest(
        frozen.llm_with_tools, frozen.enriched_tools, wire_history, llm_messages, frozen.system_content, snapshot
    )


async def prepare_request(
    forked: FrozenParentRequest | None,
    capture: dict[str, Any],
    engine,
    tools,
    prompt_builder,
    state,
    current_messages: list[BaseMessage],
    model_id: str,
    config,
    catalog_loader,
):
    if forked is not None:
        return prepare_forked_request(forked, current_messages)
    return await _prepare_agent_request(
        engine,
        tools,
        prompt_builder,
        state,
        current_messages,
        model_id,
        config,
        catalog_loader,
        capture=capture,
    )


def main_cache_namespace(instance_thread_id: str, thread_id: str) -> str | None:
    """主请求的 provider 缓存键 namespace（与 agent 节点里 cache decision 同一口径）。

    子代理等带请求用途的调用按本次请求快照另起 namespace，对应不到上一次请求的键，返回 ``None``。
    """
    if current_request_purpose.get() is not None:
        return None
    return instance_thread_id or current_conversation_id.get() or thread_id


async def main_prefix_request(
    forked: FrozenParentRequest | None,
    engine,
    tools,
    prompt_builder,
    state,
    current_messages: list[BaseMessage],
    model_id: str,
    config,
    catalog_loader,
    *,
    cache_namespace: str | None,
    cache_epoch: int,
) -> MainPrefixRequest:
    """压缩时要沿用的主请求：与不压缩时本次要发的请求同一份 system、工具与 wire 历史。

    *cache_namespace* 为 ``None`` 时不发 ``cache_affinity``（子代理的 namespace 随请求快照变化，
    无法对应到上一次请求的缓存键），只靠内容前缀命中。
    """
    capture: dict[str, Any] = {}
    llm_with_tools, _tools, wire_history, _llm_messages, system_content, _snapshot = await prepare_request(
        forked,
        capture,
        engine,
        tools,
        prompt_builder,
        state,
        current_messages,
        model_id,
        config,
        catalog_loader,
    )
    affinity_id, affinity_epoch = cache_namespace, cache_epoch
    binding = current_cache_affinity.get()
    if binding is not None and binding.owner_conversation_id == cache_namespace and cache_epoch == 1:
        # 仍在继承父会话缓存键的首个 epoch：上一次请求用的是父会话的键。
        affinity_id, affinity_epoch = binding.conversation_id, binding.cache_epoch
    return MainPrefixRequest(
        llm=llm_with_tools,
        system_content=system_content,
        wire_history=list(wire_history),
        affinity_conversation_id=affinity_id,
        affinity_epoch=affinity_epoch,
        forced_tool_choice=forked.forced_tool_choice if forked is not None else bool(capture.get("forced_tool_choice")),
    )


def remember_main_request(
    *,
    capture: dict[str, Any],
    thread_id: str,
    model_id: str,
    history: list[BaseMessage],
    prepared: tuple,
    response: AIMessage,
    cache_epoch: int,
    compact_trigger_ratio: float,
) -> None:
    """主对话每次带工具调用的回复都冻结一份请求，供本轮派出的带记忆子代理继承。"""
    if "snapshot_inputs" not in capture or not isinstance(response, AIMessage):
        return
    llm_with_tools, enriched_tools, wire_history, _llm_messages, system_content, _snapshot = prepared
    conversation_id = current_conversation_id.get() or thread_id
    binding = current_cache_affinity.get()
    if binding is not None and binding.owner_conversation_id == conversation_id and cache_epoch == 1:
        # 本会话自身还在继承父会话的缓存键（F1 分叉后的首个 epoch），子执行线跟着继承同一个键。
        conversation_id, cache_epoch = binding.conversation_id, binding.cache_epoch
    remember_parent_request(
        FrozenParentRequest(
            thread_id=thread_id,
            model_id=model_id,
            llm_with_tools=llm_with_tools,
            enriched_tools=list(enriched_tools),
            system_content=system_content,
            history=list(history),
            wire_history=list(wire_history),
            catalog_message=capture.get("catalog_message"),
            snapshot_inputs=dict(capture["snapshot_inputs"]),
            response=response,
            conversation_id=conversation_id,
            cache_epoch=cache_epoch,
            compact_trigger_ratio=compact_trigger_ratio,
            forced_tool_choice=bool(capture.get("forced_tool_choice")),
        )
    )
