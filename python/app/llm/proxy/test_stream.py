"""P7-6 新增 / P7-7/PR3/D1 重写：`proxy/stream.py` SSE 解析与回退路径单测。

之前用 `MagicMock` 一层层套出 `httpx.Client` / `Client.stream()` 上下文
管理器返回的 fake response，断言点离实际 wire 蛮远。本切片改成
`httpx.MockTransport`：`run_stream` 内部走的还是真的 `httpx.Client`，只
是底层 transport 由我们注入，可以直接以"请求/响应字节"为单位描述用例，
并间接覆盖 `httpx` 自己的 SSE iter_lines 实现。

通过这种方式注入 SSE 事件并断言 `ChatGenerationChunk`：`delta` /
`thinking` / `error` / `done`。

`NON_RETRYABLE_CODES` 锁值同时保护：401/403/404/422 不进 stream→generate
回退分支（避免静默把鉴权失败转成空响应）。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from collections.abc import Callable
from unittest.mock import patch

import httpx

from app.llm.proxy import request as request_mod
from app.llm.proxy import stream as stream_mod
from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.request import _build_extra, _build_params
from app.llm.proxy.stream import NON_RETRYABLE_CODES
from app.primitives.messages import HumanMessage


def _make_sse_body(events: list[dict]) -> bytes:
    """把事件列表序列化成 SSE wire 字节流（每帧 `data: ...` + `\\n`）。"""
    lines = [f"data: {json.dumps(evt)}" for evt in events]
    return "\n".join(lines).encode("utf-8")


def _make_mock_transport(
    handler: Callable[[httpx.Request], httpx.Response],
) -> httpx.MockTransport:
    return httpx.MockTransport(handler)


def _patched_client_factory(transport: httpx.MockTransport):
    """构造一个 `httpx.Client` 工厂：把 `transport` 注入用户调用的 `httpx.Client(...)`。

    `stream_mod` 内部 `httpx.Client(timeout=...)` 仍按原参数创建客户端，
    只是 transport 被替换为 `MockTransport`。
    """
    real_client = httpx.Client

    def make(**kwargs):
        kwargs["transport"] = transport
        return real_client(**kwargs)

    return make


def _run_stream_with_events(events: list[dict]) -> list:
    """正常 200 + SSE 事件序列。"""
    body = _make_sse_body(events)

    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body)

    transport = _make_mock_transport(handler)
    with patch.object(stream_mod.httpx, "Client", side_effect=_patched_client_factory(transport)):
        return list(
            stream_mod.run_stream(
                base_url="http://test",
                token="t",
                device_uuid="test-device",
                model_key="test-model",
                messages=[],
                stop=None,
                kwargs={},
            )
        )


def _run_stream_http_status(status_code: int, body: str) -> list:
    """非 200 状态码的失败路径。"""

    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, content=body.encode("utf-8"))

    transport = _make_mock_transport(handler)
    with patch.object(stream_mod.httpx, "Client", side_effect=_patched_client_factory(transport)):
        return list(
            stream_mod.run_stream(
                base_url="http://test",
                token="t",
                device_uuid="test-device",
                model_key="test-model",
                messages=[],
                stop=None,
                kwargs={},
            )
        )


def _run_stream_with_raw_lines(lines: list[str]) -> list:
    """构造任意（含 invalid JSON）SSE 行序列。"""
    body = "\n".join(lines).encode("utf-8")

    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body)

    transport = _make_mock_transport(handler)
    with patch.object(stream_mod.httpx, "Client", side_effect=_patched_client_factory(transport)):
        return list(
            stream_mod.run_stream(
                base_url="http://test",
                token="t",
                device_uuid="test-device",
                model_key="test-model",
                messages=[],
                stop=None,
                kwargs={},
            )
        )


def _patched_async_client_factory(transport: httpx.MockTransport):
    """构造 `httpx.AsyncClient` 工厂：把 `transport` 注入用户调用的 `httpx.AsyncClient(...)`。

    `httpx.MockTransport` 同时实现 sync / async handler，可直接用于 AsyncClient。
    """
    real_client = httpx.AsyncClient

    def make(**kwargs):
        kwargs["transport"] = transport
        return real_client(**kwargs)

    return make


def _run_stream_async_with_events(events: list[dict]) -> list:
    """正常 200 + SSE 事件序列，走原生异步 `run_stream_async`。"""
    body = _make_sse_body(events)

    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body)

    transport = _make_mock_transport(handler)

    async def _collect() -> list:
        out: list = []
        async for chunk in stream_mod.run_stream_async(
            base_url="http://test",
            token="t",
            device_uuid="test-device",
            model_key="test-model",
            messages=[],
            stop=None,
            kwargs={},
        ):
            out.append(chunk)
        return out

    with patch.object(stream_mod.httpx, "AsyncClient", side_effect=_patched_async_client_factory(transport)):
        return asyncio.run(_collect())


def _run_stream_async_http_status(status_code: int, body: str) -> list:
    """非 200 状态码的失败路径（异步）。"""

    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, content=body.encode("utf-8"))

    transport = _make_mock_transport(handler)

    async def _collect() -> list:
        out: list = []
        async for chunk in stream_mod.run_stream_async(
            base_url="http://test",
            token="t",
            device_uuid="test-device",
            model_key="test-model",
            messages=[],
            stop=None,
            kwargs={},
        ):
            out.append(chunk)
        return out

    with patch.object(stream_mod.httpx, "AsyncClient", side_effect=_patched_async_client_factory(transport)):
        return asyncio.run(_collect())


class StreamEventMappingTests(unittest.TestCase):
    def test_delta_yields_text_chunk(self) -> None:
        chunks = _run_stream_with_events([{"type": "delta", "delta": "hi"}, {"type": "done"}])

        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].message.content, "hi")

    def test_delta_with_tool_calls_emits_tool_call_chunk(self) -> None:
        evt = {
            "type": "delta",
            "tool_calls": [
                {
                    "index": 0,
                    "id": "call-1",
                    "function": {"name": "fs", "arguments": '{"a":1}'},
                }
            ],
        }
        chunks = _run_stream_with_events([evt, {"type": "done"}])

        self.assertEqual(len(chunks), 1)
        tc_chunks = chunks[0].message.tool_call_chunks
        self.assertEqual(len(tc_chunks), 1)
        self.assertEqual(tc_chunks[0]["index"], 0)
        self.assertEqual(tc_chunks[0]["id"], "call-1")
        self.assertEqual(tc_chunks[0]["name"], "fs")
        self.assertEqual(tc_chunks[0]["args"], '{"a":1}')

    def test_repeated_name_across_chunks_emitted_once(self) -> None:
        """Anthropic/Vertex 会在前两帧重复 `name`：第二帧起不再下发 name，
        避免 LangChain 聚合时把 name 拼成 `file_createfile_create`。

        回归 thread-1780298686777（claude-opus-4-7）下全部工具调用失败：
        backend 在 chunk0/chunk1 都带 name="file_create"，旧逻辑逐帧透传，
        LangChain `merge_dicts` 对 name 走字符串拼接（id 等值去重、name 不去重），
        聚合出未知工具名。
        """
        events = [
            {
                "type": "delta",
                "tool_calls": [
                    {"index": 0, "id": "toolu_1", "function": {"name": "file_create", "arguments": ""}},
                ],
            },
            {
                "type": "delta",
                "tool_calls": [
                    {"index": 0, "id": "toolu_1", "function": {"name": "file_create", "arguments": '{"path":'}},
                ],
            },
            {
                "type": "delta",
                "tool_calls": [
                    {"index": 0, "function": {"arguments": '"a.txt","content":"x"}'}},
                ],
            },
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)

        names = [c.message.tool_call_chunks[0]["name"] for c in chunks]
        self.assertEqual(names, ["file_create", None, None])

        merged = chunks[0].message
        for c in chunks[1:]:
            merged = merged + c.message
        self.assertEqual(len(merged.tool_calls), 1)
        self.assertEqual(merged.tool_calls[0]["name"], "file_create")
        self.assertEqual(merged.tool_calls[0]["args"], {"path": "a.txt", "content": "x"})
        self.assertEqual(merged.tool_calls[0]["id"], "toolu_1")

    def test_tool_calls_missing_index_with_same_id_merge_to_same_idx(self) -> None:
        """缺 `index` 但 `id` 相同：续帧应合并到首帧的 idx 槽位。

        P7 一次深度评审 fix（stream.py 第二条 elif 分支）：缺 index 不再
        裸 fallback 到 0，而是按 id 在 acc 中反查；同 id 多个 chunk 合并
        到同一槽位。前端能正确按 idx 聚合 args。
        """
        events = [
            {
                "type": "delta",
                "tool_calls": [
                    {"id": "call-x", "function": {"name": "fs", "arguments": '{"a":'}},
                ],
            },
            {
                "type": "delta",
                "tool_calls": [
                    {"id": "call-x", "function": {"arguments": "1}"}},
                ],
            },
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)

        self.assertEqual(len(chunks), 2)
        idx_first = chunks[0].message.tool_call_chunks[0]["index"]
        idx_second = chunks[1].message.tool_call_chunks[0]["index"]
        self.assertEqual(idx_first, idx_second)
        self.assertEqual(chunks[0].message.tool_call_chunks[0]["args"], '{"a":')
        self.assertEqual(chunks[1].message.tool_call_chunks[0]["args"], "1}")

    def test_tool_calls_missing_index_with_different_ids_split_to_new_idx(self) -> None:
        """缺 `index` 但 `id` 不同：第二条应分配到新槽位。

        P7 一次深度评审 fix 的第二个边界：acc 中无该 id → 取 max+1 新
        idx，而不是覆盖 idx=0。这样多 tool_call 不会被错合并成同一条。
        """
        events = [
            {
                "type": "delta",
                "tool_calls": [
                    {"id": "call-a", "function": {"name": "fs", "arguments": "{}"}},
                ],
            },
            {
                "type": "delta",
                "tool_calls": [
                    {"id": "call-b", "function": {"name": "shell", "arguments": "{}"}},
                ],
            },
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)

        self.assertEqual(len(chunks), 2)
        idx_first = chunks[0].message.tool_call_chunks[0]["index"]
        idx_second = chunks[1].message.tool_call_chunks[0]["index"]
        self.assertNotEqual(idx_first, idx_second)
        self.assertEqual(chunks[0].message.tool_call_chunks[0]["id"], "call-a")
        self.assertEqual(chunks[1].message.tool_call_chunks[0]["id"], "call-b")

    def test_tool_calls_missing_id_and_index_split_to_new_idx(self) -> None:
        """缺 `index` 也缺 `id`：宁拆勿错合——分配到新 idx，不沿用末尾。

        P7 一次深度评审 fix 的第三个边界（else 分支）：病态输入下，把
        每条无锚点 chunk 视作独立 tool_call 比错合并 args 更安全。
        """
        events = [
            {
                "type": "delta",
                "tool_calls": [
                    {"function": {"name": "fs", "arguments": '{"a":1}'}},
                ],
            },
            {
                "type": "delta",
                "tool_calls": [
                    {"function": {"name": "shell", "arguments": '{"b":2}'}},
                ],
            },
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)

        self.assertEqual(len(chunks), 2)
        idx_first = chunks[0].message.tool_call_chunks[0]["index"]
        idx_second = chunks[1].message.tool_call_chunks[0]["index"]
        self.assertNotEqual(idx_first, idx_second)

    def test_tool_calls_mixed_index_present_and_missing_in_same_frame(self) -> None:
        """同帧内一条带 index、一条缺 index：互不干扰。

        带 index 的那条直接走 `"index" in tc` 分支，缺 index 的那条按 id
        / max+1 fallback；两条最终各占独立 idx 槽位。
        """
        evt = {
            "type": "delta",
            "tool_calls": [
                {"index": 0, "id": "call-a", "function": {"name": "fs", "arguments": "{}"}},
                {"id": "call-b", "function": {"name": "shell", "arguments": "{}"}},
            ],
        }
        chunks = _run_stream_with_events([evt, {"type": "done"}])

        self.assertEqual(len(chunks), 2)
        indices = sorted(c.message.tool_call_chunks[0]["index"] for c in chunks)
        self.assertEqual(indices[0], 0)
        self.assertGreater(indices[1], 0)

    def test_thinking_chunk_uses_additional_kwargs(self) -> None:
        chunks = _run_stream_with_events([{"type": "thinking", "delta": "reasoning"}, {"type": "done"}])

        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].message.additional_kwargs.get("thinking"), "reasoning")

    def test_error_event_raises_runtime_error(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events([{"type": "error", "error": "boom"}, {"type": "done"}])
        self.assertIn("boom", str(ctx.exception))

    def test_done_event_with_thinking_blocks_emits_final_chunk(self) -> None:
        """done 事件携带 thinking_blocks 时，应额外发一个 final chunk 把它
        存入 additional_kwargs，供下一轮原样回发（model-hub thinking 协议）。"""
        blocks = [{"type": "thinking", "thinking": "t", "signature": "s"}]
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "thinking_blocks": blocks},
            ]
        )
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].message.content, "a")
        self.assertEqual(chunks[1].message.additional_kwargs.get("thinking_blocks"), blocks)

    def test_done_event_without_thinking_blocks_no_extra_chunk(self) -> None:
        chunks = _run_stream_with_events([{"type": "delta", "delta": "a"}, {"type": "done"}])
        self.assertEqual(len(chunks), 1)

    def test_done_event_with_usage_emits_usage_metadata_chunk(self) -> None:
        """done 事件携带 DAB 透传的真实 usage 时，应额外发一个 final chunk，
        把 prompt/completion tokens 映射进 usage_metadata；聚合后可被
        extract_usage 取出作为 autocompact 的 token 锚点。"""
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "usage": {"prompt_tokens": 123, "completion_tokens": 45}},
            ]
        )
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].message.content, "a")
        um = chunks[1].message.usage_metadata
        self.assertEqual(um["input_tokens"], 123)
        self.assertEqual(um["output_tokens"], 45)
        self.assertEqual(um["total_tokens"], 168)

    def test_done_event_with_cache_and_reasoning_fills_details(self) -> None:
        """done 携带五字段时，cache_* 落 input_token_details、reasoning 落
        output_token_details，供 sidecar 归一 context tokens。"""
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {
                    "type": "done",
                    "usage": {
                        "prompt_tokens": 100,
                        "completion_tokens": 50,
                        "cache_read_tokens": 8000,
                        "cache_creation_tokens": 1200,
                        "reasoning_tokens": 300,
                    },
                },
            ]
        )
        self.assertEqual(len(chunks), 2)
        um = chunks[1].message.usage_metadata
        self.assertEqual(um["input_tokens"], 100)
        self.assertEqual(um["output_tokens"], 50)
        self.assertEqual(um["input_token_details"]["cache_read"], 8000)
        self.assertEqual(um["input_token_details"]["cache_creation"], 1200)
        self.assertEqual(um["output_token_details"]["reasoning"], 300)

    def test_done_event_carries_canonical_usage_with_flags_and_charge(self) -> None:
        """口径标记与 charge.total_tokens 放不进 LangChain UsageMetadata，必须随同一
        chunk 的 response_metadata["usage"] 透传，extract_usage 优先取它。"""
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {
                    "type": "done",
                    "usage": {
                        "prompt_tokens": 340_122,
                        "completion_tokens": 2_905,
                        "cache_read_tokens": 340_122,
                        "reasoning_tokens": 848,
                        "input_tokens_include_cache": True,
                    },
                    "charge": {"model_key": "deepseek-flash", "total_tokens": 343_027},
                },
            ]
        )
        self.assertEqual(len(chunks), 2)
        canonical = chunks[1].message.response_metadata["usage"]
        self.assertIs(canonical["input_tokens_include_cache"], True)
        self.assertIs(canonical["total_tokens_authoritative"], True)
        self.assertEqual(canonical["total_tokens"], 343_027)
        self.assertEqual(canonical["cache_read_tokens"], 340_122)
        self.assertEqual(canonical["reasoning_tokens"], 848)
        # usage_metadata 的 total 跟权威总量对齐，而不是本地 input + output。
        self.assertEqual(chunks[1].message.usage_metadata["total_tokens"], 343_027)

    def test_aggregated_message_exposes_canonical_usage_to_extract_usage(self) -> None:
        """LangChain 把各 chunk 聚合成最终 AIMessage 后，extract_usage 拿到的仍是带
        口径标记的规范 usage，归一结果等于后台总量。"""
        from app.agent.context.tokens import context_tokens_from_usage
        from app.agent.services.tool_call_utils import extract_usage

        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "hello"},
                {
                    "type": "done",
                    "usage": {
                        "prompt_tokens": 340_122,
                        "completion_tokens": 2_905,
                        "cache_read_tokens": 340_122,
                        "reasoning_tokens": 848,
                        "input_tokens_include_cache": True,
                    },
                },
            ]
        )
        merged = chunks[0].message
        for chunk in chunks[1:]:
            merged = merged + chunk.message
        usage = extract_usage(merged)
        assert usage is not None
        self.assertIs(usage["input_tokens_include_cache"], True)
        self.assertEqual(context_tokens_from_usage(usage), 343_027)

    def test_done_event_with_only_cache_usage_still_emits_chunk(self) -> None:
        """即便 prompt/completion 为 0，但有缓存读，也应发 usage chunk（缓存占窗口）。"""
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "usage": {"cache_read_tokens": 5000}},
            ]
        )
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[1].message.usage_metadata["input_token_details"]["cache_read"], 5000)

    def test_done_event_with_zero_usage_no_extra_chunk(self) -> None:
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "usage": {"prompt_tokens": 0, "completion_tokens": 0}},
            ]
        )
        self.assertEqual(len(chunks), 1)

    def test_done_event_terminates_stream(self) -> None:
        chunks = _run_stream_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done"},
                {"type": "delta", "delta": "should-not-appear"},
            ]
        )

        contents = [c.message.content for c in chunks]
        self.assertEqual(contents, ["a"])

    def test_unknown_event_is_ignored(self) -> None:
        chunks = _run_stream_with_events(
            [
                {"type": "unknown_thing"},
                {"type": "delta", "delta": "a"},
                {"type": "done"},
            ]
        )
        self.assertEqual(len(chunks), 1)

    def test_invalid_json_line_is_skipped(self) -> None:
        chunks = _run_stream_with_raw_lines(
            [
                "data: not-json",
                f"data: {json.dumps({'type': 'delta', 'delta': 'a'})}",
                f"data: {json.dumps({'type': 'done'})}",
            ]
        )
        self.assertEqual(len(chunks), 1)


class StreamHttpFailureTests(unittest.TestCase):
    def test_non_200_raises_runtime_error(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_http_status(500, "bad gateway")
        self.assertIn("HTTP 500", str(ctx.exception))

    def test_non_json_error_body_is_not_reflected(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_http_status(503, "service unavailable")
        self.assertEqual(str(ctx.exception), "Backend LLM HTTP 503: Backend LLM HTTP 503")


class StreamIncompleteTerminationTests(unittest.TestCase):
    """断链守卫根因回归：上游关闭流却**未发 `done`** 终止事件时，proxy 必须主动
    抛出带 `upstream_disconnect` 标记的可重试错误，而不是静默把残缺响应当成功返回
    （否则 `ainvoke_with_retry` 永不触发，dev 实测任务静默终结）。同步 / 异步对称。
    """

    def test_sync_stream_without_done_raises_upstream_disconnect(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events([{"type": "delta", "delta": "partial"}])
        self.assertIn("upstream_disconnect", str(ctx.exception))

    def test_sync_empty_stream_raises_upstream_disconnect(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events([])
        self.assertIn("upstream_disconnect", str(ctx.exception))

    def test_async_stream_without_done_raises_upstream_disconnect(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_with_events([{"type": "delta", "delta": "partial"}])
        self.assertIn("upstream_disconnect", str(ctx.exception))

    def test_async_empty_stream_raises_upstream_disconnect(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_with_events([])
        self.assertIn("upstream_disconnect", str(ctx.exception))

    def test_marker_is_classified_retryable(self) -> None:
        """守卫文案必须能被 `classify_llm_error` 判为瞬时错误，否则重试不会发生。"""
        from app.agent.llm_retry import classify_llm_error

        exc = RuntimeError(stream_events_mod.STREAM_INCOMPLETE_ERROR_MSG)
        self.assertTrue(classify_llm_error(exc))


def _tool_call_event(name: str | None, args: str, index: int = 0) -> dict:
    """构造一帧 streaming tool_call delta 事件（OpenAI 协议形态）。"""
    function: dict = {"arguments": args}
    if name is not None:
        function["name"] = name
    return {
        "type": "delta",
        "tool_calls": [{"index": index, "id": f"call-{index}", "function": function}],
    }


class StreamIncompleteToolCallTests(unittest.TestCase):
    """P0-A 回归：`done` 抵达但 tool_call args 残缺时必须抛 `incomplete_tool_call`。

    根因场景（dev 实测）：Claude 巨型 `file_create` 的 `input_json` 流式输出
    被上游截断，但 DAB/model-hub 把提前收尾洗成正常 `done`——半截 args 若放行
    会被 `parse_arguments` 归一成 `{}`，LangGraph 判"无工具可执行"静默走 END。
    守卫错误带 `incomplete_tool_call` 标记，由 `classify_llm_error` 判为可重试。
    """

    def test_sync_truncated_json_args_raises_incomplete_tool_call(self) -> None:
        events = [
            _tool_call_event("file_create", '{"path": "a.html", "content": "<html>'),
            {"type": "done"},
        ]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertIn("incomplete_tool_call", str(ctx.exception))
        self.assertIn("file_create", str(ctx.exception))

    def test_sync_complete_json_args_passes(self) -> None:
        events = [
            _tool_call_event("file_create", '{"path": "a.html", '),
            _tool_call_event(None, '"content": "<html></html>"}'),
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)
        self.assertEqual(len(chunks), 2)

    def test_sync_critical_tool_empty_args_raises_missing_fields(self) -> None:
        """tool_use 块刚开始就被截断（只有工具名、args 全空）也必须判残缺。"""
        events = [_tool_call_event("file_create", ""), {"type": "done"}]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertIn("incomplete_tool_call", str(ctx.exception))
        self.assertIn("missing required fields", str(ctx.exception))

    def test_sync_critical_tool_missing_required_field_raises(self) -> None:
        """JSON 合法但缺必需字段（path 有了、content 整体丢失）同样判残缺。"""
        events = [
            _tool_call_event("file_modify", '{"path": "a.html"}'),
            {"type": "done"},
        ]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertIn("incomplete_tool_call", str(ctx.exception))

    def test_sync_non_critical_tool_empty_args_passes(self) -> None:
        """全可选参数工具（如 browser_close）空 args 是合法形态，不得误杀。"""
        events = [_tool_call_event("browser_close", ""), {"type": "done"}]
        chunks = _run_stream_with_events(events)
        self.assertEqual(len(chunks), 1)

    def test_sync_plain_text_stream_unaffected(self) -> None:
        events = [{"type": "delta", "delta": "hello"}, {"type": "done"}]
        chunks = _run_stream_with_events(events)
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].message.content, "hello")

    def test_async_truncated_json_args_raises_incomplete_tool_call(self) -> None:
        events = [
            _tool_call_event("file_create", '{"path": "a.html", "content": "<html>'),
            {"type": "done"},
        ]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_with_events(events)
        self.assertIn("incomplete_tool_call", str(ctx.exception))

    def test_async_complete_json_args_passes(self) -> None:
        events = [
            _tool_call_event("file_create", '{"path": "a.html", "content": "x"}'),
            {"type": "done"},
        ]
        chunks = _run_stream_async_with_events(events)
        self.assertEqual(len(chunks), 1)

    def test_incomplete_marker_is_classified_retryable(self) -> None:
        from app.agent.llm_retry import classify_llm_error

        exc = RuntimeError(stream_events_mod.TOOL_CALL_INCOMPLETE_ERROR_MSG.format(name="file_create", args_len=42))
        self.assertTrue(classify_llm_error(exc))

    def test_truncation_carries_signature_and_logs_done_metadata(self) -> None:
        """2026-10-26 实测形态：text_file 修改调用断在固定长度。异常带签名，日志带 done 元数据。"""
        from app.llm.proxy.tool_call_guard import IncompleteToolCallError

        args = '{"action": "modify", "path": "a.json", "old_text": "  \\"nav.cicd\\": \\"C'
        events = [
            _tool_call_event("text_file", args),
            {"type": "done", "stop_reason": "end_turn", "usage": {"output_tokens": 88}},
        ]
        with self.assertLogs("app.llm.proxy.tool_call_guard", level="WARNING") as logs:
            with self.assertRaises(IncompleteToolCallError) as ctx:
                _run_stream_with_events(events)
        self.assertEqual(ctx.exception.signature, ("text_file", len(args)))
        self.assertIn("incomplete_tool_call", str(ctx.exception))
        line = logs.output[0]
        self.assertIn("stop_reason=end_turn", line)
        self.assertIn("output_tokens=88", line)
        # 只记元数据，不落 args 正文。
        self.assertNotIn("nav.cicd", line)

    def test_text_file_empty_args_is_incomplete(self) -> None:
        events = [_tool_call_event("text_file", ""), {"type": "done"}]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertIn("missing required fields", str(ctx.exception))

    def test_text_file_read_without_path_passes(self) -> None:
        """text_file read 可只给 files，不能按 path 必填误杀。"""
        events = [
            _tool_call_event("text_file", '{"action": "read", "files": [{"path": "a.md"}]}'),
            {"type": "done"},
        ]
        chunks = _run_stream_with_events(events)
        self.assertEqual(len(chunks), 1)


class StreamAccountingUnavailableTests(unittest.TestCase):
    """计费不阻塞服务：DAB 用 `error{USAGE_ACCOUNTING_UNAVAILABLE}` 代替 `done` 收尾时，

    回答内容完整、用量已进 outbox；sidecar 必须按软终止处理（透传"结算待确认"旁路
    chunk 后正常结束），不能把整轮 agent 判失败——否则已流出的工具调用不会执行。
    """

    _ACCOUNTING_ERROR = {
        "type": "error",
        "error": "usage accounting unavailable",
        "code": "USAGE_ACCOUNTING_UNAVAILABLE",
        "settlement_event_uuid": "e" * 32,
        "attempt_id": "qrid:1",
    }

    def test_sync_text_then_accounting_error_finishes_with_pending_chunk(self) -> None:
        chunks = _run_stream_with_events([{"type": "delta", "delta": "hello"}, self._ACCOUNTING_ERROR])
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].message.content, "hello")
        pending = chunks[1].message.additional_kwargs["usage_accounting_pending"]
        self.assertEqual(pending["code"], "USAGE_ACCOUNTING_UNAVAILABLE")
        self.assertEqual(pending["settlement_event_uuid"], "e" * 32)
        self.assertEqual(pending["attempt_id"], "qrid:1")

    def test_sync_tool_call_then_accounting_error_keeps_tool_call(self) -> None:
        """工具调用已完整流出：必须放行让图继续执行，而不是被计费抖动打断。"""
        events = [
            _tool_call_event("file_create", '{"path": "a.html", "content": "x"}'),
            self._ACCOUNTING_ERROR,
        ]
        chunks = _run_stream_with_events(events)
        self.assertEqual(len(chunks), 2)
        self.assertTrue(chunks[0].message.tool_call_chunks)
        self.assertIn("usage_accounting_pending", chunks[1].message.additional_kwargs)

    def test_sync_truncated_tool_call_then_accounting_error_still_raises_incomplete(self) -> None:
        """软终止不放松完整性校验：半截 args 依旧按 incomplete_tool_call 处理。"""
        events = [
            _tool_call_event("file_create", '{"path": "a.html", "content": "<html>'),
            self._ACCOUNTING_ERROR,
        ]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertIn("incomplete_tool_call", str(ctx.exception))

    def test_sync_other_error_codes_still_raise(self) -> None:
        events = [
            {"type": "delta", "delta": "hello"},
            {"type": "error", "error": "quota", "code": "QUOTA_EXHAUSTED"},
        ]
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_with_events(events)
        self.assertEqual(ctx.exception.info.code, "QUOTA_EXHAUSTED")  # type: ignore[attr-defined]

    def test_sync_accounting_error_without_event_uuid_still_soft_terminates(self) -> None:
        events = [
            {"type": "delta", "delta": "hi"},
            {"type": "error", "error": "usage accounting unavailable", "code": "USAGE_ACCOUNTING_UNAVAILABLE"},
        ]
        chunks = _run_stream_with_events(events)
        pending = chunks[-1].message.additional_kwargs["usage_accounting_pending"]
        self.assertEqual(pending, {"code": "USAGE_ACCOUNTING_UNAVAILABLE"})

    def test_async_accounting_error_finishes_with_pending_chunk(self) -> None:
        chunks = _run_stream_async_with_events([{"type": "delta", "delta": "hello"}, self._ACCOUNTING_ERROR])
        self.assertEqual(len(chunks), 2)
        self.assertIn("usage_accounting_pending", chunks[1].message.additional_kwargs)

    def test_accounting_error_is_not_auto_retried(self) -> None:
        """不重发：重发会让上游模型重复执行并重复计费。"""
        from app.agent.llm_retry import classify_llm_error
        from app.llm.proxy.errors import error_from_event

        self.assertFalse(classify_llm_error(error_from_event(self._ACCOUNTING_ERROR)))


class AsyncStreamEventMappingTests(unittest.TestCase):
    """`run_stream_async` 必须与同步 `run_stream` 行为 1:1（共用
    `_iter_event_chunks`），只是底层用 `httpx.AsyncClient` + `aiter_lines()`，
    让 asyncio 取消能真正落到 socket。这里锁住等价性。"""

    def test_delta_yields_text_chunk(self) -> None:
        chunks = _run_stream_async_with_events([{"type": "delta", "delta": "hi"}, {"type": "done"}])
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].message.content, "hi")

    def test_delta_with_tool_calls_emits_tool_call_chunk(self) -> None:
        evt = {
            "type": "delta",
            "tool_calls": [
                {
                    "index": 0,
                    "id": "call-1",
                    "function": {"name": "fs", "arguments": '{"a":1}'},
                }
            ],
        }
        chunks = _run_stream_async_with_events([evt, {"type": "done"}])
        self.assertEqual(len(chunks), 1)
        tc_chunks = chunks[0].message.tool_call_chunks
        self.assertEqual(len(tc_chunks), 1)
        self.assertEqual(tc_chunks[0]["id"], "call-1")
        self.assertEqual(tc_chunks[0]["name"], "fs")
        self.assertEqual(tc_chunks[0]["args"], '{"a":1}')

    def test_thinking_chunk_uses_additional_kwargs(self) -> None:
        chunks = _run_stream_async_with_events([{"type": "thinking", "delta": "reasoning"}, {"type": "done"}])
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].message.additional_kwargs.get("thinking"), "reasoning")

    def test_error_event_raises_runtime_error(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_with_events([{"type": "error", "error": "boom"}, {"type": "done"}])
        self.assertIn("boom", str(ctx.exception))

    def test_done_event_with_thinking_blocks_emits_final_chunk(self) -> None:
        blocks = [{"type": "thinking", "thinking": "t", "signature": "s"}]
        chunks = _run_stream_async_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "thinking_blocks": blocks},
            ]
        )
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].message.content, "a")
        self.assertEqual(chunks[1].message.additional_kwargs.get("thinking_blocks"), blocks)

    def test_done_event_terminates_stream(self) -> None:
        chunks = _run_stream_async_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done"},
                {"type": "delta", "delta": "should-not-appear"},
            ]
        )
        contents = [c.message.content for c in chunks]
        self.assertEqual(contents, ["a"])

    def test_done_event_with_usage_emits_usage_metadata_chunk(self) -> None:
        chunks = _run_stream_async_with_events(
            [
                {"type": "delta", "delta": "a"},
                {"type": "done", "usage": {"prompt_tokens": 7, "completion_tokens": 3}},
            ]
        )
        self.assertEqual(len(chunks), 2)
        um = chunks[1].message.usage_metadata
        self.assertEqual(um["input_tokens"], 7)
        self.assertEqual(um["output_tokens"], 3)
        self.assertEqual(um["total_tokens"], 10)

    def test_non_200_raises_runtime_error(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_http_status(500, "bad gateway")
        self.assertIn("HTTP 500", str(ctx.exception))

    def test_non_json_error_body_is_not_reflected(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            _run_stream_async_http_status(503, "service unavailable")
        self.assertEqual(str(ctx.exception), "Backend LLM HTTP 503: Backend LLM HTTP 503")


class BuildExtraTests(unittest.TestCase):
    def test_normalizes_tools_at_outbound_boundary(self) -> None:
        tool = {"type": "function", "function": {"name": "fs"}}
        out = _build_extra({"tools": [tool]})
        self.assertEqual(
            out["tools"][0]["function"]["parameters"],
            {"type": "object", "properties": {}},
        )

    def test_passes_through_tool_choice(self) -> None:
        out = _build_extra({"tool_choice": "auto"})
        self.assertEqual(out["tool_choice"], "auto")

    def test_empty_kwargs_yield_empty_extra(self) -> None:
        self.assertEqual(_build_extra({}), {})

    def test_tool_choice_none_string_is_passed_through(self) -> None:
        """A4 修复：`"none"` 是 OpenAI 协议的合法值（明确禁用工具），不能被
        truthy 检查吞掉。"""
        out = _build_extra({"tool_choice": "none"})
        self.assertEqual(out["tool_choice"], "none")

    def test_tool_choice_function_object_is_passed_through(self) -> None:
        """显式选定某个函数：`{"type":"function","function":{...}}` 也是合法值。"""
        choice = {"type": "function", "function": {"name": "fs"}}
        out = _build_extra({"tool_choice": choice})
        self.assertEqual(out["tool_choice"], choice)

    def test_tool_choice_python_none_is_dropped(self) -> None:
        """只有 Python `None` 视为"未提供"——`tool_choice` 字段不进 extra。"""
        self.assertNotIn("tool_choice", _build_extra({"tool_choice": None}))


class BuildParamsTests(unittest.TestCase):
    def test_empty_kwargs_no_stop_yields_empty_params(self) -> None:
        """默认链路（开关开启、无 stop）：params 保持空，行为与旧版一致。"""
        self.assertEqual(_build_params({}, None), {})

    def test_stop_passes_through(self) -> None:
        self.assertEqual(_build_params({}, ["STOP"]), {"stop": ["STOP"]})

    def test_thinking_disabled_passes_through(self) -> None:
        """深度思考关闭：agent_node 绑定 thinking="disabled"，落到 params。"""
        self.assertEqual(_build_params({"thinking": "disabled"}, None), {"thinking": "disabled"})

    def test_thinking_and_stop_coexist(self) -> None:
        out = _build_params({"thinking": "disabled"}, ["STOP"])
        self.assertEqual(out, {"stop": ["STOP"], "thinking": "disabled"})

    def test_falsy_thinking_is_dropped(self) -> None:
        """开关开启时不绑定 thinking kwarg；即便传入空值也不进 params。"""
        self.assertNotIn("thinking", _build_params({"thinking": ""}, None))
        self.assertNotIn("thinking", _build_params({"thinking": None}, None))


class NonRetryableCodesLockTest(unittest.TestCase):
    def test_lock_value(self) -> None:
        self.assertEqual(NON_RETRYABLE_CODES, frozenset({401, 403, 404, 422}))


class AttemptIdPerRequestTests(unittest.TestCase):
    """attempt_id 与 quota_request_id 解耦（修复清单 2026-09-10 第 1 项，P0）。

    DAB 用 `sha256(attempt_id)[:16] + sha256(payload)` 派生 Idempotency-Key；网关对
    流式请求同 key 再来一律 409。所以同一 payload 的重发必须换 attempt_id，唯一例外
    是一个字节都没发出去的 ConnectError / ConnectTimeout。
    """

    _QUOTA_ID = "d578f96f-f18f-4a02-b39d-e05bdfdbec9a"
    _MESSAGES = [HumanMessage(content="hi")]

    def setUp(self) -> None:
        from app.llm.proxy.context import AttemptTracker, current_attempt_tracker, current_quota_request_id

        self._tokens = (
            current_quota_request_id.set(self._QUOTA_ID),
            current_attempt_tracker.set(AttemptTracker()),
        )
        self._reset = (current_quota_request_id, current_attempt_tracker)

    def tearDown(self) -> None:
        for var, token in zip(reversed(self._reset), reversed(self._tokens), strict=True):
            var.reset(token)

    def _seen_payloads(self, handler: Callable[[httpx.Request, list[dict]], httpx.Response]) -> list[dict]:
        seen: list[dict] = []

        def wrapped(req: httpx.Request) -> httpx.Response:
            payload = json.loads(req.content)
            seen.append(payload)
            return handler(req, seen)

        transport = _make_mock_transport(wrapped)

        async def _attempt_once() -> None:
            async for _ in stream_mod.run_stream_async(
                base_url="http://test",
                token="t",
                device_uuid="test-device",
                model_key="test-model",
                messages=self._MESSAGES,
                stop=None,
                kwargs={},
            ):
                pass

        async def _run_twice() -> None:
            for _ in range(2):
                try:
                    await _attempt_once()
                except Exception:
                    pass

        with patch.object(stream_mod.httpx, "AsyncClient", side_effect=_patched_async_client_factory(transport)):
            asyncio.run(_run_twice())
        return seen

    def test_dab_error_frame_then_resend_changes_attempt_id_but_keeps_quota_request_id(self) -> None:
        error_body = _make_sse_body(
            [{"type": "error", "code": "PROVIDER_READ_TIMEOUT", "retryable": True, "message": "slow"}]
        )
        done_body = _make_sse_body([{"type": "done"}])

        def handler(_req: httpx.Request, seen: list[dict]) -> httpx.Response:
            return httpx.Response(200, content=error_body if len(seen) == 1 else done_body)

        seen = self._seen_payloads(handler)
        self.assertEqual(len(seen), 2)
        self.assertEqual(seen[0]["quota_request_id"], self._QUOTA_ID)
        self.assertEqual(seen[1]["quota_request_id"], self._QUOTA_ID)
        self.assertNotEqual(seen[0]["attempt_id"], seen[1]["attempt_id"])
        self.assertEqual(seen[0]["attempt_id"], f"{self._QUOTA_ID}:1")
        self.assertEqual(seen[1]["attempt_id"], f"{self._QUOTA_ID}:2")

    def test_http_5xx_then_resend_changes_attempt_id(self) -> None:
        def handler(_req: httpx.Request, seen: list[dict]) -> httpx.Response:
            if len(seen) == 1:
                return httpx.Response(502, content=b'{"detail":"bad gateway"}')
            return httpx.Response(200, content=_make_sse_body([{"type": "done"}]))

        seen = self._seen_payloads(handler)
        self.assertEqual(len(seen), 2)
        self.assertNotEqual(seen[0]["attempt_id"], seen[1]["attempt_id"])

    def test_connect_error_then_resend_reuses_attempt_id(self) -> None:
        def handler(req: httpx.Request, seen: list[dict]) -> httpx.Response:
            if len(seen) == 1:
                raise httpx.ConnectError("refused", request=req)
            return httpx.Response(200, content=_make_sse_body([{"type": "done"}]))

        seen = self._seen_payloads(handler)
        self.assertEqual(len(seen), 2)
        self.assertEqual(seen[0]["attempt_id"], seen[1]["attempt_id"])
        self.assertEqual(seen[0]["quota_request_id"], self._QUOTA_ID)

    def test_successful_request_never_lets_the_next_one_reuse_attempt_id(self) -> None:
        def handler(_req: httpx.Request, _seen: list[dict]) -> httpx.Response:
            return httpx.Response(200, content=_make_sse_body([{"type": "done"}]))

        seen = self._seen_payloads(handler)
        self.assertEqual(len(seen), 2)
        self.assertNotEqual(seen[0]["attempt_id"], seen[1]["attempt_id"])

    def test_concurrent_distinct_payloads_get_distinct_attempt_ids_even_after_connect_error(self) -> None:
        """并发的不同请求（子 agent / harness 辅助节点）不得互相沿用 attempt_id。"""
        from app.llm.proxy.context import acquire_attempt_id, finish_attempt

        first = acquire_attempt_id(self._QUOTA_ID, "fp-a")
        finish_attempt("fp-a", reached_backend=False)  # A 连接失败，等待重发
        second = acquire_attempt_id(self._QUOTA_ID, "fp-b")  # B 是另一份 payload
        self.assertNotEqual(first, second)
        self.assertEqual(acquire_attempt_id(self._QUOTA_ID, "fp-a"), first)  # A 重发沿用
        finish_attempt("fp-a", reached_backend=True)
        self.assertNotEqual(acquire_attempt_id(self._QUOTA_ID, "fp-a"), first)  # 到达后必须换

    def test_attempt_id_stays_within_dab_limit(self) -> None:
        from app.llm.proxy.context import ATTEMPT_ID_MAX_LEN, acquire_attempt_id

        oversized = "q" * 200
        attempt_id = acquire_attempt_id(oversized, "fp")
        self.assertLessEqual(len(attempt_id), ATTEMPT_ID_MAX_LEN)
        self.assertTrue(attempt_id.endswith(":1"))


class ResolveApiBaseTests(unittest.TestCase):
    """DAB 源站只认租约携带的那一个，缺失即 fail-fast。

    没有全局 config 回落：回落会让"新 token 打到旧源站"成为可达状态，而那类错配
    的表现就是一次难以复现的 401。缺失时给出可诊断错误，而不是让 httpx 在底层抛
    cryptic 的 UnsupportedProtocol。
    """

    def test_missing_lease_origin_raises_clear_error(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            request_mod._resolve_api_base("")
        self.assertEqual(str(ctx.exception), request_mod.BACKEND_URL_NOT_CONFIGURED_MSG)

    def test_lease_origin_is_the_only_source(self) -> None:
        out = request_mod._resolve_api_base("http://10.0.0.91:5014")
        self.assertEqual(out, "http://10.0.0.91:5014/api/v1/desktop-agent")


if __name__ == "__main__":
    unittest.main()
