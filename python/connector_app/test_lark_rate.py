"""飞书发送路径的限流：429 与 HTTP 400 + 230020 / 99991400 都算限流，原地退避一次，仍限流则可重试失败。"""

import asyncio
from typing import cast

import pytest

from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import lark_constants as lc
from connector_app.providers import lark_rate
from connector_app.providers.lark import LarkAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})
SENT = TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}})
LIMITED = [
    pytest.param(TransportResponse(400, {"code": 230_020, "msg": "frequency limited"}), id="400+230020"),
    pytest.param(
        TransportResponse(400, {"code": 99_991_400, "msg": "request trigger frequency limit"}), id="400+99991400"
    ),
    pytest.param(TransportResponse(429, {}), id="429"),
]


@pytest.fixture
def slept(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """把退避的 sleep 换成只记秒数的假 sleep：测试里不真睡。"""
    waits: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(lark_rate, "_sleep", fake_sleep)
    return waits


def request(operation: str = "send") -> ChannelOutboundRequest:
    message: dict[str, object] = {"type": "text", "text": "hi"}
    if operation == "edit":
        message["target_message_id"] = "om-old"
    return cast(
        ChannelOutboundRequest,
        {
            "schema_version": 1,
            "delivery_id": "delivery-1",
            "request_id": "reply:lark:om-1",
            "provider": "lark",
            "account_id": "cli_app",
            "peer": {"type": "group", "id": "oc-1"},
            "operation": operation,
            "message": message,
            "attachment_refs": [],
            "reply_target": {},
        },
    )


def adapter(responses: list[TransportResponse]) -> tuple[LarkAdapter, InMemoryTransport]:
    transport = InMemoryTransport([TOKEN_OK, *responses])
    return LarkAdapter(transport, "cli_app", "app-secret"), transport


def sends(transport: InMemoryTransport) -> list[dict[str, object]]:
    return [entry for entry in transport.requests if "tenant_access_token" not in str(entry["endpoint"])]


@pytest.mark.parametrize("limited", LIMITED)
def test_a_rate_limited_send_backs_off_once_and_then_succeeds(limited: TransportResponse, slept: list[float]) -> None:
    lark, transport = adapter([limited, SENT])
    ack = asyncio.run(lark.send(request()))
    assert ack["status"] == "delivered"
    assert slept == [lc.SEND_RATE_LIMIT_BACKOFF_SECONDS]
    first, second = sends(transport)
    assert first["body"] == second["body"]


@pytest.mark.parametrize("limited", LIMITED)
def test_still_rate_limited_after_the_backoff_is_a_retryable_failure(
    limited: TransportResponse, slept: list[float]
) -> None:
    lark, transport = adapter([limited, limited])
    ack = asyncio.run(lark.send(request()))
    assert ack["status"] == "failed"
    assert ack["retryable"] is True
    assert len(sends(transport)) == 2
    assert slept == [lc.SEND_RATE_LIMIT_BACKOFF_SECONDS]


@pytest.mark.parametrize("limited", LIMITED)
def test_edits_get_the_same_backoff(limited: TransportResponse, slept: list[float]) -> None:
    lark, transport = adapter([limited, SENT])
    ack = asyncio.run(lark.edit(request("edit")))
    assert ack["status"] == "delivered"
    assert [entry["method"] for entry in sends(transport)] == ["PUT", "PUT"]
    assert slept == [lc.SEND_RATE_LIMIT_BACKOFF_SECONDS]


@pytest.mark.parametrize(
    ("response", "retryable"),
    [
        (TransportResponse(400, {"code": 230_002}), False),
        (TransportResponse(400, {"code": 1}), False),
        (TransportResponse(502, {}), True),
    ],
)
def test_other_failures_are_not_retried_in_place(
    response: TransportResponse, retryable: bool, slept: list[float]
) -> None:
    lark, transport = adapter([response])
    ack = asyncio.run(lark.send(request()))
    assert ack["status"] == "failed"
    assert ack["retryable"] is retryable
    assert len(sends(transport)) == 1
    assert slept == []


def test_both_rate_limit_codes_are_recognised() -> None:
    assert {230_020, 99_991_400} <= lc.RATE_LIMIT_CODES
    for code in (230_020, 99_991_400):
        assert lark_rate.is_rate_limited(TransportResponse(400, {"code": code}))
    assert not lark_rate.is_rate_limited(TransportResponse(400, {"code": 230_002}))
    assert not lark_rate.is_rate_limited(None)
