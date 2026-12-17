"""回归：`UPSTREAM_TOOL_CALL_INVALID` 错误帧之前已下发的**合法** tool_call 绝不会被执行。

DAB 的这类失败流里，错误帧前可能已经吐出一个 name / args 都齐全的 tool_call（错误的是同一回答里
另一个块）。这次尝试整体作废：它的 tool_call 不能变成 AIMessage.tool_calls 落进 state，否则
`_should_continue` 会把它路由进 tools 节点真的去执行。分三层锁：

1. 流层：真 `BackendProxyChatModel.bind_tools(...).ainvoke`（stream_events + LangChain 聚合，HTTP 用
   MockTransport 回放 DAB SSE）抛 `BackendProxyHttpError`，不返回任何 AIMessage；
2. 重试层：`ainvoke_with_retry` 包住同一调用，重试成功时结果里只有第二次的 tool_call；两次都失败时
   原样上抛、恰好请求 2 次；
3. 图层：真 `build_agent_graph` 的拓扑，agent 节点用上面的真模型调用（抛错），`_should_continue`
   与 tools 节点都不会被走到，打桩工具调用 0 次。agent 节点本身换成桩：真 agent 节点要装配
   PromptBuilder / engine / 运行时上下文，与本回归无关；被锁的是"节点抛错后图不再路由"。
"""

from __future__ import annotations

import json
import unittest
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from app.agent import graph as graph_mod
from app.agent import llm_attempt_policy, llm_retry
from app.agent.constants import RETRY_SOURCE_AGENT
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.llm_retry_codes import CODE_UPSTREAM_TOOL_CALL_INVALID
from app.agent.runtime.constants import DEFAULT_RECURSION_LIMIT
from app.credentials.testing import installed_lease
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.model import BackendProxyChatModel
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage
from app.primitives.tools import tool

_FIRST_CALL_ID = "call_first_lookup"
_FIRST_TOOL = "lookup_order"
_SECOND_CALL_ID = "call_second_receipt"
_SECOND_TOOL = "send_receipt"
_HTTP_OK = 200
_MSGS: list[BaseMessage] = [HumanMessage(content="查一下订单再发回执")]

executed: list[str] = []


@tool
def lookup_order(order_id: str) -> str:
    """查订单（测试桩：只记调用）。"""
    executed.append(_FIRST_TOOL)
    return "ok"


@tool
def send_receipt(order_id: str) -> str:
    """发回执（测试桩：只记调用）。"""
    executed.append(_SECOND_TOOL)
    return "ok"


def _tool_call_delta(call_id: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "delta",
        "delta": "",
        "tool_calls": [{"index": 0, "id": call_id, "function": {"name": name, "arguments": json.dumps(args)}}],
    }


def _failed_attempt_events() -> list[dict[str, Any]]:
    """合法 tool_call 完整增量 → 若干 token → 错误帧，没有 done。"""
    return [
        _tool_call_delta(_FIRST_CALL_ID, _FIRST_TOOL, {"order_id": "A-1"}),
        {"type": "delta", "delta": "我先查一下"},
        {"type": "delta", "delta": "订单状态。"},
        {
            "type": "error",
            "error": "upstream returned a tool_use block with an empty name",
            "code": CODE_UPSTREAM_TOOL_CALL_INVALID,
            "message": "upstream returned a tool_use block with an empty name",
            "retryable": True,
            "upstream_service": "any-upstream",
            "details": {"reason": "empty_tool_name", "block_index": 1},
            "request_id": "req-1",
            "attempt_id": "att-1",
        },
    ]


def _ok_attempt_events() -> list[dict[str, Any]]:
    return [_tool_call_delta(_SECOND_CALL_ID, _SECOND_TOOL, {"order_id": "A-1"}), {"type": "done"}]


def _sse(events: list[dict[str, Any]]) -> bytes:
    return "\n".join(f"data: {json.dumps(evt)}" for evt in events).encode("utf-8")


class _DabReplay:
    """按请求顺序回放 SSE 流；`requests` 即实际打到 DAB 的次数。"""

    def __init__(self, *streams: list[dict[str, Any]]) -> None:
        self._streams = list(streams)
        self.requests = 0

    def _handle(self, _request: httpx.Request) -> httpx.Response:
        events = self._streams[min(self.requests, len(self._streams) - 1)]
        self.requests += 1
        return httpx.Response(_HTTP_OK, content=_sse(events))

    def cloud_client(self) -> Callable[..., Any]:
        transport = httpx.MockTransport(self._handle)

        @asynccontextmanager
        async def fake(*, timeout: Any) -> AsyncIterator[httpx.AsyncClient]:
            async with httpx.AsyncClient(transport=transport, timeout=timeout) as client:
                yield client

        return fake


def _bound_model() -> Any:
    # 生产里 agent 节点跑在 LangGraph `astream_events` 下，挂着流式回调，LangChain 据此让 `ainvoke` 走
    # `_astream`（SSE 路径）。单测里没有这个回调，显式 `streaming=True` 才会走同一条路径，
    # 否则 `ainvoke` 会落到非流式 `_agenerate`，测不到「错误帧前已下发的 tool_call」。
    model = BackendProxyChatModel(model_key="test-model", streaming=True)
    return model.bind_tools([lookup_order, send_receipt])


