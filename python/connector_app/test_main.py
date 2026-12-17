"""Connector control plane and inbound/outbound loop."""

import asyncio
import io
import json
from typing import Any

from connector_app import attachments, lark_supervisor
from connector_app import main as connector_main
from connector_app.main import Account, Connector, serve
from connector_app.providers.base import ProviderAdapter
from connector_app.providers.telegram import TelegramAdapter
from connector_app.transport import InMemoryTransport, TransportResponse


def update(update_id: int, text: str = "hello", chat_id: int = 42) -> dict[str, Any]:
    return {
        "update_id": update_id,
        "message": {
            "message_id": update_id,
            "chat": {"id": chat_id, "type": "private"},
            "from": {"id": 9},
            "text": text,
        },
    }


def frames(captured: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in captured.getvalue().splitlines() if line]


def capture(monkeypatch) -> io.StringIO:
    stream = io.StringIO()
    monkeypatch.setattr(connector_main.sys, "stdout", stream)
    return stream


def test_long_poll_cursor_advances_past_consumed_updates() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"ok": True, "result": [update(7), update(8)]})])
    adapter = TelegramAdapter(transport, "https://api.telegram.invalid/bot-redacted")
    updates, next_offset = asyncio.run(adapter.fetch_updates(0))
    assert [item["update_id"] for item in updates] == [7, 8]
    # The cursor must land past the last update or Telegram replays the same batch forever.
    assert next_offset == 9


def test_every_inbound_message_is_forwarded_for_the_host_to_judge(monkeypatch) -> None:
    """The connector must not filter peers: the Host is the only inbound decider.

    A local copy of the allowlist used to live here. It broke setup (the Host never saw
    the first message, so it could not offer "allow this conversation" for a chat id the
    user cannot read anywhere) and it went stale the moment someone was approved.
    """
    stream = capture(monkeypatch)
    adapter = TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted")
    connector = Connector()
    account = Account("bot", adapter)
    connector._forward(account, update(1, chat_id=42))
    connector._forward(account, update(2, chat_id=999))
    emitted = frames(stream)
    assert [frame["kind"] for frame in emitted] == ["inbound", "inbound"]
    assert [frame["payload"]["peer"]["id"] for frame in emitted] == ["42", "999"]


def test_non_text_updates_are_dropped_instead_of_crashing_the_poller(monkeypatch) -> None:
    stream = capture(monkeypatch)
    adapter = TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted")
    connector = Connector()
    connector._forward(Account("bot", adapter), {"update_id": 3, "message": {"sticker": {}}})
    assert frames(stream) == []


def test_deliver_emits_an_ack_frame(monkeypatch) -> None:
    stream = capture(monkeypatch)
    transport = InMemoryTransport([TransportResponse(200, {"ok": True, "result": {"message_id": 99}})])
    connector = Connector()
    connector._accounts["bot"] = Account("bot", TelegramAdapter(transport, "https://api.telegram.invalid/bot-redacted"))
    asyncio.run(
        connector.deliver(
            {
                "schema_version": 1,
                "delivery_id": "delivery-1",
                "request_id": "reply:telegram:7",
                "provider": "telegram",
                "account_id": "bot",
                "peer": {"type": "dm", "id": "42"},
                "operation": "send",
                "message": {"type": "text", "text": "hi"},
                "attachment_refs": [],
                "reply_target": {},
            }
        )
    )
    emitted = frames(stream)
    assert [frame["kind"] for frame in emitted] == ["ack"]
    assert emitted[0]["payload"]["status"] == "delivered"
    assert emitted[0]["payload"]["delivery_id"] == "delivery-1"


def file_delivery(refs: list[str]) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "delivery_id": "delivery-file",
        "request_id": "file:a1",
        "provider": "telegram",
        "account_id": "bot",
        "peer": {"type": "dm", "id": "42"},
        "operation": "file",
        "message": {"type": "file", "text": "", "name": "report.pdf"},
        "attachment_refs": refs,
        "reply_target": {},
    }


def test_attached_bytes_are_handed_to_the_adapter_on_delivery(monkeypatch) -> None:
    stream = capture(monkeypatch)
    sent: list[bytes] = []

    class RecordingAdapter(TelegramAdapter):
        async def send_attachment(self, request, attachment):  # type: ignore[no-untyped-def]
            del request
            sent.append(attachment.data)
            return {
                "schema_version": 1,
                "delivery_id": "delivery-file",
                "status": "delivered",
                "retryable": False,
            }

    connector = Connector()
    connector._accounts["bot"] = Account(
        "bot",
        RecordingAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted"),
    )
    for chunk in attachments.chunks("a1", "report.pdf", "application/pdf", b"%PDF-1.7 body"):
        connector.attach(chunk)
    asyncio.run(connector.deliver(file_delivery(["a1"])))

    assert sent == [b"%PDF-1.7 body"]
    assert frames(stream)[-1]["payload"]["status"] == "delivered"


def test_a_delivery_whose_bytes_never_arrived_fails_loudly(monkeypatch) -> None:
    stream = capture(monkeypatch)
    connector = Connector()
    connector._accounts["bot"] = Account(
        "bot",
        TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted"),
    )
    asyncio.run(connector.deliver(file_delivery(["missing"])))
    payload = frames(stream)[-1]["payload"]
    # 发一条空消息会让人以为 agent 没东西可交付；说清楚是附件没到。
    assert payload["status"] == "failed"
    assert payload["error_code"] == "CHANNEL_ATTACHMENT_MISSING"


def test_deliver_to_unknown_account_fails_without_retry(monkeypatch) -> None:
    stream = capture(monkeypatch)
    asyncio.run(Connector().deliver({"delivery_id": "delivery-2", "account_id": "ghost"}))
    payload = frames(stream)[0]["payload"]
    assert payload["status"] == "failed"
    assert payload["error_code"] == "CHANNEL_ACCOUNT_UNKNOWN"
    assert payload["retryable"] is False


