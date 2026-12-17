from __future__ import annotations

import logging
from typing import Any

import httpx
import pytest

from app.agent.context.cache_boundary_read import parse_host_cache_boundary, read_host_cache_boundary

_ROUTE = "http://host/secure/cache-boundary/read"
_SECRET_FINGERPRINT = "sha256:" + "d" * 64
_SECRET_TOKEN = "gateway-token-should-not-leak"


class _Proxy:
    def __init__(self, *, result: Any = None, error: BaseException | None = None) -> None:
        self.result = result
        self.error = error
        self.calls: list[str] = []

    async def read_cache_boundary(self, thread_id: str) -> Any:
        self.calls.append(thread_id)
        if self.error is not None:
            raise self.error
        return self.result


def _status_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE, headers={"Authorization": f"Bearer {_SECRET_TOKEN}"})
    body = f'{{"error":{{"message":"snapshot {_SECRET_FINGERPRINT} token {_SECRET_TOKEN}"}}}}'
    response = httpx.Response(status, request=request, text=body)
    return httpx.HTTPStatusError(f"{status} for url: {body}", request=request, response=response)


def _assert_no_boundary(boundary: Any, epoch: int) -> None:
    assert boundary.epoch == epoch
    assert boundary.snapshot == {}
    assert boundary.pending == {}
    assert boundary.state == {}


def _warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records if record.levelno == logging.WARNING]


@pytest.mark.asyncio
async def test_read_timeout_degrades_to_no_boundary(caplog: pytest.LogCaptureFixture) -> None:
    proxy = _Proxy(error=httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE)))
    with caplog.at_level(logging.WARNING):
        boundary = await read_host_cache_boundary(proxy, "thread-1", 4)
    _assert_no_boundary(boundary, 4)
    [message] = _warnings(caplog)
    assert "thread-1" in message and "ReadTimeout" in message and "/secure/cache-boundary/read" in message


@pytest.mark.asyncio
async def test_missing_frontend_epoch_falls_back_to_one() -> None:
    proxy = _Proxy(error=httpx.ConnectError("refused"))
    _assert_no_boundary(await read_host_cache_boundary(proxy, "thread-1", None), 1)


@pytest.mark.asyncio
async def test_host_500_degrades_without_leaking_body(caplog: pytest.LogCaptureFixture) -> None:
    proxy = _Proxy(error=_status_error(500))
    with caplog.at_level(logging.WARNING):
        boundary = await read_host_cache_boundary(proxy, "thread-1", 2)
    _assert_no_boundary(boundary, 2)
    [message] = _warnings(caplog)
    assert "500" in message and "HTTPStatusError" in message
    logged = caplog.text
    assert _SECRET_FINGERPRINT not in logged
    assert _SECRET_TOKEN not in logged
    assert all(record.exc_info is None for record in caplog.records)


@pytest.mark.asyncio
async def test_non_dict_response_degrades(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        boundary = await read_host_cache_boundary(_Proxy(result=["unexpected"]), "thread-1", 3)
    _assert_no_boundary(boundary, 3)
    assert len(_warnings(caplog)) == 1


@pytest.mark.asyncio
async def test_normal_read_parses_epoch_snapshot_and_pending(caplog: pytest.LogCaptureFixture) -> None:
    state = {
        "cache_epoch": 6,
        "structure_fingerprint": _SECRET_FINGERPRINT,
        "cache_snapshot": {"structure_fingerprint": _SECRET_FINGERPRINT},
        "cache_boundary_pending": '{"reason":"withdraw","baseCacheEpoch":5}',
    }
    with caplog.at_level(logging.WARNING):
        boundary = await read_host_cache_boundary(_Proxy(result=state), "thread-1", 2)
    assert boundary.epoch == 6
    assert boundary.snapshot == {"structure_fingerprint": _SECRET_FINGERPRINT}
    assert boundary.pending == {"reason": "withdraw", "baseCacheEpoch": 5}
    assert boundary.state is state
    assert _warnings(caplog) == []


@pytest.mark.parametrize("pending", ["{not json", "[1, 2]", "", None, 7])
def test_invalid_pending_is_ignored(pending: object) -> None:
    boundary = parse_host_cache_boundary({"cache_epoch": 3, "cache_boundary_pending": pending}, 1)
    assert boundary.epoch == 3
    assert boundary.pending == {}


def test_epoch_falls_back_to_frontend_value_and_snapshot_must_be_a_dict() -> None:
    boundary = parse_host_cache_boundary({"cache_epoch": 0, "cache_snapshot": "x"}, 5)
    assert boundary.epoch == 5
    assert boundary.snapshot == {}
    assert parse_host_cache_boundary({"cache_epoch": "bad"}, 2).epoch == 2