def _assert_no_trace_of_first_call(case: unittest.TestCase, message: AIMessage) -> None:
    calls = [*message.tool_calls, *message.invalid_tool_calls]
    case.assertNotIn(_FIRST_CALL_ID, [c.get("id") for c in calls])
    case.assertNotIn(_FIRST_TOOL, [c.get("name") for c in calls])
    case.assertNotIn(_FIRST_CALL_ID, json.dumps(message.additional_kwargs, default=str))


class _ReplayCase(unittest.IsolatedAsyncioTestCase):
    def _install(self, replay: _DabReplay) -> None:
        executed.clear()
        for ctx in (
            installed_lease(agent_backend_url="http://dab", auth_context_id="ctx-tool-call-invalid"),
            patch("app.llm.proxy.stream.cloud_client", replay.cloud_client()),
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_attempt_policy, "emit_custom_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            ctx.__enter__()
            self.addCleanup(ctx.__exit__, None, None, None)


class TestStreamLayer(_ReplayCase):
    async def test_ainvoke_raises_and_returns_no_tool_call_message(self) -> None:
        replay = _DabReplay(_failed_attempt_events())
        self._install(replay)
        result: AIMessage | None = None
        with self.assertRaises(BackendProxyHttpError) as raised:
            result = await _bound_model().ainvoke(_MSGS)
        self.assertEqual(raised.exception.info.code, CODE_UPSTREAM_TOOL_CALL_INVALID)
        self.assertIsNone(result)
        self.assertEqual(replay.requests, 1)
        self.assertEqual(executed, [])

    async def test_failed_stream_really_delivered_a_complete_tool_call_first(self) -> None:
        """前提校验：错误帧前确实流出了 name / args 齐全的 tool_call，上一条用例才有意义。"""
        self._install(_DabReplay(_failed_attempt_events()))
        seen: list[dict[str, Any]] = []
        with self.assertRaises(BackendProxyHttpError):
            async for chunk in _bound_model().astream(_MSGS):
                seen.extend(chunk.tool_call_chunks)
        self.assertEqual([(c["id"], c["name"]) for c in seen], [(_FIRST_CALL_ID, _FIRST_TOOL)])
        self.assertEqual(json.loads(seen[0]["args"]), {"order_id": "A-1"})


class TestRetryLayer(_ReplayCase):
    async def test_retry_result_only_carries_second_attempt_tool_call(self) -> None:
        replay = _DabReplay(_failed_attempt_events(), _ok_attempt_events())
        self._install(replay)
        llm = _bound_model()
        result = await ainvoke_with_retry(lambda: llm.ainvoke(_MSGS), source=RETRY_SOURCE_AGENT)
        self.assertIsInstance(result, AIMessage)
        self.assertEqual([(c["id"], c["name"]) for c in result.tool_calls], [(_SECOND_CALL_ID, _SECOND_TOOL)])
        _assert_no_trace_of_first_call(self, result)
        self.assertEqual(replay.requests, 2)
        self.assertEqual(executed, [])

    async def test_two_failures_raise_after_exactly_two_invocations(self) -> None:
        replay = _DabReplay(_failed_attempt_events(), _failed_attempt_events())
        self._install(replay)
        llm = _bound_model()
        invocations = 0
        result: AIMessage | None = None

        async def invoke() -> AIMessage:
            nonlocal invocations
            invocations += 1
            return await llm.ainvoke(_MSGS)

        with self.assertRaises(BackendProxyHttpError) as raised:
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertEqual(raised.exception.info.code, CODE_UPSTREAM_TOOL_CALL_INVALID)
        self.assertIsNone(result)
        self.assertEqual(invocations, 2)
        self.assertEqual(replay.requests, 2)
        self.assertEqual(executed, [])


class TestGraphLayer(_ReplayCase):
    async def test_agent_error_never_reaches_should_continue_or_tools(self) -> None:
        replay = _DabReplay(_failed_attempt_events(), _failed_attempt_events())
        self._install(replay)
        llm = _bound_model()
        tool_node_entries = 0

        async def agent_node(state: dict[str, Any]) -> dict[str, Any]:
            message = await ainvoke_with_retry(lambda: llm.ainvoke(state["messages"]), source=RETRY_SOURCE_AGENT)
            return {"messages": [message]}

        def make_tool_node(tools: list[Any], **_kwargs: Any) -> Callable[..., Any]:
            async def node(state: dict[str, Any]) -> dict[str, Any]:
                nonlocal tool_node_entries
                tool_node_entries += 1
                for call in state["messages"][-1].tool_calls:
                    next(t for t in tools if t.name == call["name"]).invoke(call["args"])
                return {}

            return node

        should_continue = MagicMock(side_effect=graph_mod._should_continue)
        with (
            patch.object(graph_mod, "make_overflow_agent_node", return_value=agent_node),
            patch.object(graph_mod, "make_tool_node", side_effect=make_tool_node),
            patch.object(graph_mod, "_should_continue", should_continue),
        ):
            compiled = graph_mod.build_agent_graph(MagicMock(), [lookup_order, send_receipt])

        with self.assertRaises(BackendProxyHttpError):
            await compiled.arun({"messages": list(_MSGS)}, recursion_limit=DEFAULT_RECURSION_LIMIT)
        self.assertEqual(replay.requests, 2)
        should_continue.assert_not_called()
        self.assertEqual(tool_node_entries, 0)
        self.assertEqual(executed, [])


if __name__ == "__main__":
    unittest.main()
