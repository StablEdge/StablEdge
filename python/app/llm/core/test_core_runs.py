"""`core.runs` / `core.routing`：进程内组件的推理往返、错误分类与按租约选路。"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Iterator, Mapping
from typing import Any

import pytest

from app.credentials.lease import ME_LOCAL_AUTH_CONTEXT, CredentialLease, local_core_lease
from app.llm.core import client as core_client
from app.llm.core import constants as c
from app.llm.core import routing
from app.llm.core import runs as runs_mod
from app.llm.core.client import CallContext, CoreError, StreamEvent
from app.llm.core.errors import was_internal_retried
from app.llm.proxy import stream as dab_runs
from app.llm.proxy.errors import BackendProxyHttpError
from app.primitives.messages import HumanMessage


class FakeCore:
    """按脚本回帧的组件替身；记下收到的请求体和调用归属。"""

    def __init__(self, frames: list[dict[str, Any]] | None = None, error: CoreError | None = None) -> None:
        self.frames = frames or []
        self.error = error
        self.bodies: list[dict[str, Any]] = []
        self.contexts: list[CallContext] = []
        self.closed = False

    def public_models(self) -> list[dict[str, Any]]:
        return [{"model_id": "a", "display_name": "A"}]

    async def messages(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]:
        self.bodies.append(dict(body))
        self.contexts.append(ctx)
        if self.error is not None:
            raise self.error
        return {
            "content": [{"type": "text", "text": "hello"}],
            "stop_reason": "end_turn",
            "usage": {"input_tokens": 3, "output_tokens": 1},
        }

    async def messages_stream(self, body: Mapping[str, Any], *, ctx: CallContext) -> AsyncIterator[StreamEvent]:
        self.bodies.append(dict(body))
        self.contexts.append(ctx)
        if self.error is not None:
            raise self.error
        try:
            for frame in self.frames:
                yield StreamEvent(str(frame.get("type")), frame)
        finally:
            self.closed = True


_TEXT_FRAMES = [
    {"type": "message_start", "message": {"usage": {"input_tokens": 9}}},
    {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}},
    {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 2}},
    {"type": "message_stop"},
]


@pytest.fixture(autouse=True)
def _no_client() -> Iterator[None]:
    core_client.clear()
    yield
    core_client.clear()


_ARGS: dict[str, Any] = {
    "base_url": "",
    "token": "",
    "device_uuid": "",
    "model_key": "m-1",
    "messages": [HumanMessage(content="hi")],
    "stop": None,
    "kwargs": {},
}


def _stream(core: FakeCore) -> list:
    async def go() -> list:
        core_client.install(core)
        return [chunk async for chunk in runs_mod.run_stream_async(**_ARGS)]

    return asyncio.run(go())


def test_stream_sends_messages_body_and_yields_text_and_usage() -> None:
    core = FakeCore(_TEXT_FRAMES)
    chunks = _stream(core)
    body = core.bodies[0]
    assert body["model"] == "m-1" and body["stream"] is True
    assert "quota_request_id" not in body and "max_tokens" not in body
    assert "".join(str(ch.message.content) for ch in chunks) == "ok"
    usage = next(ch.message.response_metadata["usage"] for ch in chunks if ch.message.response_metadata.get("usage"))
    assert usage["input_tokens"] == 9 and usage["output_tokens"] == 2
    assert core.closed


def test_stream_without_terminal_frame_is_upstream_disconnect() -> None:
    with pytest.raises(RuntimeError, match="upstream_disconnect"):
        _stream(FakeCore([{"type": "message_start", "message": {}}]))


def test_error_frame_marks_internal_retry() -> None:
    frame = {"type": "error", "error": {"type": "overloaded_error", "message": "busy", "internal_retried": True}}
    with pytest.raises(RuntimeError) as info:
        _stream(FakeCore([frame]))
    assert was_internal_retried(info.value)


def test_core_errors_keep_code_and_infer_retryable() -> None:
    error = CoreError("PROVIDER_OVERLOADED", "m", status=503)
    with pytest.raises(BackendProxyHttpError) as info:
        _stream(FakeCore(error=error))
    assert info.value.status == 503
    assert info.value.info.code == "PROVIDER_OVERLOADED"
    assert info.value.info.retryable is True

    untrusted = CoreError(c.CODE_ORIGIN_NOT_TRUSTED, "m", status=503)
    with pytest.raises(BackendProxyHttpError) as info:
        _stream(FakeCore(error=untrusted))
    assert info.value.info.retryable is False


def test_core_error_detail_dict_keeps_upstream_text() -> None:
    """P-036：组件带 detail 字典时，用户看到的仍是上游原文，字典里的追踪字段也不丢。"""
    upstream_text = "<400> InternalError.Algo.InvalidParameter: Range of max_tokens should be [1, 16384]"
    detail = {
        "request_id": "req-1",
        "upstream_error": {"upstream_context_window_tokens": 128000},
        "message": "shadow",
        "code": "SHADOW",
    }
    error = CoreError("PROVIDER_BAD_REQUEST", upstream_text, status=400, retryable=False, detail=detail)
    with pytest.raises(BackendProxyHttpError) as info:
        _stream(FakeCore(error=error))
    assert info.value.info.detail == upstream_text
    assert info.value.info.code == "PROVIDER_BAD_REQUEST"
    assert info.value.info.request_id == "req-1"
    assert info.value.info.upstream_error == {"upstream_context_window_tokens": 128000}
    assert upstream_text in str(info.value)


def test_missing_component_is_retryable_not_ready() -> None:
    async def go() -> None:
        async for _ in runs_mod.run_stream_async(**_ARGS):
            pass

    with pytest.raises(BackendProxyHttpError) as info:
        asyncio.run(go())
    assert info.value.info.code == core_client.CODE_NOT_READY
    assert info.value.info.retryable is True


def test_generate_async_returns_dab_shaped_result() -> None:
    core = FakeCore()

    async def go():
        core_client.install(core)
        return await runs_mod.run_generate_async(**_ARGS)

    result = asyncio.run(go())
    assert result.generations[0].message.content == "hello"
    assert core.bodies[0]["stream"] is False


def test_sync_entries_run_on_the_component_loop() -> None:
    """同步入口把调用投递到组件所在的循环（另一条线程），不在调用方线程里新开循环。"""
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    try:
        core = FakeCore(_TEXT_FRAMES)
        core_client.install(core, loop)
        chunks = list(runs_mod.run_stream(**_ARGS))
        assert "".join(str(ch.message.content) for ch in chunks) == "ok"
        assert runs_mod.run_generate(**_ARGS).generations[0].message.content == "hello"
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=5)
        loop.close()


def _lease(auth_context_id: str) -> CredentialLease:
    return CredentialLease(
        lease_id="l-1",
        generation=1,
        auth_context_id=auth_context_id,
        user_uuid="",
        company_uuid="",
        token="t",
        backend_url="",
        agent_backend_url="https://dab.invalid",
        device_uuid="",
        issued_at=0,
        expires_at=4_102_444_800,
    )


def test_pick_routes_by_lease() -> None:
    assert routing.pick(_lease(ME_LOCAL_AUTH_CONTEXT), dab_runs.run_stream_async) is runs_mod.run_stream_async
    assert routing.pick(_lease("user-1"), dab_runs.run_stream_async) is dab_runs.run_stream_async


def test_local_lease_routes_to_the_component_and_never_expires() -> None:
    lease = local_core_lease(now=100)
    assert lease.is_local_core
    assert lease.token == "" and lease.agent_backend_url == ""
    assert lease.satisfies(3600, now=100 + 365 * 24 * 3600)
    assert routing.pick(lease, dab_runs.run_generate) is runs_mod.run_generate


def test_local_catalog_reads_public_models() -> None:
    async def go() -> dict[str, Any]:
        core_client.install(FakeCore())
        return routing.local_catalog()

    assert asyncio.run(go())["models"][0]["model_key"] == "a"
