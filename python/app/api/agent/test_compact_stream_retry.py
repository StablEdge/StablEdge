"""守护重试 / 截断纠偏之后切点仍能翻成成功那次迭代的 id（非阻断式上下文压缩设计 §7）。

用真实的图执行器 + 事件总线 + ``_react_event_stream``：失败的那次调用也会发 ``model_start``、
占一个迭代号；最终 AIMessage 的 id 是成功那次的 ``lc_run--<run_id>``，``run_iterations`` 必须把它翻成第二次迭代。
测试模型同 ``BackendProxyChatModel``：在总线上走流式，分片经 ``model_bus`` 发 ``model_*``。
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Annotated, Any, TypedDict

import pytest

from app.agent import llm_retry
from app.agent.constants import RETRY_SOURCE_AGENT
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_ANCHOR,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
    CUT_ANCHOR_MODEL_ITERATION_ID,
)
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.scope import has_target
from app.agent.llm_truncation_repair import ainvoke_with_truncation_repair
from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.constants import END, START
from app.agent.runtime.reducers import add_messages
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.llm.proxy.model_bus import bus_astream
from app.primitives.chat_model import BaseChatModel
from app.primitives.messages import AIMessage, AIMessageChunk, BaseMessage, HumanMessage
from app.primitives.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

STREAM_ID = "stream-retry"


class MessagesState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]


class _FlakyChat(BaseChatModel):
    """第一次调用抛 ``error``，之后正常回复；每次尝试走一次非流式生成，结果包成单个分片（同代理模型的降级）。"""

    error: Exception
    calls: int = 0

    @property
    def _llm_type(self) -> str:
        return "flaky-test"

    async def _agenerate(self, messages: list[BaseMessage], stop=None, **kwargs: Any) -> ChatResult:
        self.calls += 1
        if self.calls == 1:
            raise self.error
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="好了"))])

    def _should_stream(self, **kwargs: Any) -> bool:
        return has_target()

    async def _astream(self, messages: list[BaseMessage], stop=None, **kwargs: Any):
        async for chunk in bus_astream(self._llm_type, self._attempt(messages)):
            yield chunk

    async def _attempt(self, messages: list[BaseMessage]):
        result = await self._agenerate(messages)
        yield ChatGenerationChunk(message=AIMessageChunk(content=result.generations[0].message.content))


class _FlakyStreamingChat(_FlakyChat):
    """逐片流式（生产上 sidecar 代理模型就是流式）：最终消息 id 是 ``lc_run--<run_id>``，不带序号。"""

    async def _attempt(self, messages: list[BaseMessage]):
        self.calls += 1
        if self.calls == 1:
            raise self.error
        yield ChatGenerationChunk(message=AIMessageChunk(content="好了"))


def _graph(llm: _FlakyChat):
    async def agent(state: MessagesState, config) -> dict:
        resp = await ainvoke_with_truncation_repair(
            llm.ainvoke, list(state["messages"]), source=RETRY_SOURCE_AGENT, config=config
        )
        await dispatch(
            CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
            {COMPACT_PAYLOAD_COMPACTION_ID: "c-retry", COMPACT_PAYLOAD_CUT_MESSAGE_ID: resp.id},
        )
        return {"messages": [resp]}

    builder = AgentGraphBuilder(MessagesState, graph_id="test")
    builder.add_node("agent", agent)
    builder.add_edge(START, "agent")
    builder.add_edge("agent", END)
    return builder.compile()


async def _frames(llm: _FlakyChat) -> list[dict]:
    log = logging.getLogger("test.compact.retry")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    frames = [
        frame
        async for frame in stream_routes._react_event_stream(
            graph=_graph(llm),
            initial_state={"messages": [HumanMessage(content="hi")]},
            config_dict={},
            cancel_event=asyncio.Event(),
            thread_id="thread-retry",
            mention_users=None,
            user_message_preview="",
            log=log,
            stream_id=STREAM_ID,
        )
    ]
    return [json.loads(frame[len("data: ") :]) for frame in frames]


@pytest.mark.parametrize("model", [_FlakyChat, _FlakyStreamingChat], ids=["generate", "stream"])
@pytest.mark.parametrize(
    "error",
    [
        pytest.param(TimeoutError("read timed out"), id="guarded-retry"),
        pytest.param(RuntimeError("Backend LLM error: max_tokens_truncated"), id="truncation-repair"),
    ],
)
def test_cut_message_id_after_retry_maps_to_the_successful_iteration(
    monkeypatch, error: Exception, model: type[_FlakyChat]
) -> None:
    monkeypatch.setattr(llm_retry, "LLM_RETRY_BACKOFF_SECONDS", (0,))
    llm = model(error=error)
    frames = asyncio.run(_frames(llm))
    assert llm.calls == 2
    started = [frame for frame in frames if frame["type"] == SSE.COMPACT_BACKGROUND_STARTED]
    assert len(started) == 1, frames
    assert COMPACT_PAYLOAD_CUT_MESSAGE_ID not in started[0]
    # 失败那次占了第 1 次迭代；切点必须落在成功的第 2 次上，前端才能找到它的 segment。
    assert started[0][COMPACT_PAYLOAD_CUT_ANCHOR] == {
        CUT_ANCHOR_MODEL_ITERATION_ID: f"{STREAM_ID}:model-iteration:2",
    }
