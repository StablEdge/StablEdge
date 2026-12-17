"""Backend LLM proxy 的 stream / non-stream 解析。

`backend_proxy_model.py` 的 `_stream_impl` / `_generate` 内部逻辑迁出，
保持 LangChain 行为 1:1：

- **non-stream** (`run_generate` / `run_generate_async`)：POST
  `/api/v1/desktop-agent/llm/chat`，connect/read 分项超时（见
  `constants.NON_STREAM_*`）。
- **stream** (`run_stream` / `run_stream_async`)：POST
  `/api/v1/desktop-agent/llm/chat/stream`，connect/read 分项超时（read 为
  看门狗阈值，被 DAB 心跳喂活，见 `constants.STREAM_*`），按 `delta` /
  `thinking` / `error` / `done` 四种事件转 `ChatGenerationChunk`；
  `tool_call_chunks` 的 `id` / `name` 允许 `None`（LangChain 在聚合时把
  `None` 与已有值合并而不是覆盖）。
- `NON_RETRYABLE_CODES`：401/403/404/422 这几类业务错误的锁值。首帧前降级
  已收敛为"只降级流式通道故障"（`stream_fallback.allows_non_stream_fallback`），
  任何明确 HTTP 状态都不再降级，这组值只保留作契约锁。
- `attempt_id`：每次实际发出的请求唯一（`quota_request_id:seq`），与按回合
  固定的 `quota_request_id` 解耦；仅 ConnectError / ConnectTimeout（未到达
  DAB）允许同 payload 重发时沿用。详见 `context.AttemptTracker` 与
  `_attempt_scope`。

**同步 / 异步双实现（取消贯通 P0）**：

`run_stream`（同步 `httpx.Client`）保留给非异步调用方与既有单测；`run_stream_async`
（`httpx.AsyncClient`）是 sidecar 实际跑的路径。两者共享 `_iter_event_chunks`（单点解析
tool_call / delta / thinking / done），差异是 transport（`iter_lines` vs `aiter_lines`，异步版经
`stall_watch.watch_lines` 包一层，时钟跳变后卡住的读提前断开）与 token 回调（同步 vs `await`）。

走原生异步流的关键收益：`asyncio` 取消（`iterate_until_cancel` 注入的
`CancelledError`）能真正打断 `aiter_lines()` 的 socket 读、退出
`async with client.stream(...)` 从而关闭 sidecar→DAB 连接，把整条下游链
（DAB→MH→provider）一起带停。同步版在线程池里跑阻塞读，取消信号到不了
socket，所以**不要**在异步上下文里用 `run_stream`。

输出上限（max_tokens）不设置、不发送、不处理截断：由 model-hub 自主决定。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import aclosing, contextmanager
from pathlib import Path
from typing import Any

import httpx

from app.llm.cloud_http import cloud_client
from app.primitives.messages import BaseMessage
from app.primitives.outputs import ChatGenerationChunk, ChatResult

from .auth_revoked import http_error_from_response
from .constants import (
    NON_STREAM_CONNECT_TIMEOUT_SEC,
    NON_STREAM_READ_TIMEOUT_SEC,
    STREAM_CONNECT_TIMEOUT_SEC,
    STREAM_READ_TIMEOUT_SEC,
)
from .context import finish_attempt
from .context_dump import message_usage, note_capture_tool_deltas, note_capture_usage
from .request import (
    _build_request_payload_with_fingerprint,
    _capture_request_payload,
    _request_headers,
    _resolve_api_base,
)
from .required_tool_args import RequiredArgs, required_fields_by_tool
from .stall_watch import watch_lines
from .stream_events import (
    _STREAM_DONE,
    STREAM_INCOMPLETE_ERROR_MSG,
    _chat_result_from_generate_data,
    _iter_event_chunks,
    _parse_sse_line,
)
from .tool_call_guard import raise_if_result_tool_calls_incomplete

NON_RETRYABLE_CODES = frozenset({401, 403, 404, 422})


@contextmanager
def _attempt_scope(fingerprint: str | None) -> Iterator[None]:
    """一次实际 DAB 请求的 attempt 生命周期。

    退出时向 `AttemptTracker` 登记本次 attempt 是否到达过后端：只有
    `httpx.ConnectError` / `httpx.ConnectTimeout`（一个字节都没发出去）才允许下一次
    同 payload 重发沿用本次 `attempt_id`；收到 DAB error 帧 / HTTP 4xx-5xx / 读超时 /
    连接中断 / 正常完成 / 取消，都视为已到达，下一次必须换新。
    """
    if fingerprint is None:
        yield
        return
    reached_backend = True
    try:
        yield
    except (httpx.ConnectError, httpx.ConnectTimeout):
        reached_backend = False
        raise
    finally:
        finish_attempt(fingerprint, reached_backend=reached_backend)


def run_generate(
    *,
    base_url: str,
    token: str,
    device_uuid: str,
    model_key: str,
    messages: list[BaseMessage],
    stop: list[str] | None,
    kwargs: dict,
) -> ChatResult:
    """Non-streaming inference via the configured desktopAgentBackend API."""
    api_base = _resolve_api_base(base_url)
    url = f"{api_base}/llm/chat"
    payload, fingerprint = _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)
    capture = _capture_request_payload(url, payload, stream=False)

    timeout = httpx.Timeout(NON_STREAM_READ_TIMEOUT_SEC, connect=NON_STREAM_CONNECT_TIMEOUT_SEC)
    with _attempt_scope(fingerprint), httpx.Client(timeout=timeout) as client:
        resp = client.post(
            url,
            json=payload,
            headers=_request_headers(token, device_uuid),
        )
        if resp.status_code < 200 or resp.status_code >= 300:
            raise http_error_from_response(resp)
        data = resp.json()

    return _noted_result(capture, _chat_result_from_generate_data(data), payload)


def _schema_required(payload: dict[str, Any]) -> dict[str, RequiredArgs]:
    """本次请求发出的工具 → 必需字段；流式 done 边界与非流式结果据此判定空参数 / 缺字段。"""
    extra = payload.get("extra")
    return required_fields_by_tool(extra.get("tools") if isinstance(extra, dict) else None)


def _noted_result(capture: Path | None, result: ChatResult, payload: dict[str, Any]) -> ChatResult:
    message = result.generations[0].message if result.generations else None
    note_capture_usage(capture, message_usage(message))
    raise_if_result_tool_calls_incomplete(message, _schema_required(payload))
    return result


async def run_generate_async(
    *,
    base_url: str,
    token: str,
    device_uuid: str,
    model_key: str,
    messages: list[BaseMessage],
    stop: list[str] | None,
    kwargs: dict,
) -> ChatResult:
    """Non-streaming inference (async) via the configured desktopAgentBackend API.

    与 `run_generate` 行为 1:1，只是用 `httpx.AsyncClient`，让取消能落到 socket。
    """
    api_base = _resolve_api_base(base_url)
    url = f"{api_base}/llm/chat"
    payload, fingerprint = _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)
    capture = _capture_request_payload(url, payload, stream=False)

    timeout = httpx.Timeout(NON_STREAM_READ_TIMEOUT_SEC, connect=NON_STREAM_CONNECT_TIMEOUT_SEC)
    with _attempt_scope(fingerprint):
        async with cloud_client(timeout=timeout) as client:
            resp = await client.post(
                url,
                json=payload,
                headers=_request_headers(token, device_uuid),
            )
            if resp.status_code < 200 or resp.status_code >= 300:
                raise http_error_from_response(resp)
            data = resp.json()

    return _noted_result(capture, _chat_result_from_generate_data(data), payload)


def run_stream(
    *,
    base_url: str,
    token: str,
    device_uuid: str,
    model_key: str,
    messages: list[BaseMessage],
    stop: list[str] | None,
    kwargs: dict,
) -> Iterator[ChatGenerationChunk]:
    """Streaming inference via the configured desktopAgentBackend API（同步）。

    保留给非异步调用方与既有 MockTransport 单测。**异步上下文请用
    `run_stream_async`**——同步阻塞读取无法被 asyncio 取消打断。
    """
    api_base = _resolve_api_base(base_url)
    url = f"{api_base}/llm/chat/stream"
    payload, fingerprint = _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)
    capture = _capture_request_payload(url, payload, stream=True)

    tool_call_acc: dict[int, dict] = {}
    schema_required = _schema_required(payload)

    timeout = httpx.Timeout(STREAM_READ_TIMEOUT_SEC, connect=STREAM_CONNECT_TIMEOUT_SEC)
    with _attempt_scope(fingerprint), httpx.Client(timeout=timeout) as client:
        with client.stream(
            "POST",
            url,
            json=payload,
            headers=_request_headers(token, device_uuid),
        ) as resp:
            if resp.status_code != 200:
                resp.read()
                raise http_error_from_response(resp)
            done = False
            for line in resp.iter_lines():
                event = _parse_sse_line(line)
                if event is None:
                    continue
                note_capture_tool_deltas(capture, event)
                for chunk, _token_text in _iter_event_chunks(event, tool_call_acc, schema_required):
                    if chunk is _STREAM_DONE:
                        done = True
                        break
                    note_capture_usage(capture, message_usage(chunk.message))
                    yield chunk
                if done:
                    break
            if not done:
                raise RuntimeError(STREAM_INCOMPLETE_ERROR_MSG)


async def run_stream_async(
    *,
    base_url: str,
    token: str,
    device_uuid: str,
    model_key: str,
    messages: list[BaseMessage],
    stop: list[str] | None,
    kwargs: dict,
) -> AsyncIterator[ChatGenerationChunk]:
    """Streaming inference via the configured desktopAgentBackend API（原生异步）。

    与 `run_stream` 行为 1:1（共用 `_iter_event_chunks`），区别仅在
    transport（`httpx.AsyncClient` + `aiter_lines()`）。分片事件由 `model_bus` 统一发。

    取消语义：当上游（`iterate_until_cancel`）取消消费本异步生成器时，
    `aiter_lines()` 处会抛 `CancelledError`，`async with client.stream(...)`
    随之退出并关闭到 DAB 的连接——DAB 检测到客户端断开后会取消其对 MH 的
    上游、MH 再取消对 provider 的上游，整条链一起带停。
    """
    api_base = _resolve_api_base(base_url)
    url = f"{api_base}/llm/chat/stream"
    payload, fingerprint = _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)
    capture = _capture_request_payload(url, payload, stream=True)

    tool_call_acc: dict[int, dict] = {}
    schema_required = _schema_required(payload)

    timeout = httpx.Timeout(STREAM_READ_TIMEOUT_SEC, connect=STREAM_CONNECT_TIMEOUT_SEC)
    with _attempt_scope(fingerprint):
        async with cloud_client(timeout=timeout) as client:
            async with client.stream(
                "POST",
                url,
                json=payload,
                headers=_request_headers(token, device_uuid),
            ) as resp:
                if resp.status_code != 200:
                    await resp.aread()
                    raise http_error_from_response(resp)
                done = False
                async with aclosing(watch_lines(resp.aiter_lines(), resp.request)) as lines:
                    async for line in lines:
                        event = _parse_sse_line(line)
                        if event is None:
                            continue
                        note_capture_tool_deltas(capture, event)
                        for chunk, _token_text in _iter_event_chunks(event, tool_call_acc, schema_required):
                            if chunk is _STREAM_DONE:
                                done = True
                                break
                            note_capture_usage(capture, message_usage(chunk.message))
                            yield chunk
                        if done:
                            break
                if not done:
                    raise RuntimeError(STREAM_INCOMPLETE_ERROR_MSG)