def test_start_emits_readiness_as_the_first_frame(monkeypatch) -> None:
    stream = capture(monkeypatch)
    monkeypatch.setattr(
        connector_main.sys,
        "stdin",
        io.StringIO(
            json.dumps({"schema_version": 1, "action": "start", "payload": {"accounts": []}})
            + "\n"
            + json.dumps({"schema_version": 1, "action": "stop", "payload": {}})
            + "\n"
        ),
    )
    assert asyncio.run(serve()) == 0
    emitted = frames(stream)
    # The Host blocks on this exact first line, so nothing may precede it.
    assert emitted[0] == {
        "schema_version": 1,
        "kind": "status",
        "payload": {"state": "healthy", "protocol_version": "1.0"},
    }
    assert emitted[-1]["payload"]["state"] == "stopped"


def test_provider_failure_cannot_race_ahead_of_readiness(monkeypatch) -> None:
    stream = capture(monkeypatch)
    monkeypatch.setattr(
        connector_main.sys,
        "stdin",
        io.StringIO(
            json.dumps({"schema_version": 1, "action": "start", "payload": {}})
            + "\n"
            + json.dumps({"schema_version": 1, "action": "stop", "payload": {}})
            + "\n"
        ),
    )

    class ImmediateDegradeConnector(Connector):
        def start(self, payload: dict[str, object]) -> None:
            del payload
            connector_main.emit_status("degraded", "CHANNEL_PROVIDER_LARK_SDK_MISSING")

    assert asyncio.run(serve(ImmediateDegradeConnector())) == 0
    emitted = frames(stream)
    assert emitted[0]["payload"]["state"] == "healthy"
    assert emitted[1]["payload"] == {
        "state": "degraded",
        "protocol_version": "1.0",
        "error_code": "CHANNEL_PROVIDER_LARK_SDK_MISSING",
    }


def test_malformed_control_lines_are_reported_and_survived(monkeypatch) -> None:
    stream = capture(monkeypatch)
    monkeypatch.setattr(
        connector_main.sys,
        "stdin",
        io.StringIO(
            "not-json\n"
            + json.dumps({"schema_version": 99, "action": "start", "payload": {}})
            + "\n"
            + json.dumps({"schema_version": 1, "action": "nonsense", "payload": {}})
            + "\n"
        ),
    )
    assert asyncio.run(serve()) == 0
    codes = [frame["payload"].get("error_code") for frame in frames(stream)]
    assert codes == ["CHANNEL_CONTROL_INVALID", "CHANNEL_CONTROL_INVALID", "CHANNEL_CONTROL_UNSUPPORTED"]


def test_each_provider_gets_the_right_adapter_and_listener(monkeypatch) -> None:
    """Registration must key off the provider slug the Host sends.

    A mismatch here is invisible until someone actually messages the bot, so it is asserted
    on the adapter type rather than on "start did not crash".
    """
    from connector_app.providers.dingtalk import DingTalkAdapter
    from connector_app.providers.lark import LarkAdapter

    capture(monkeypatch)

    async def never_spawned() -> Any:
        raise AssertionError("stop() comes first; no worker may be started here")

    monkeypatch.setattr(lark_supervisor, "spawn_worker", never_spawned)

    async def scenario() -> tuple[dict[str, ProviderAdapter], int]:
        connector = Connector(InMemoryTransport())
        connector.start(
            {
                "accounts": [
                    {"provider": "telegram", "account_id": "tg", "secret": "s"},
                    {"provider": "dingtalk", "account_id": "ding", "secret": "s"},
                    {"provider": "lark", "account_id": "cli_app", "secret": "s"},
                    {"provider": "webhook", "account_id": "hook", "secret": "s"},
                    {"provider": "made-up", "account_id": "nope", "secret": "s"},
                ]
            }
        )
        # Snapshot before stop(): stopping clears the registry.
        adapters = {id: account.adapter for id, account in connector._accounts.items()}
        listeners = len(connector._tasks)
        await connector.stop()
        return adapters, listeners

    adapters, listeners = asyncio.run(scenario())
    assert isinstance(adapters["tg"], TelegramAdapter)
    assert isinstance(adapters["ding"], DingTalkAdapter)
    assert isinstance(adapters["cli_app"], LarkAdapter)
    # An unknown provider is ignored entirely rather than registered without an adapter.
    assert "nope" not in adapters
    # Webhook is registered so replies can be addressed, but it has no dial-out inbound path,
    # so it gets no task. Telegram and DingTalk get a polling/streaming task; Lark's one task
    # runs its worker supervisor together with the bot-identity fetch (`/bot/v3/info`).
    assert "hook" in adapters
    assert listeners == 3


def test_credentials_never_appear_in_emitted_frames(monkeypatch) -> None:
    stream = capture(monkeypatch)
    monkeypatch.setattr(
        connector_main.sys,
        "stdin",
        io.StringIO(
            json.dumps(
                {
                    "schema_version": 1,
                    "action": "start",
                    "payload": {
                        "accounts": [
                            {
                                "provider": "telegram",
                                "account_id": "bot",
                                "secret": "super-secret-token",
                                "peer_allowlist": ["42"],
                            }
                        ]
                    },
                }
            )
            + "\n"
            + json.dumps({"schema_version": 1, "action": "stop", "payload": {}})
            + "\n"
        ),
    )
    # In-memory transport: the poller this spawns must never touch the network.
    assert asyncio.run(serve(Connector(InMemoryTransport()))) == 0
    assert "super-secret-token" not in stream.getvalue()
