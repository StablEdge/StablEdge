"""`core.mh_client`：组件的 CoreError / CallContext 换成 sidecar 的，流提前结束时关掉组件的流。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

import pytest

from app.llm.core.client import (
    CODE_ATTEMPT_CAP_UNSUPPORTED,
    CODE_REVISION_CHECK_UNSUPPORTED,
    CallContext,
    CoreError,
)
from app.llm.core.mh_client import MhClient, mapped_errors, to_core_error


class MhError(Exception):
    def __init__(self, code: str, message: str = "", *, status: Any = 500, retryable: Any = None, detail: Any = None):
        super().__init__(code)
        self.code, self.message, self.status, self.retryable, self.detail = code, message, status, retryable, detail


class FakeCore:
    def __init__(self, error: Exception | None = None, fail_after: int | None = None) -> None:
        self.error = error
        self.fail_after = fail_after
        self.contexts: list[Any] = []
        self.stream_closed = False

    def public_models(self) -> list[dict[str, Any]]:
        if self.error:
            raise self.error
        return [{"id": "m"}]

    async def messages(self, body: Any, *, ctx: Any) -> dict[str, Any]:
        self.contexts.append(ctx)
        if self.error:
            raise self.error
        return {"ok": body}

    async def messages_stream(self, body: Any, *, ctx: Any) -> AsyncIterator[Any]:
        self.contexts.append(ctx)
        try:
            for index in range(3):
                if self.fail_after == index and self.error:
                    raise self.error
                yield SimpleNamespace(event="e", data={"i": index})
        finally:
            self.stream_closed = True


def _client(core: FakeCore) -> MhClient:
    return MhClient(core, SimpleNamespace(CoreError=MhError, CallContext=SimpleNamespace))


CTX = CallContext(trace_id="t", request_id="r", caller="c", purpose="chat", deadline_ms=5)


def test_errors_and_context_are_converted() -> None:
    core = FakeCore(MhError("PROVIDER_AUTH_FAILED", "nope", status=401, retryable=False, detail={"origin": "x"}))
    client = _client(core)
    with pytest.raises(CoreError) as caught:
        asyncio.run(client.messages({"a": 1}, ctx=CTX))
    error = caught.value
    assert (error.code, error.message, error.status, error.retryable, error.detail) == (
        "PROVIDER_AUTH_FAILED",
        "nope",
        401,
        False,
        {"origin": "x"},
    )
    assert isinstance(error.__cause__, MhError)
    assert vars(core.contexts[0]) == {
        "trace_id": "t",
        "request_id": "r",
        "caller": "c",
        "purpose": "chat",
        "deadline_ms": 5,
        "idempotency_key": "",
    }
    with pytest.raises(CoreError):
        client.public_models()


def test_bad_field_types_fall_back_and_other_errors_pass_through() -> None:
    converted = to_core_error(MhError("X", status=True, retryable="yes", detail=["no"]))
    assert (converted.status, converted.retryable, converted.detail) == (500, None, None)
    with pytest.raises(KeyError):
        with mapped_errors(MhError):
            raise KeyError("bug")


def test_stream_error_is_converted_and_early_exit_closes_the_stream() -> None:
    async def collect(core: FakeCore, limit: int | None = None) -> list[int]:
        seen = []
        stream = _client(core).messages_stream({}, ctx=CTX)
        async for event in stream:
            seen.append(event.data["i"])
            if limit is not None and len(seen) == limit:
                await stream.aclose()
                break
        return seen

    failing = FakeCore(MhError("PROVIDER_RATE_LIMITED", status=429, retryable=True), fail_after=1)
    with pytest.raises(CoreError) as caught:
        asyncio.run(collect(failing))
    assert caught.value.code == "PROVIDER_RATE_LIMITED" and failing.stream_closed

    early = FakeCore()
    assert asyncio.run(collect(early, limit=1)) == [0]
    assert early.stream_closed


class FakeImageCore(FakeCore):
    async def image_submit(self, body: Any, *, ctx: Any) -> dict[str, Any]:
        self.contexts.append(ctx)
        raise MhError("REFERENCE_FILE_TOO_LARGE", "too big", status=413, retryable=False)

    async def image_task(self, task_id: str) -> dict[str, Any]:
        return {"task_id": task_id}

    async def image_cancel(self, task_id: str) -> dict[str, Any]:
        raise MhError("IMAGE_JOB_NOT_FOUND", status=404)

    def media_file(self, file_id: str) -> str:
        return f"/data/{file_id}.png"


REVISION = "sha256:" + "a" * 64


class MarkedError(MhError):
    """新包的 CoreError：多一个 precondition_failed。"""

    def __init__(self, code: str, message: str = "", *, precondition_failed: bool = False, **kwargs: Any):
        super().__init__(code, message, **kwargs)
        self.precondition_failed = precondition_failed


@dataclass
class NewContext:
    trace_id: str = ""
    request_id: str = ""
    caller: str = ""
    purpose: str = ""
    deadline_ms: int | None = None
    idempotency_key: str = ""
    expected_config_revision: str = ""


def test_new_package_checks_revision_and_keeps_the_marker() -> None:
    refusal = MarkedError("CONFIG_REVISION_MISMATCH", status=409, retryable=False, precondition_failed=True)
    core = FakeCore(refusal)
    client = MhClient(core, SimpleNamespace(CoreError=MarkedError, CallContext=NewContext))
    assert client.supports_revision_check is True
    ctx = CallContext(purpose="memory_maintenance", expected_config_revision=REVISION)
    with pytest.raises(CoreError) as caught:
        asyncio.run(client.messages({}, ctx=ctx))
    assert caught.value.precondition_failed is True and caught.value.code == "CONFIG_REVISION_MISMATCH"
    assert core.contexts[0].expected_config_revision == REVISION


def test_marker_is_only_taken_when_it_is_exactly_true() -> None:
    for value in (False, "true", 1, None):
        error = MarkedError("CONFIG_REVISION_MISMATCH", status=409)
        error.precondition_failed = value
        assert to_core_error(error).precondition_failed is False
    assert to_core_error(MhError("CONFIG_REVISION_MISMATCH", status=409)).precondition_failed is False


def test_old_package_refuses_an_expected_revision_without_sending() -> None:
    core = FakeCore()
    client = _client(core)
    assert client.supports_revision_check is False
    with pytest.raises(CoreError) as caught:
        asyncio.run(client.messages({}, ctx=CallContext(expected_config_revision=REVISION)))
    assert caught.value.code == CODE_REVISION_CHECK_UNSUPPORTED and caught.value.retryable is False
    assert core.contexts == []
    # 不带期望版本时旧包照常用，也不多传这个字段。
    asyncio.run(client.messages({}, ctx=CTX))
    assert "expected_config_revision" not in vars(core.contexts[0])


@dataclass
class CapContext(NewContext):
    max_upstream_attempts: int | None = None


def test_attempt_cap_is_passed_only_to_a_core_that_takes_it() -> None:
    ctx = CallContext(purpose="memory_maintenance", expected_config_revision=REVISION, max_upstream_attempts=4)
    newer = FakeCore()
    client = MhClient(newer, SimpleNamespace(CoreError=MarkedError, CallContext=CapContext))
    assert client.supports_attempt_cap is True
    asyncio.run(client.messages({}, ctx=ctx))
    assert newer.contexts[0].max_upstream_attempts == 4

    older = FakeCore()
    client = MhClient(older, SimpleNamespace(CoreError=MarkedError, CallContext=NewContext))
    assert client.supports_attempt_cap is False
    with pytest.raises(CoreError) as caught:
        asyncio.run(client.messages({}, ctx=ctx))
    assert caught.value.code == CODE_ATTEMPT_CAP_UNSUPPORTED and caught.value.retryable is False
    assert older.contexts == []


def test_image_entries_convert_errors_and_context() -> None:
    core = FakeImageCore()
    client = _client(core)
    with pytest.raises(CoreError) as caught:
        asyncio.run(client.image_submit({}, ctx=CTX))
    assert (caught.value.code, caught.value.status) == ("REFERENCE_FILE_TOO_LARGE", 413)
    assert vars(core.contexts[0])["purpose"] == "chat"
    assert asyncio.run(client.image_task("t")) == {"task_id": "t"}
    with pytest.raises(CoreError, match="IMAGE_JOB_NOT_FOUND"):
        asyncio.run(client.image_cancel("t"))
    assert client.media_file("f").name == "f.png"
