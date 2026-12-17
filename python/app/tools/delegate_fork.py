"""``subagent_tool(inherit_context=true)``（带记忆）与不带记忆不同的那几步：

取父请求、缓存亲和与错峰发出。只读与操作两种能力都走这里。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from app.agent.context_fork import (
    CONTEXT_FORK_METADATA_KEY,
    ForkLaunchOrder,
    FrozenParentRequest,
    activate,
    deactivate,
    fork_initial_messages,
    fork_unavailable_error,
    parent_request_for,
)
from app.llm.proxy.context import CacheAffinityBinding, current_cache_affinity

#: 子会话 namespace 的 kind：与普通子代理（``subagent``）的缓存命名空间分开。
FORK_CONVERSATION_KIND = "ctxfork"


@dataclass
class ForkRun:
    frozen: FrozenParentRequest
    fork_id: str
    capability: str
    order: ForkLaunchOrder | None = field(default=None)

    @property
    def model_id(self) -> str:
        return self.frozen.model_id

    def child_metadata(self) -> dict[str, str]:
        return {CONTEXT_FORK_METADATA_KEY: self.fork_id}

    def initial_state(self, base_state: dict[str, Any], task: str) -> dict[str, Any]:
        return {**base_state, "messages": fork_initial_messages(self.frozen, task, self.capability)}

    async def wait_turn(self) -> None:
        if self.order is not None:
            await self.order.wait_turn()

    def first_chunk_arrived(self) -> None:
        if self.order is not None:
            self.order.first_chunk_arrived()


def prepare_fork_run(parent_thread_id: str, tool_call_id: str, capability: str) -> ForkRun | str:
    """返回可执行的 ForkRun，或可直接回给模型的错误 JSON。"""
    frozen = parent_request_for(parent_thread_id, tool_call_id)
    error = fork_unavailable_error(frozen)
    if error is not None or frozen is None:
        return error or ""
    return ForkRun(frozen=frozen, fork_id=tool_call_id, capability=capability)


def stream_hooks(run: ForkRun | None) -> dict[str, Any]:
    if run is None:
        return {}
    return {"before_start": run.wait_turn, "on_first_model_output": run.first_chunk_arrived}


@contextmanager
def fork_scope(run: ForkRun | None, conversation_namespace: str) -> Iterator[None]:
    """子图运行期间：登记冻结请求，并让首个 epoch 的请求沿用父会话的缓存键。"""
    if run is None:
        yield
        return
    activate(run.fork_id, run.frozen)
    run.order = ForkLaunchOrder(run.frozen, run.fork_id)
    affinity = CacheAffinityBinding(conversation_namespace, run.frozen.conversation_id, run.frozen.cache_epoch)
    token = current_cache_affinity.set(affinity)
    try:
        yield
    finally:
        current_cache_affinity.reset(token)
        run.order.close()
        deactivate(run.fork_id)
