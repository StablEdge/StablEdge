"""本地核心推理：与 `app.llm.proxy.stream` 同签名的四个入口（stream / non-stream × sync / async）。

组件化以后（对齐稿 v0.1 §8.1.2、§9.2）核心是 sidecar 进程里的 MH 组件，直接调 `core.client` 装上的
客户端，不再有本机 HTTP / SSE。组包仍走 `proxy.request._build_request_payload_with_fingerprint`
（与 DAB 路径同一份 payload、同一份抓包），再由 `core.request.messages_body` 转成 messages 请求体；
流按 `core.frames` 翻成内部事件后交给 `stream_events._iter_event_chunks`，下游（tool_call 守卫、usage、
thinking 回送）一行不改。

- 入口签名里的 `base_url / token / device_uuid` 只为和 DAB 入口同签名（`core.routing.pick` 原样替换），这里不用。
- 组件的失败（`CoreError`）按 CommonResponse 错误体走原来的分类，缺 `retryable` 时按码表补
  （`core.errors.with_inferred_retryable`）。
- 取消语义与 DAB 路径相同：异步版的 `CancelledError` 落在组件流的 `__anext__`，关流即取消上游。
- 上游空闲超时由组件自己把住（它直接连上游）；这里不再按行计时。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterable, Iterator
from contextlib import aclosing
from typing import Any, Final

import httpx

from app.llm.proxy.auth_revoked import http_error_from_response
from app.llm.proxy.constants import MAX_TOKENS_STOP_FIELD
from app.llm.proxy.context_dump import message_usage, note_capture_tool_deltas, note_capture_usage
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.request import _build_request_payload_with_fingerprint, _capture_request_payload
from app.llm.proxy.stream import _attempt_scope, _noted_result, _schema_required
from app.llm.proxy.stream_events import (
    _STREAM_DONE,
    STREAM_INCOMPLETE_ERROR_MSG,
    _chat_result_from_generate_data,
    _iter_event_chunks,
)
from app.primitives.messages import BaseMessage
from app.primitives.outputs import ChatGenerationChunk, ChatResult

from . import client as core_client
from .client import CallContext, CoreError
from .errors import image_error_scope, mark_internal_retried, with_inferred_retryable
from .frames import atranslate, translate
from .request import call_context, messages_body
from .response import generate_data

#: 抓包与错误对象里记的「地址」：组件在进程内，没有真实 URL。
CORE_MESSAGES_TARGET: Final = "me-core://messages"


def core_http_error(response: httpx.Response) -> BackendProxyHttpError:
    """CommonResponse 错误响应 → 推理错误（缺 `retryable` 时按码表补）。"""
    return with_inferred_retryable(http_error_from_response(response))


def error_response(error: CoreError) -> httpx.Response:
    """组件失败 → 等价的 CommonResponse 错误响应（旁路调用点仍按 `httpx.Response` 判状态）。"""
    request = httpx.Request("POST", CORE_MESSAGES_TARGET)
    return httpx.Response(error.status, json=error.body(), request=request)


def core_error(error: CoreError) -> BackendProxyHttpError:
    return core_http_error(error_response(error))


def _prepare(model_key: str, messages, kwargs, stop, *, stream: bool):
    payload, fingerprint = _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)
    capture = _capture_request_payload(CORE_MESSAGES_TARGET, payload, stream=stream)
    return payload, fingerprint, capture, messages_body(payload, stream=stream), call_context(payload)


def _translated(
    events: Iterable[dict[str, Any]], acc: dict[int, dict], schema_required: Any, capture: Any
) -> Iterator[tuple[Any, str | None]]:
    """内部事件 → `(chunk, token_text)`；核心标了「内部已重试」的错误把标记挂到异常上。"""
    for event in events:
        note_capture_tool_deltas(capture, event)
        try:
            yield from _iter_event_chunks(event, acc, schema_required)
        except RuntimeError as exc:
            mark_internal_retried(exc, event)
            raise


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
    payload, fingerprint, capture, body, ctx = _prepare(model_key, messages, kwargs, stop, stream=False)
    with _attempt_scope(fingerprint), image_error_scope(body):
        try:
            reply = core_client.call_sync(lambda client: client.messages(body, ctx=ctx))
        except CoreError as exc:
            raise core_error(exc) from exc
        data = generate_data(reply)
    return _noted_result(capture, _chat_result_from_generate_data(data), payload)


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
    payload, fingerprint, capture, body, ctx = _prepare(model_key, messages, kwargs, stop, stream=False)
    with _attempt_scope(fingerprint), image_error_scope(body):
        try:
            reply = await core_client.current().messages(body, ctx=ctx)
        except CoreError as exc:
            raise core_error(exc) from exc
        data = generate_data(reply)
    return _noted_result(capture, _chat_result_from_generate_data(data), payload)


def _stream_events_sync(
    body: dict[str, Any], ctx: CallContext, max_tokens_stop: str | None = None
) -> Iterator[dict[str, Any]]:
    try:
        yield from translate(
            core_client.iterate_sync(lambda client: client.messages_stream(body, ctx=ctx)),
            max_tokens_stop=max_tokens_stop,
        )
    except CoreError as exc:
        raise core_error(exc) from exc


async def _stream_events(
    body: dict[str, Any], ctx: CallContext, max_tokens_stop: str | None = None
) -> AsyncIterator[dict[str, Any]]:
    try:
        async with aclosing(core_client.current().messages_stream(body, ctx=ctx)) as events:
            async for item in atranslate(events, max_tokens_stop=max_tokens_stop):
                yield item
    except CoreError as exc:
        raise core_error(exc) from exc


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
    """同步流：只给非异步调用方；异步上下文用 `run_stream_async`（取消才能落到组件）。"""
    payload, fingerprint, capture, body, ctx = _prepare(model_key, messages, kwargs, stop, stream=True)
    acc: dict[int, dict] = {}
    schema_required = _schema_required(payload)
    with _attempt_scope(fingerprint), image_error_scope(body):
        events = _stream_events_sync(body, ctx, payload.get(MAX_TOKENS_STOP_FIELD))
        for chunk, _token_text in _translated(events, acc, schema_required, capture):
            if chunk is _STREAM_DONE:
                return
            note_capture_usage(capture, message_usage(chunk.message))
            yield chunk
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
    """异步流（sidecar 实际走的路径）。"""
    payload, fingerprint, capture, body, ctx = _prepare(model_key, messages, kwargs, stop, stream=True)
    acc: dict[int, dict] = {}
    schema_required = _schema_required(payload)
    with _attempt_scope(fingerprint), image_error_scope(body):
        async with aclosing(_stream_events(body, ctx, payload.get(MAX_TOKENS_STOP_FIELD))) as events:
            async for event in events:
                for chunk, _token_text in _translated((event,), acc, schema_required, capture):
                    if chunk is _STREAM_DONE:
                        return
                    note_capture_usage(capture, message_usage(chunk.message))
                    yield chunk
    raise RuntimeError(STREAM_INCOMPLETE_ERROR_MSG)
