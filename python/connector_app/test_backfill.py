"""``backfill`` 控制帧：总回一个结果帧、结果帧排在 inbound 帧之后、失败关闭。"""

import asyncio
import io
import json
from typing import Any

from connector_app import main as connector_main
from connector_app.backfill import ACCOUNT_UNKNOWN, BACKFILL_CRASHED, BACKFILL_INVALID, parse_request
from connector_app.control_loop import CONTROL_UNSUPPORTED
from connector_app.generated_backfill_request import ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillResult
from connector_app.main import Account, Connector, serve
from connector_app.providers.base import BACKFILL_UNSUPPORTED, EmitEvent
from connector_app.providers.lark import LarkAdapter
from connector_app.providers.telegram import TelegramAdapter
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})


def frames(captured: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in captured.getvalue().splitlines() if line]


def capture(monkeypatch) -> io.StringIO:
    stream = io.StringIO()
    monkeypatch.setattr(connector_main.sys, "stdout", stream)
    return stream


def payload(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "schema_version": 1,
        "request_id": "bf-1",
        "account_id": "cli_app",
        "peer_id": "oc-1",
        "peer_type": "group",
        "since_ms": 1_730_600_000_000,
        "max_pages": 2,
    }
    base.update(overrides)
    return base


def history(items: list[dict[str, object]]) -> TransportResponse:
    return TransportResponse(200, {"code": 0, "data": {"items": items, "has_more": False}})


def text_item(message_id: str) -> dict[str, object]:
    return {
        "message_id": message_id,
        "chat_id": "oc-1",
        "msg_type": "text",
        "body": {"content": json.dumps({"text": "hi"})},
        "sender": {"id": "ou-9", "id_type": "open_id", "sender_type": "user"},
        "create_time": "1730600000500",
    }


def image_item(message_id: str) -> dict[str, object]:
    item = text_item(message_id)
    item["msg_type"] = "image"
    item["body"] = {"content": json.dumps({"image_key": "img_v2_x"})}
    return item


def test_request_parsing_rejects_bad_shapes() -> None:
    assert parse_request(payload()) is not None
    assert parse_request(payload(schema_version=2)) is None
    assert parse_request(payload(request_id=" ")) is None
    assert parse_request(payload(since_ms=-1)) is None
    assert parse_request(payload(since_ms=True)) is None
    assert parse_request(payload(max_pages=0)) is None
    assert parse_request(payload(peer_type="")) is None


def test_the_result_frame_follows_every_inbound_frame_including_attachments(monkeypatch) -> None:
    stream = capture(monkeypatch)
    transport = InMemoryTransport(
        [TOKEN_OK, history([text_item("om-1"), image_item("om-2"), text_item("om-3")])],
        downloads=[BinaryResponse(200, b"\x89PNG-bytes", {})],
    )
    connector = Connector()
    connector._accounts["cli_app"] = Account("cli_app", LarkAdapter(transport, "cli_app", "app-secret"))
    asyncio.run(connector.backfill(payload()))
    kinds = [frame["kind"] for frame in frames(stream)]
    assert kinds[-1] == "backfill"
    assert kinds.count("backfill") == 1
    assert kinds.count("inbound") == 3
    # 附件块与它所属的 inbound 帧都在结果帧之前，且顺序与补拉顺序一致。
    inbound_ids = [frame["payload"]["event_id"] for frame in frames(stream) if frame["kind"] == "inbound"]
    assert inbound_ids == ["lark:om-1", "lark:om-2", "lark:om-3"]
    result = frames(stream)[-1]["payload"]
    assert result["status"] == "completed"
    assert result["fetched_count"] == 3


def test_an_unknown_account_still_gets_a_failed_result(monkeypatch) -> None:
    stream = capture(monkeypatch)
    asyncio.run(Connector().backfill(payload(account_id="ghost")))
    emitted = frames(stream)
    assert [frame["kind"] for frame in emitted] == ["backfill"]
    assert emitted[0]["payload"]["status"] == "failed"
    assert emitted[0]["payload"]["error_code"] == ACCOUNT_UNKNOWN
    assert emitted[0]["payload"]["request_id"] == "bf-1"


def test_an_invalid_request_still_gets_a_failed_result(monkeypatch) -> None:
    stream = capture(monkeypatch)
    asyncio.run(Connector().backfill({"schema_version": 1, "request_id": "bf-9"}))
    result = frames(stream)[0]["payload"]
    assert result["status"] == "failed"
    assert result["error_code"] == BACKFILL_INVALID
    assert result["request_id"] == "bf-9"
    assert result["retryable"] is False


def test_a_provider_without_history_says_so(monkeypatch) -> None:
    stream = capture(monkeypatch)
    connector = Connector()
    telegram = TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted")
    connector._accounts["cli_app"] = Account("cli_app", telegram)
    asyncio.run(connector.backfill(payload()))
    result = frames(stream)[0]["payload"]
    assert result["status"] == "failed"
    assert result["error_code"] == BACKFILL_UNSUPPORTED
    assert result["fetched_count"] == 0


def test_an_adapter_crash_becomes_a_retryable_failure(monkeypatch) -> None:
    stream = capture(monkeypatch)

    class Exploding(LarkAdapter):
        async def backfill(self, request: ChannelBackfillRequest, emit: EmitEvent) -> ChannelBackfillResult:
            raise RuntimeError("bug")

    connector = Connector()
    connector._accounts["cli_app"] = Account("cli_app", Exploding(InMemoryTransport(), "cli_app", "app-secret"))
    asyncio.run(connector.backfill(payload()))
    result = frames(stream)[0]["payload"]
    assert result["error_code"] == BACKFILL_CRASHED
    assert result["retryable"] is True


def test_the_control_loop_routes_backfill_frames(monkeypatch) -> None:
    stream = capture(monkeypatch)
    lines = [
        {"schema_version": 1, "action": "start", "payload": {"accounts": []}},
        {"schema_version": 1, "action": "backfill", "payload": payload(account_id="ghost")},
    ]
    monkeypatch.setattr(
        connector_main.sys,
        "stdin",
        io.StringIO("".join(json.dumps(line) + "\n" for line in lines)),
    )

    class Draining(Connector):
        async def stop(self) -> None:
            # 让已排队的补拉任务先跑完，再按真实 stop 收尾。
            await asyncio.sleep(0)
            await super().stop()

    assert asyncio.run(serve(Draining(InMemoryTransport()))) == 0
    kinds = [frame["kind"] for frame in frames(stream)]
    assert "backfill" in kinds
    assert all(frame["payload"].get("error_code") != CONTROL_UNSUPPORTED for frame in frames(stream))
