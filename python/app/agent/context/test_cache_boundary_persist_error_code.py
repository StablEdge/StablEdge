"""缓存边界预持久化的硬错误带 code：error 帧不再是 code 为空的 internal_error（前端 known=false）。

409、超时、5xx 已降级继续本轮（见 test_cache_boundary_persist_read_down.py），剩下 Host 判请求无效（4xx）
与回执对不上两种，抛 ``CacheBoundaryPersistError``，error 帧带 ``CACHE_BOUNDARY_PERSIST_FAILED`` 与
``retryable=True``，前端据此自动重试一次。message 不带 Host 响应体。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_persist
from app.agent.context.cache_boundary import CacheDecision, build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_constants import (
    CACHE_BOUNDARY_PERSIST_NO_STATUS,
    CODE_CACHE_BOUNDARY_PERSIST_FAILED,
    DETAIL_CACHE_BOUNDARY_PERSIST_FAILED,
)
from app.agent.context.cache_boundary_persist import (
    CacheBoundaryPersistError,
    forget_unpersisted,
    persist_main_cache_decision,
    unpersisted_lineage,
)
from app.api.agent.stream_terminal_payload import error_payload
from app.primitives.messages import HumanMessage

_THREAD = "thread-persist-error-code"
_ROUTE = "http://host/secure/cache-boundary/commit"
_SECRET = "gateway-envelope-should-not-leak"
_HOST = 7
_BAD_REQUEST = 400
_STREAM = "stream-error-code"


def _status_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    response = httpx.Response(status, request=request, text=f'{{"error":"{_SECRET}"}}')
    return httpx.HTTPStatusError(f"{status}: {_SECRET}", request=request, response=response)


def _decision(previous_epoch: int, final_epoch: int) -> CacheDecision:
    snapshot = build_cache_snapshot(
        system_content="system", tools=[], messages=[HumanMessage(content="hi")], model_key="model"
    )
    base = cache_boundary_coordinator.decide(
        namespace=_THREAD, current_epoch=previous_epoch, previous_snapshot=None, current_snapshot=snapshot
    )
    return CacheDecision(
        namespace=base.namespace,
        previous_epoch=previous_epoch,
        final_epoch=final_epoch,
        boundary_changed=final_epoch != previous_epoch,
        epoch_incremented=final_epoch != previous_epoch,
        boundary_reasons=(),
        cache_snapshot=snapshot,
        context_meta=base.context_meta,
    )


class _Host:
    """``commit_errors`` 依次替代提交结果；``ack`` 覆盖成功提交的回执（模拟回执对不上）。"""

    def __init__(self) -> None:
        self.commit_errors: list[BaseException] = []
        self.ack: dict[str, Any] | None = None

    def __call__(self, _base_url: str) -> _Host:
        return self

    async def commit_cache_boundary(self, *, final_epoch: int, **_kwargs: Any) -> dict[str, Any]:
        if self.commit_errors:
            raise self.commit_errors.pop(0)
        return self.ack if self.ack is not None else {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        return {"cache_epoch": _HOST}


class _CapabilityOn:
    @staticmethod
    def get() -> bool:
        return True


@pytest.fixture(autouse=True)
def _capability(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(cache_boundary_persist, "current_cache_metadata_capability", _CapabilityOn())
    forget_unpersisted(_THREAD)
    yield
    forget_unpersisted(_THREAD)


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> _Host:
    fake = _Host()
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


@pytest.mark.asyncio
async def test_rejected_request_raises_coded_retryable_error(host: _Host) -> None:
    host.commit_errors = [_status_error(_BAD_REQUEST)]
    with pytest.raises(CacheBoundaryPersistError) as raised:
        await persist_main_cache_decision(_decision(_HOST, _HOST + 1), thread_id=_THREAD)
    error = raised.value
    assert error.code == CODE_CACHE_BOUNDARY_PERSIST_FAILED and error.retryable is True
    assert error.status_code == _BAD_REQUEST
    assert _SECRET not in str(error)
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "ack",
    [{"persisted": False, "cache_epoch": _HOST + 1}, {"persisted": True, "cache_epoch": _HOST}],
)
async def test_mismatched_ack_raises_coded_error_without_status(host: _Host, ack: dict[str, Any]) -> None:
    host.ack = ack
    with pytest.raises(CacheBoundaryPersistError) as raised:
        await persist_main_cache_decision(_decision(_HOST, _HOST + 1), thread_id=_THREAD)
    assert raised.value.status_code == CACHE_BOUNDARY_PERSIST_NO_STATUS


def test_error_frame_carries_code_and_retryable() -> None:
    payload = error_payload(CacheBoundaryPersistError(_BAD_REQUEST), _STREAM, _THREAD)
    assert payload["code"] == CODE_CACHE_BOUNDARY_PERSIST_FAILED
    assert payload["retryable"] is True
    assert payload["status"] == _BAD_REQUEST
    assert payload["message"] == DETAIL_CACHE_BOUNDARY_PERSIST_FAILED
    assert payload["stream_id"] == _STREAM


def test_error_frame_without_declared_retryability_stays_unset() -> None:
    assert "retryable" not in error_payload(RuntimeError("boom"), _STREAM, _THREAD)
